"use server";

import { revalidatePath } from "next/cache";
import type { SupabaseClient } from "@supabase/supabase-js";
import { writeClient } from "@/lib/supabase";
import { auditHeaders, nameRequired, userName } from "@/lib/audit";
import { uploadImage, destroyImage, photoUrl } from "@/lib/cloudinary";
import { isUnlocked } from "@/lib/manage";
import { FG_EDITABLE, FG_SELECT, FG_TABLE, clean, type FgItem, type FgPatch } from "@/lib/fg";

type Fail = { ok: false; error: string };

const MAX_BYTES = 8 * 1024 * 1024;
const ALLOWED = new Set(["image/jpeg", "image/png", "image/webp", "image/gif"]);
const safe = (s: string) => s.replace(/[^a-zA-Z0-9._-]/g, "_").slice(0, 60) || "x";

function refresh() {
  revalidatePath("/fg");
  revalidatePath("/fg/manage");
}

/** A write client, after checking the user has a name (and the passcode when asked). */
async function writer(opts: { passcode?: boolean } = {}): Promise<{ sb: SupabaseClient; who: string } | Fail> {
  if (opts.passcode && !(await isUnlocked())) return { ok: false, error: "Enter the passcode first (Manage page)." };
  const noName = await nameRequired();
  if (noName) return { ok: false, error: noName };
  try {
    return { sb: writeClient(await auditHeaders()), who: await userName() };
  } catch {
    return { ok: false, error: "Server isn’t configured for writes." };
  }
}

async function nextSr(sb: SupabaseClient, family: string): Promise<number> {
  const { data } = await sb.from(FG_TABLE).select("sr").eq("family", family).order("sr", { ascending: false }).limit(1);
  return ((data?.[0]?.sr as number | undefined) ?? 0) + 1;
}

/** Only the editable fields, trimmed; "" becomes null. Family can't be blank. */
function cleanPatch(p: FgPatch): FgPatch | string {
  const out: FgPatch = {};
  for (const k of FG_EDITABLE) {
    if (!(k in p)) continue;
    const v = clean(p[k]);
    out[k] = k === "inv" && v ? v.toUpperCase() : v;
  }
  if ("family" in out && !out.family) return "Family can’t be empty.";
  return out;
}

function friendly(msg: string): string {
  if (/fg_item_inv_key|duplicate key/i.test(msg)) return "Another article already has this INV code.";
  if (/relation .*fg_item.* does not exist|Could not find the table/i.test(msg)) {
    return "The FG table isn’t set up yet: run supabase/migrations/0011_fg_item.sql in Supabase.";
  }
  return msg;
}

/* ── Photos ───────────────────────────────────────── */

export type FgPhotoResult = { ok: true; photo_path: string; photoUrl: string } | Fail;

/** Upload (or replace) the photo of one article. */
export async function fgUploadPhoto(formData: FormData): Promise<FgPhotoResult> {
  const id = Number(formData.get("id"));
  const file = formData.get("photo");
  if (!Number.isInteger(id) || id <= 0) return { ok: false, error: "Missing item." };
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose an image." };
  if (!ALLOWED.has(file.type)) return { ok: false, error: "Use a JPEG, PNG, WebP or GIF image." };
  if (file.size > MAX_BYTES) return { ok: false, error: "Image is larger than the 8 MB limit." };

  const w = await writer();
  if ("ok" in w) return w;

  const { data: row, error: readErr } = await w.sb.from(FG_TABLE).select("family, inv, photo_path").eq("id", id).single();
  if (readErr || !row) return { ok: false, error: friendly(readErr?.message ?? "Item not found.") };

  let uploaded;
  try {
    uploaded = await uploadImage(file, `fg-library/${safe(row.family)}`, `${safe(row.inv || `id-${id}`)}-${Date.now()}`);
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : "Photo upload failed." };
  }

  const { error } = await w.sb
    .from(FG_TABLE)
    .update({ photo_path: uploaded.publicId, photo_updated_at: new Date().toISOString(), updated_by: w.who })
    .eq("id", id);
  if (error) {
    await destroyImage(uploaded.publicId);
    return { ok: false, error: friendly(error.message) };
  }
  if (row.photo_path && row.photo_path !== uploaded.publicId) await destroyImage(row.photo_path);

  refresh();
  return { ok: true, photo_path: uploaded.publicId, photoUrl: photoUrl(uploaded.publicId) ?? uploaded.url };
}

