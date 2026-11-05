"use server";

import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { writeClient } from "@/lib/supabase";
import { auditHeaders, nameRequired } from "@/lib/audit";
import { MANAGE_COOKIE, managePasscode, manageConfigured, isUnlocked } from "@/lib/manage";
import { parseWorkbook } from "@/lib/parse-workbook";
import { extractAndUploadExcelImages } from "@/lib/extract-images";
import { computePcs } from "@/lib/pcs";
import { godownsOf } from "@/lib/godown";
import { ITEM_TABLE } from "@/lib/tables";

// Postgres rejects an upsert where two rows share the conflict key
// ("ON CONFLICT DO UPDATE command cannot affect row a second time"), so
// collapse duplicate (department, thaily, sr) rows — the last one wins.
function dedupeByKey<T extends { department: string; thaily: string; sr: number }>(rows: T[]): T[] {
  const byKey = new Map<string, T>();
  for (const r of rows) {
    const k = `${r.department}\u0000${r.thaily}\u0000${r.sr}`;
    byKey.delete(k);
    byKey.set(k, r);
  }
  return [...byKey.values()];
}

// A stock sheet can list one item once per godown (same SR, B7 and CFC rows).
// Those become one item whose stock is the total, split by godown.
function combineGodowns(rows: ReturnType<typeof parseWorkbook>): ReturnType<typeof parseWorkbook> {
  const byKey = new Map<string, ReturnType<typeof parseWorkbook>>();
  for (const r of rows) {
    const k = `${r.department}\u0000${r.thaily}\u0000${r.sr}`;
    byKey.set(k, [...(byKey.get(k) ?? []), r]);
  }
  const out: ReturnType<typeof parseWorkbook> = [];
  for (const group of byKey.values()) {
    const godowns = new Set(group.map((r) => godownsOf(r.extra)[0]).filter(Boolean));
    if (godowns.size < 2) { out.push(...group); continue; }
    const split: Record<string, number> = {};
    for (const r of group) {
      const g = godownsOf(r.extra)[0];
      if (g) split[g] = (split[g] ?? 0) + (r.inventory ?? 0);
    }
    const base = group[group.length - 1];
    const inventory = Object.values(split).reduce((a, b) => a + b, 0);
    out.push({
      ...base,
      inventory,
      qty_pcs: computePcs(base.uom, inventory, base.size),
      extra: { ...base.extra, Godown: Object.keys(split).sort().join(", ") },
      godown_stock: split,
    });
  }
  return out;
}

type ExistingItem = {
  thaily: string;
  sr: number;
  size: string | null;
  colour: string | null;
  character: string | null;
  name: string | null;
  inventory: number | null;
  uom: string | null;
  extra: Record<string, string> | null;
};

export type UnlockState = { ok: boolean; error?: string };

export async function unlock(_prev: UnlockState, formData: FormData): Promise<UnlockState> {
  if (!manageConfigured()) return { ok: true };
  const code = String(formData.get("passcode") ?? "");
  if (code !== managePasscode()) return { ok: false, error: "Wrong passcode." };
  const c = await cookies();
  c.set(MANAGE_COOKIE, code, {
    httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 60 * 60 * 24 * 30,
  });
  return { ok: true };
}

export type SaveRowsResult =
  | { ok: true; imported: number; department: string; groups: string[]; srOffsets: Record<string, number> }
  | { ok: false; error: string };

