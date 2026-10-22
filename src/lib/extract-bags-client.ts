import ExcelJS from "exceljs";

/** One finished bag read from a workbook: its INV, item name and photo. */
export type BagRow = {
  sheet: string;
  row: number;
  inv: string;
  name: string;
  photo: Blob | null;
};

function text(v: ExcelJS.CellValue): string {
  if (v == null) return "";
  if (typeof v === "object") {
    if ("result" in v) return text(v.result as ExcelJS.CellValue);
    if ("richText" in v) return v.richText.map((t) => t.text).join("");
    if ("text" in v) return String(v.text);
  }
  return String(v).trim();
}

/**
 * Read every sheet that has an "INV" header (and an item-name column) and
 * return one entry per bag with the photo anchored on that row. Sheets with
 * no INV header (e.g. "sampling pending") are skipped.
 */
export async function extractBags(buf: ArrayBuffer): Promise<BagRow[]> {
  const wb = new ExcelJS.Workbook();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await wb.xlsx.load(buf as any);
  const out: BagRow[] = [];

  for (const ws of wb.worksheets) {
    // Find the header row (first 10 rows) with an INV column.
    let headerRow = 0, invCol = 0, nameCol = 0;
    for (let r = 1; r <= Math.min(10, ws.rowCount) && !headerRow; r++) {
      ws.getRow(r).eachCell((cell, c) => {
        const h = text(cell.value).toLowerCase();
        if (!invCol && /^(inv|inv code|inv no\.?|item code)$/.test(h)) { invCol = c; headerRow = r; }
        if (!nameCol && /item ?name|^name$|description/.test(h)) nameCol = c;
      });
    }
    if (!headerRow) continue;
    if (!nameCol) nameCol = invCol + 1;

    // Photos keyed by the sheet row they start on.
    const photos = new Map<number, Blob>();
    for (const img of ws.getImages()) {
      const row = Math.floor(img.range.tl.nativeRow ?? img.range.tl.row) + 1;
      if (photos.has(row)) continue;
      const data = wb.getImage(Number(img.imageId));
      if (!data?.buffer) continue;
      const ext = (data.extension || "jpeg").toLowerCase();
      photos.set(row, new Blob([data.buffer], { type: ext === "png" ? "image/png" : "image/jpeg" }));
    }

    for (let r = headerRow + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const inv = text(row.getCell(invCol).value);
      const name = text(row.getCell(nameCol).value);
      if (!inv && !photos.has(r)) continue; // notes like "sampling pending"
      out.push({ sheet: ws.name, row: r, inv, name, photo: photos.get(r) ?? null });
    }
  }
  return out;
}