export async function fgRemovePhoto(id: number): Promise<{ ok: true } | Fail> {
  const w = await writer();
  if ("ok" in w) return w;
  const { data: row } = await w.sb.from(FG_TABLE).select("photo_path").eq("id", id).single();
  const { error } = await w.sb
    .from(FG_TABLE)
    .update({ photo_path: null, photo_updated_at: null, updated_by: w.who })
    .eq("id", id);
  if (error) return { ok: false, error: friendly(error.message) };
  if (row?.photo_path) await destroyImage(row.photo_path);
  refresh();
  return { ok: true };
}

/* ── Single article ───────────────────────────────── */

export type FgItemResult = { ok: true; item: FgItem } | Fail;

/** Edit one article's details (season, family, INV, name, colour, …). */
export async function fgUpdateItem(id: number, patch: FgPatch): Promise<FgItemResult> {
  const p = cleanPatch(patch);
  if (typeof p === "string") return { ok: false, error: p };
  const w = await writer();
  if ("ok" in w) return w;

  const { data: cur, error: readErr } = await w.sb.from(FG_TABLE).select("family").eq("id", id).single();
  if (readErr || !cur) return { ok: false, error: friendly(readErr?.message ?? "Item not found.") };

  const update: Record<string, unknown> = { ...p, updated_by: w.who };
  // Moving to another family gives the article the next serial number there.
  if (p.family && p.family !== cur.family) update.sr = await nextSr(w.sb, p.family);

  const { data, error } = await w.sb.from(FG_TABLE).update(update).eq("id", id).select(FG_SELECT).single();
  if (error) return { ok: false, error: friendly(error.message) };
  refresh();
  return { ok: true, item: data as FgItem };
}

export async function fgDeleteItem(id: number): Promise<{ ok: true } | Fail> {
  const w = await writer();
  if ("ok" in w) return w;
  const { data: row } = await w.sb.from(FG_TABLE).select("photo_path").eq("id", id).single();
  const { error } = await w.sb.from(FG_TABLE).delete().eq("id", id);
  if (error) return { ok: false, error: friendly(error.message) };
  if (row?.photo_path) {
    try { await destroyImage(row.photo_path); } catch { /* the row is gone either way */ }
  }
  refresh();
  return { ok: true };
}

/** Add one article by hand. */
export async function fgAddItem(patch: FgPatch): Promise<FgItemResult> {
  const p = cleanPatch(patch);
  if (typeof p === "string") return { ok: false, error: p };
  if (!p.family) return { ok: false, error: "Enter a family." };
  const w = await writer({ passcode: true });
  if ("ok" in w) return w;
  const sr = await nextSr(w.sb, p.family);
  const { data, error } = await w.sb
    .from(FG_TABLE)
    .insert({ ...p, family: p.family, sr, updated_by: w.who })
    .select(FG_SELECT)
    .single();
  if (error) return { ok: false, error: friendly(error.message) };
  refresh();
  return { ok: true, item: data as FgItem };
}

/* ── Seasons & families (bulk) ────────────────────── */

export type FgCountResult = { ok: true; changed: number } | Fail;

/** Set the season of every article in a family (optionally only those in one season). */
export async function fgSetFamilySeason(
  family: string,
  season: string | null,
  onlyFromSeason?: string | null
): Promise<FgCountResult> {
  const fam = clean(family);
  if (!fam) return { ok: false, error: "Missing family." };
  const w = await writer({ passcode: true });
  if ("ok" in w) return w;
  let q = w.sb.from(FG_TABLE).update({ season: clean(season, 60), updated_by: w.who }).eq("family", fam);
  if (onlyFromSeason !== undefined) q = onlyFromSeason == null ? q.is("season", null) : q.eq("season", onlyFromSeason);
  const { data, error } = await q.select("id");
  if (error) return { ok: false, error: friendly(error.message) };
  refresh();
  return { ok: true, changed: data?.length ?? 0 };
}

