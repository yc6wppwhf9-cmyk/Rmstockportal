import ExcelJS from "exceljs";
import { readClient, isConfigured } from "@/lib/supabase";
import { fetchAllItems } from "@/lib/fetch-items";
import { isMeter } from "@/lib/pcs";
import { godownSplit, splitLabel } from "@/lib/godown";
import type { RmItem } from "@/lib/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const CLOUD = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME;

function enc(publicId: string): string {
  return publicId.split("/").map(encodeURIComponent).join("/");
}
// A small, cell-sized rendition keeps the download light and fast.
function thumbUrl(publicId: string): string | null {
  if (!CLOUD) return null;
  // Padded to a square so it fills the photo cell without stretching.
  return `https://res.cloudinary.com/${CLOUD}/image/upload/w_200,h_200,c_pad,b_white,q_auto,f_jpg/${enc(publicId)}`;
}
// Full-size delivery URL for the clickable column.
function fullUrl(publicId: string): string {
  if (!CLOUD) return "";
  return `https://res.cloudinary.com/${CLOUD}/image/upload/${enc(publicId)}`;
}
function slug(s: string): string {
  return s.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-|-$/g, "").toLowerCase();
}
// Excel sheet names: max 31 chars, no []:*?/\
function sheetName(s: string): string {
  return (s.replace(/[[\]:*?/\\]/g, " ").trim() || "Sheet").slice(0, 31);
}

const INV_KEYS = ["INV", "inv", "Inv", "INV No", "INV Code"];
// Internal bookkeeping fields that shouldn't appear as columns.
const PHOTO_COL_WIDTH = 18;
const PHOTO_ROW_HEIGHT = 100;
const HIDDEN_EXTRA = new Set(["Qty (Pcs)", "Updated"]);
const EXTRA_ORDER = ["Godown", "Brand", "Colour", "Remarks"];

async function mapLimit<T>(items: T[], limit: number, fn: (t: T, i: number) => Promise<void>) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const idx = i++;
      await fn(items[idx], idx);
    }
  });
  await Promise.all(workers);
}