export async function saveImportedRows(
  department: string,
  rows: ReturnType<typeof parseWorkbook>,
  mode: string = "append"
): Promise<SaveRowsResult> {
  if (!(await isUnlocked())) return { ok: false, error: "Enter the passcode first." };
  if (!department) return { ok: false, error: "Enter a department name." };
  if (!rows || rows.length === 0) return { ok: false, error: "No rows to import." };

  const noName = await nameRequired();
  if (noName) return { ok: false, error: noName };

  let supabase;
  try { supabase = writeClient(await auditHeaders({ via: "Excel update" })); } catch { return { ok: false, error: "Server isn’t configured for writes." }; }

  const srOffsets: Record<string, number> = {};

  if (mode === "append") {
    const distinctGroups = [...new Set(rows.map((r) => r.thaily))];
    for (const g of distinctGroups) {
      const { data: maxRow } = await supabase
        .from(ITEM_TABLE)
        .select("sr")
        .eq("department", department)
        .eq("thaily", g)
        .order("sr", { ascending: false })
        .limit(1);
      const maxSr = maxRow && maxRow[0]?.sr ? Number(maxRow[0].sr) : 0;
      if (maxSr > 0) {
        srOffsets[g] = maxSr;
      }
    }
    if (Object.keys(srOffsets).length > 0) {
      for (const r of rows) {
        if (srOffsets[r.thaily]) {
          r.sr += srOffsets[r.thaily];
        }
      }
    }
  }

  let unique = dedupeByKey(mode === "update" ? combineGodowns(rows) : rows);

  // Update Stock is quantity-only: for items that already exist, keep their
  // saved size, name, colour, etc. and change just the stock (and INV code).
  if (mode === "update") {
    const groups = [...new Set(unique.map((r) => r.thaily))];
    const existing = new Map<string, ExistingItem>();
    for (let from = 0; ; from += 1000) {
      const { data, error } = await supabase
        .from(ITEM_TABLE)
        .select("thaily, sr, size, colour, character, name, inventory, uom, extra")
        .eq("department", department)
        .in("thaily", groups)
        .range(from, from + 999);
      if (error) return { ok: false, error: error.message };
      for (const e of (data ?? []) as ExistingItem[]) existing.set(`${e.thaily}\u0000${e.sr}`, e);
      if (!data || data.length < 1000) break;
    }
    unique = unique.map((r) => {
      const e = existing.get(`${r.thaily}\u0000${r.sr}`);
      if (!e) return { ...r, godown_stock: r.godown_stock ?? null }; // new item: insert as uploaded
      const size = e.size ?? r.size;
      const uom = e.uom ?? r.uom;
      const inventory = r.inventory ?? e.inventory;
      // Keep saved extra fields (Remark, Brand…); the file only fills ones that
      // are missing, so re-uploading a sheet can restore a wiped Remark.
      const extra = { ...r.extra, ...(e.extra ?? {}) };
      if (r.extra["INV"]) extra["INV"] = r.extra["INV"];
      // Godown moves with the stock, so the file's value wins.
      if (r.extra["Godown"]) extra["Godown"] = r.extra["Godown"];
      return {
        ...r,
        size,
        colour: e.colour ?? r.colour,
        character: e.character ?? r.character,
        name: e.name ?? r.name,
        inventory,
        uom,
        qty_pcs: computePcs(uom, inventory, size),
        extra,
        // Clear an old split unless this file splits the item again.
        godown_stock: r.godown_stock ?? null,
      };
    });
  }

  // Upsert in batches of 200
  for (let i = 0; i < unique.length; i += 200) {
    const { error } = await supabase
      .from(ITEM_TABLE)
      .upsert(unique.slice(i, i + 200), { onConflict: "department,thaily,sr", ignoreDuplicates: false });
    if (error) return { ok: false, error: error.message };
  }

  const groups = [...new Set(rows.map((r) => r.thaily))];
  revalidatePath("/");
  revalidatePath("/manage");
  return { ok: true, imported: rows.length, department, groups, srOffsets };
}

export type ImportState =
  | { ok: true; imported: number; department: string; groups: string[]; photos?: number; photosFailed?: string[] }
  | { ok: false; error: string }
  | null;

export async function importWorkbook(_prev: ImportState, formData: FormData): Promise<ImportState> {
  if (!(await isUnlocked())) return { ok: false, error: "Enter the passcode first." };

  const department = String(formData.get("department") ?? "").trim();
  const file = formData.get("file");
  if (!department) return { ok: false, error: "Enter a department name." };
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose an .xlsx file." };
  if (file.size > 25 * 1024 * 1024) return { ok: false, error: "File is larger than 25 MB." };

  const arrayBuffer = await file.arrayBuffer();
  let rows;
  try {
    rows = parseWorkbook(arrayBuffer, department);
  } catch {
    return { ok: false, error: "Couldn’t read that file. Is it a valid .xlsx?" };
  }
  if (rows.length === 0) {
    return { ok: false, error: "No rows found. The sheet needs an 'SR No' column." };
  }

  const noName = await nameRequired();
  if (noName) return { ok: false, error: noName };

  let supabase;
  try { supabase = writeClient(await auditHeaders({ via: "Excel update" })); } catch { return { ok: false, error: "Server isn’t configured for writes." }; }

  const mode = String(formData.get("mode") ?? "append"); // "append" or "update"
  const srOffsets: Record<string, number> = {};

  if (mode === "append") {
    const distinctGroups = [...new Set(rows.map((r) => r.thaily))];
    for (const g of distinctGroups) {
      const { data: maxRow } = await supabase
        .from(ITEM_TABLE)
        .select("sr")
        .eq("department", department)
        .eq("thaily", g)
        .order("sr", { ascending: false })
        .limit(1);
      const maxSr = maxRow && maxRow[0]?.sr ? Number(maxRow[0].sr) : 0;
      if (maxSr > 0) {
        srOffsets[g] = maxSr;
      }
    }
    if (Object.keys(srOffsets).length > 0) {
      for (const r of rows) {
        if (srOffsets[r.thaily]) {
          r.sr += srOffsets[r.thaily];
        }
      }
    }
  }

  // Upsert in batches; never overwrite an existing photo.
  const unique = dedupeByKey(rows);
  for (let i = 0; i < unique.length; i += 200) {
    const { error } = await supabase
      .from(ITEM_TABLE)
      .upsert(unique.slice(i, i + 200), { onConflict: "department,thaily,sr", ignoreDuplicates: false });
    if (error) return { ok: false, error: error.message };
  }

  // Extract and upload embedded photos from Excel
  let photosCount = 0;
  try {
    photosCount = await extractAndUploadExcelImages(arrayBuffer, department, supabase, srOffsets);
  } catch {
    /* continue even if image extraction fails */
  }

  const groups = [...new Set(rows.map((r) => r.thaily))];
  revalidatePath("/");
  revalidatePath("/manage");
  return { ok: true, imported: rows.length, department, groups, photos: photosCount };
}