/** Rename a season or a family everywhere it's used. */
export async function fgRename(kind: "season" | "family", from: string, to: string): Promise<FgCountResult> {
  const src = clean(from), dst = clean(to, 60);
  if (!src || !dst) return { ok: false, error: "Enter the new name." };
  if (src === dst) return { ok: true, changed: 0 };
  const w = await writer({ passcode: true });
  if ("ok" in w) return w;

  if (kind === "season") {
    const { data, error } = await w.sb.from(FG_TABLE).update({ season: dst, updated_by: w.who }).eq("season", src).select("id");
    if (error) return { ok: false, error: friendly(error.message) };
    refresh();
    return { ok: true, changed: data?.length ?? 0 };
  }

  // Family: merging into an existing family renumbers the moved articles after
  // its last serial, so (family, sr) stays unique.
  const { data: rows, error: readErr } = await w.sb.from(FG_TABLE).select("id, sr").eq("family", src).order("sr");
  if (readErr) return { ok: false, error: friendly(readErr.message) };
  let sr = (await nextSr(w.sb, dst)) - 1;
  const merging = sr > 0;
  for (const r of rows ?? []) {
    const { error } = await w.sb
      .from(FG_TABLE)
      .update({ family: dst, sr: merging ? ++sr : r.sr, updated_by: w.who })
      .eq("id", r.id);
    if (error) return { ok: false, error: friendly(error.message) };
  }
  refresh();
  return { ok: true, changed: rows?.length ?? 0 };
}

/* ── Excel import ─────────────────────────────────── */

export type FgImportRow = {
  key: string;
  inv: string | null;
  name: string | null;
  family: string;
  model: string | null;
  category: string | null;
  colour: string | null;
  customer: string | null;
  hasPhoto: boolean;
};

export type FgImportOutcome = {
  key: string;
  id: number;
  status: "added" | "updated";
  /** Upload this row's photo: it has one in the file and the item needs it. */
  wantsPhoto: boolean;
};

export type FgImportResult = { ok: true; outcomes: FgImportOutcome[] } | Fail;

/**
 * Save a batch of rows read from a workbook. Articles are matched on INV: a
 * known INV updates that article's details (its family and serial stay),
 * a new one is added at the end of its family. The season is applied when
 * given; otherwise an existing article keeps its season.
 */
export async function fgImportRows(
  rows: FgImportRow[],
  opts: { season: string | null; replacePhotos: boolean }
): Promise<FgImportResult> {
  if (!Array.isArray(rows) || rows.length === 0) return { ok: false, error: "No rows to import." };
  if (rows.length > 300) return { ok: false, error: "Send at most 300 rows at a time." };
  const w = await writer({ passcode: true });
  if ("ok" in w) return w;
  const season = clean(opts?.season, 60);

  const invs = [...new Set(rows.map((r) => clean(r.inv)?.toUpperCase()).filter((x): x is string => !!x))];
  const existing = new Map<string, { id: number; photo_path: string | null }>();
  if (invs.length) {
    const { data, error } = await w.sb.from(FG_TABLE).select("id, inv, photo_path").in("inv", invs);
    if (error) return { ok: false, error: friendly(error.message) };
    for (const r of data ?? []) if (r.inv) existing.set(String(r.inv).toUpperCase(), { id: r.id, photo_path: r.photo_path });
  }

  const srNext = new Map<string, number>();
  const outcomes: FgImportOutcome[] = [];

  for (const r of rows) {
    const inv = clean(r.inv, 40)?.toUpperCase() ?? null;
    const family = clean(r.family, 60);
    if (!family) return { ok: false, error: `Row ${r.key} has no family.` };
    const fields = {
      inv,
      name: clean(r.name),
      model: clean(r.model, 80),
      category: clean(r.category, 60),
      colour: clean(r.colour, 60),
      customer: clean(r.customer, 60),
      updated_by: w.who,
      ...(season ? { season } : {}),
    };

    const found = inv ? existing.get(inv) : undefined;
    if (found) {
      const { error } = await w.sb.from(FG_TABLE).update(fields).eq("id", found.id);
      if (error) return { ok: false, error: `${inv}: ${friendly(error.message)}` };
      outcomes.push({ key: r.key, id: found.id, status: "updated", wantsPhoto: r.hasPhoto && (opts.replacePhotos || !found.photo_path) });
      continue;
    }

    if (!srNext.has(family)) srNext.set(family, await nextSr(w.sb, family));
    const sr = srNext.get(family)!;
    srNext.set(family, sr + 1);
    const { data, error } = await w.sb
      .from(FG_TABLE)
      .insert({ ...fields, family, sr, season })
      .select("id")
      .single();
    if (error || !data) return { ok: false, error: `${inv ?? r.key}: ${friendly(error?.message ?? "insert failed")}` };
    if (inv) existing.set(inv, { id: data.id, photo_path: null });
    outcomes.push({ key: r.key, id: data.id, status: "added", wantsPhoto: r.hasPhoto });
  }

  refresh();
  return { ok: true, outcomes };
}