export async function GET(req: Request) {
  if (!isConfigured()) return new Response("Supabase not configured.", { status: 500 });

  const { searchParams } = new URL(req.url);
  const dept = searchParams.get("department")?.trim();

  let rows;
  try {
    rows = await fetchAllItems(readClient(), { department: dept || undefined });
  } catch (e) {
    return new Response(e instanceof Error ? e.message : "read failed", { status: 500 });
  }

  // Strictly filter by department when requested
  if (dept) {
    rows = rows.filter((r) => r.department.toLowerCase() === dept.toLowerCase());
  }

  const wb = new ExcelJS.Workbook();
  wb.creator = "RM Stock Portal";

  // One worksheet per department.
  const byDept = new Map<string, RmItem[]>();
  for (const r of rows) {
    const list = byDept.get(r.department) ?? [];
    list.push(r);
    byDept.set(r.department, list);
  }
  if (byDept.size === 0) byDept.set(dept || "RM Stock", []);

  for (const [d, items] of byDept) {
    const ws = wb.addWorksheet(sheetName(d), { views: [{ state: "frozen", ySplit: 1 }] });
    const ex = (it: RmItem) => (it.extra ?? {}) as Record<string, string>;
    const filled = (v: unknown) => v !== null && v !== undefined && String(v).trim() !== "";

    // Columns: only the ones this department actually uses. Group only when
    // there is more than one; Qty (Pcs) only for metre stock (for piece stock
    // it would just repeat Inventory).
    type Col = { header: string; width: number; get: (it: RmItem) => unknown };
    const base: (Col & { always?: boolean })[] = [
      { header: "Group", width: 10, get: (it) => it.thaily },
      { header: "SR", width: 7, get: (it) => it.sr, always: true },
      { header: "Photo", width: PHOTO_COL_WIDTH, get: () => "", always: true },
      { header: "Item Name", width: 34, get: (it) => it.name },
      { header: "Design", width: 22, get: (it) => it.character },
      { header: "Size", width: 12, get: (it) => it.size },
      { header: "Colour", width: 12, get: (it) => it.colour },
      { header: "Stock", width: 12, get: (it) => it.inventory, always: true },
      { header: "UOM", width: 8, get: (it) => it.uom },
      { header: "Qty (Pcs)", width: 12, get: (it) => (isMeter(it.uom) ? it.qty_pcs : null) },
      { header: "INV Code", width: 14, get: (it) => INV_KEYS.map((k) => ex(it)[k]).find(filled) ?? "" },
    ];
    const groups = new Set(items.map((it) => it.thaily));
    const cols: Col[] = base.filter((c) =>
      c.header === "Group" ? groups.size > 1 : c.always || items.some((it) => filled(c.get(it)))
    );
    // Department-specific fields (Godown, Brand, Remarks, Colour name…).
    const extraKeys = [...new Set(items.flatMap((it) => Object.keys(ex(it))))]
      .filter((k) => !INV_KEYS.includes(k) && !HIDDEN_EXTRA.has(k) && items.some((it) => filled(ex(it)[k])))
      .sort((a, b) => (EXTRA_ORDER.indexOf(a) + 1 || 99) - (EXTRA_ORDER.indexOf(b) + 1 || 99) || a.localeCompare(b));
    for (const k of extraKeys) cols.push({ header: k, width: k === "Remarks" ? 36 : 14, get: (it) => ex(it)[k] });
    // Items held in more than one godown: their split, next to Godown.
    if (items.some((it) => godownSplit(it).length)) {
      const at = cols.findIndex((c) => c.header === "Godown");
      cols.splice(at < 0 ? cols.length : at + 1, 0,
        { header: "Godown Stock", width: 24, get: (it) => splitLabel(godownSplit(it)) });
    }

    ws.columns = cols.map((c) => ({ header: c.header, width: c.width }));
    const head = ws.getRow(1);
    head.font = { bold: true };
    head.alignment = { vertical: "middle" };

    for (const it of items) {
      const row = ws.addRow(cols.map((c) => {
        const v = c.get(it);
        return filled(v) ? v : "";
      }));
      row.alignment = { vertical: "middle", wrapText: true };
    }
    if (items.length) ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: items.length + 1, column: cols.length } };

    // Photos sit inside their own cell and are anchored to it on both corners
    // ("move and size with cells"), so filtering or sorting hides/moves them
    // with their row instead of stacking them on top of each other.
    const photoCol = cols.findIndex((c) => c.header === "Photo");
    await mapLimit(items, 6, async (it, i) => {
      if (!it.photo_path) return;
      const url = thumbUrl(it.photo_path);
      if (!url) return;
      try {
        const res = await fetch(url);
        if (!res.ok) return;
        const buffer = Buffer.from(await res.arrayBuffer());
        const imgId = wb.addImage({ buffer: buffer as unknown as ExcelJS.Buffer, extension: "jpeg" });
        const r = i + 1; // zero-based sheet row of this item (row 0 is the header)
        ws.getRow(r + 1).height = PHOTO_ROW_HEIGHT;
        // Offsets in EMU: ExcelJS's own column-width estimate is far too
        // small, which shrinks the photo to a sliver.
        const cellW = Math.trunc(PHOTO_COL_WIDTH * 7 + 5) * 9525, cellH = PHOTO_ROW_HEIGHT * 12700;
        const padX = Math.round(cellW * 0.04), padY = Math.round(cellH * 0.03);
        ws.addImage(imgId, {
          tl: { nativeCol: photoCol, nativeColOff: padX, nativeRow: r, nativeRowOff: padY },
          br: { nativeCol: photoCol, nativeColOff: cellW - padX, nativeRow: r, nativeRowOff: cellH - padY },
          editAs: "twoCell",
        } as unknown as ExcelJS.ImageRange);
      } catch {
        /* skip a photo that fails to fetch */
      }
    });
  }

  const body = await wb.xlsx.writeBuffer();
  const name = `rm-stock${dept ? "-" + slug(dept) : ""}.xlsx`;
  return new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename="${name}"`,
      "Cache-Control": "no-store",
    },
  });
}