export type AddState = { ok: boolean; error?: string; sr?: number };

export async function addItem(formData: FormData): Promise<AddState> {
  if (!(await isUnlocked())) return { ok: false, error: "Enter the passcode first." };

  const g = (k: string) => String(formData.get(k) ?? "").trim();
  const department = g("department");
  const thaily = g("thaily") || "All";
  const srRaw = g("sr");
  if (!department) return { ok: false, error: "Choose a department." };
  let sr = srRaw ? Number(srRaw) : NaN;
  if (srRaw && (!Number.isInteger(sr) || sr < 0)) return { ok: false, error: "Serial number must be a whole number." };

  const invRaw = g("inventory");
  const extra: Record<string, string> = {};
  const colourName = g("colour_name");
  const inv = g("inv");
  if (colourName) extra["Colour"] = colourName;
  if (inv) extra["INV"] = inv;

  const size = g("size") || null;
  const uom = g("uom") || null;
  const inventory = invRaw ? Number(invRaw.replace(/,/g, "")) : null;
  const record = {
    department,
    thaily,
    size,
    colour: g("colour") || null,
    character: g("character") || null,
    name: g("name") || null,
    inventory,
    uom,
    qty_pcs: computePcs(uom, inventory, size),
    extra,
  };

  const noName = await nameRequired();
  if (noName) return { ok: false, error: noName };

  let supabase;
  try { supabase = writeClient(await auditHeaders()); } catch { return { ok: false, error: "Server isn’t configured for writes." }; }

  if (srRaw) {
    // Never overwrite an existing item by reusing its serial number.
    const { data: clash } = await supabase
      .from(ITEM_TABLE)
      .select("name")
      .eq("department", department)
      .eq("thaily", thaily)
      .eq("sr", sr)
      .maybeSingle();
    if (clash) {
      return { ok: false, error: `SR ${sr} is already used${clash.name ? ` by “${clash.name}”` : ""}. Leave Serial no blank to get the next number.` };
    }
  }

  // Blank serial number: take the next one after the highest in this group.
  // Retry if someone else added an item at the same moment.
  for (let attempt = 0; attempt < 3; attempt++) {
    if (!srRaw) {
      const { data: top, error: topErr } = await supabase
        .from(ITEM_TABLE)
        .select("sr")
        .eq("department", department)
        .eq("thaily", thaily)
        .order("sr", { ascending: false })
        .limit(1);
      if (topErr) return { ok: false, error: topErr.message };
      sr = (top?.[0]?.sr ? Number(top[0].sr) : 0) + 1;
    }
    const { error } = await supabase.from(ITEM_TABLE).insert({ ...record, sr });
    if (!error) {
      revalidatePath("/");
      revalidatePath("/manage");
      return { ok: true, sr };
    }
    if (error.code !== "23505" || srRaw) return { ok: false, error: error.message };
  }
  return { ok: false, error: "Couldn’t pick a serial number. Try again." };
}

/**
 * Items in the given groups of a department that have no photo yet, as
 * "thaily\u0000sr" keys. Lets Update Stock fill in photos an earlier upload
 * missed without replacing photos that are already there.
 */
export async function itemsWithoutPhoto(
  department: string,
  groups: string[]
): Promise<{ ok: true; keys: string[] } | { ok: false; error: string }> {
  if (!(await isUnlocked())) return { ok: false, error: "Enter the passcode first." };
  if (!department || groups.length === 0) return { ok: true, keys: [] };

  let supabase;
  try { supabase = writeClient(await auditHeaders()); } catch { return { ok: false, error: "Server isn’t configured for writes." }; }

  const keys: string[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from(ITEM_TABLE)
      .select("thaily, sr")
      .eq("department", department)
      .in("thaily", groups)
      .is("photo_path", null)
      .order("id", { ascending: true })
      .range(from, from + 999);
    if (error) return { ok: false, error: error.message };
    for (const r of (data ?? []) as { thaily: string; sr: number }[]) keys.push(`${r.thaily}\u0000${r.sr}`);
    if (!data || data.length < 1000) break;
  }
  return { ok: true, keys };
}
