import ExcelJS from "exceljs";
import { clean, familyFor, parseItemName, titleCase } from "@/lib/fg";

/** One finished-goods article read from an uploaded workbook. */
export type FgSheetRow = {
  /** Stable key for this upload: "<sheet>#<row>". */
  key: string;
  sheet: string;
  row: number;
  inv: string | null;
  name: string | null;
  family: string;
  model: string | null;
  category: string | null;
  colour: string | null;
  customer: string | null;
  photo: Blob | null;
};

export type FgSheet = {
  name: string;
  /** Default family for the sheet (the sheet name, tidied). */
  family: string;
  rows: FgSheetRow[];
  /** Why the sheet can't be imported, e.g. no INV column. */
  skipReason?: string;
};

function text(v: ExcelJS.CellValue): string {
  if (v == null) return "";
  if (typeof v === "object") {
    if (v instanceof Date) return "";
    if ("result" in v) return text(v.result as ExcelJS.CellValue);
    if ("richText" in v) return v.richText.map((t) => t.text).join("");
    if ("text" in v) return String(v.text);
    return "";
  }
  return String(v).trim();
}

/**
 * Read every sheet of a finished-goods workbook. A sheet is one family; it
 * needs an "INV" column, and an "ITEM NAME" column (or the column after INV).
 * A photo belongs to the row its top edge sits in. Sheets without an INV
 * column (e.g. a workflow tracker) are returned with a skipReason.
 */
export async function readFgWorkbook(buf: ArrayBuffer): Promise<FgSheet[]> {
  const wb = new ExcelJS.Workbook();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await wb.xlsx.load(buf as any);
  const out: FgSheet[] = [];

  for (const ws of wb.worksheets) {
    const sheet: FgSheet = { name: ws.name, family: titleCase(ws.name), rows: [] };
    out.push(sheet);

    let headerRow = 0, invCol = 0, nameCol = 0;
    for (let r = 1; r <= Math.min(10, ws.rowCount) && !headerRow; r++) {
      ws.getRow(r).eachCell((cell, c) => {
        const h = text(cell.value).toLowerCase();
        if (!invCol && /^(inv|inv code|inv no\.?|item code|article|article no\.?)$/.test(h)) { invCol = c; headerRow = r; }
        if (!nameCol && /item ?name|^name$|description/.test(h)) nameCol = c;
      });
    }
    if (!headerRow) {
      sheet.skipReason = "No INV column";
      continue;
    }
    if (!nameCol) nameCol = invCol + 1;

    const photos = new Map<number, Blob>();
    for (const img of ws.getImages()) {
      const tl = img.range.tl as { nativeRow?: number; row?: number };
      const row = Math.floor(tl.nativeRow ?? tl.row ?? 0) + 1;
      if (row <= headerRow || photos.has(row)) continue;
      const data = wb.getImage(Number(img.imageId));
      if (!data?.buffer) continue;
      const ext = (data.extension || "jpeg").toLowerCase();
      const type = ext === "png" ? "image/png" : ext === "gif" ? "image/gif" : "image/jpeg";
      photos.set(row, new Blob([data.buffer as unknown as ArrayBuffer], { type }));
    }

    for (let r = headerRow + 1; r <= ws.rowCount; r++) {
      const row = ws.getRow(r);
      const inv = clean(text(row.getCell(invCol).value), 40);
      const name = clean(text(row.getCell(nameCol).value), 200);
      if (!inv && !name) continue; // blank or note rows
      const p = parseItemName(name);
      sheet.rows.push({
        key: `${ws.name}#${r}`,
        sheet: ws.name,
        row: r,
        inv: inv ? inv.toUpperCase() : null,
        name,
        family: familyFor(ws.name, p),
        model: p.model,
        category: p.category,
        colour: p.colour,
        customer: p.customer,
        photo: photos.get(r) ?? null,
      });
    }
    if (sheet.rows.length === 0) sheet.skipReason = "No items";
  }
  return out;
}
