import ExcelJS from "exceljs";
import { GROUP_HEADERS, normGroup } from "./parse-workbook";

const SR_SYNONYMS = ["sr no", "sr", "serial", "serial no", "s.no", "s no", "sno"];
const GROUP_SYNONYMS = GROUP_HEADERS;

/**
 * Plain value of an ExcelJS cell: a formula cell gives its calculated result
 * (e.g. an SR column built with =COUNTA(...)), rich text gives its text.
 */
function cellValue(v: ExcelJS.CellValue): string | number | null {
  if (v == null) return null;
  if (typeof v === "number" || typeof v === "string") return v;
  if (typeof v === "object") {
    if ("result" in v) return cellValue(v.result as ExcelJS.CellValue);
    if ("richText" in v) return v.richText.map((t) => t.text).join("");
    if ("text" in v) return String(v.text);
  }
  return String(v);
}

export type ClientExtractedImage = {
  department: string;
  thaily: string;
  sr: number;
  blob: Blob;
  extension: string;
};

export async function extractExcelImagesClient(
  buf: ArrayBuffer,
  department: string,
  srOffsets?: Record<string, number>
): Promise<ClientExtractedImage[]> {
  const wb = new ExcelJS.Workbook();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await wb.xlsx.load(buf as any);

  const imagesMap = new Map<string, ClientExtractedImage>();

  for (const ws of wb.worksheets) {
    const sheetName = ws.name;
    const m = /(\d+)\s*$/.exec(sheetName);
    const sheetGroup = m ? m[1] : "All";

    const headerRow = ws.getRow(1);
    let srColIdx: number | null = null;
    let groupColIdx: number | null = null;

    headerRow.eachCell((cell, colNumber) => {
      const h = String(cellValue(cell.value) ?? "").trim().toLowerCase();
      if (SR_SYNONYMS.includes(h)) {
        srColIdx = colNumber;
      } else if (GROUP_SYNONYMS.includes(h)) {
        groupColIdx = colNumber;
      }
    });

    if (srColIdx === null) continue;

    const images = ws.getImages();
    for (const img of images) {
      const tlRow = typeof img.range.tl.row === "number" ? img.range.tl.row : (img.range.tl.nativeRow ?? 0);
      const brRow = (img.range.br && typeof img.range.br.row === "number")
        ? img.range.br.row
        : (img.range.br?.nativeRow ?? tlRow);
      const midRow = (tlRow + brRow) / 2;
      let rowIdx = Math.floor(midRow) + 1;

      if (rowIdx <= 1) continue;

      let row = ws.getRow(rowIdx);
      let srVal = cellValue(row.getCell(srColIdx).value);

      if (srVal == null || srVal === "") {
        const altIdx = Math.floor(tlRow) + 1;
        if (altIdx > 1) {
          const altRow = ws.getRow(altIdx);
          const altVal = cellValue(altRow.getCell(srColIdx).value);
          if (altVal != null && altVal !== "") {
            rowIdx = altIdx;
            row = altRow;
            srVal = altVal;
          }
        }
      }

      if (srVal == null || srVal === "") continue;
      const rawSr = Number(String(srVal).replace(/,/g, "").trim());
      if (!Number.isFinite(rawSr)) continue;

      let thaily = sheetGroup;
      if (groupColIdx !== null) {
        const gVal = cellValue(row.getCell(groupColIdx).value);
        if (gVal != null && String(gVal).trim() !== "") {
          thaily = normGroup(String(gVal).trim());
        }
      }

      const sr = rawSr + (srOffsets?.[thaily] ?? 0);

      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const imgData = wb.getImage(Number(img.imageId) || (img.imageId as any));
      if (!imgData || !imgData.buffer) continue;

      const ext = (imgData.extension || "jpeg").toLowerCase();
      const mime = ext === "png" ? "image/png" : ext === "webp" ? "image/webp" : "image/jpeg";
      const blob = new Blob([imgData.buffer], { type: mime });

      const key = `${department}::${thaily}::${sr}`;
      imagesMap.set(key, {
        department,
        thaily,
        sr,
        blob,
        extension: ext,
      });
    }
  }

  return Array.from(imagesMap.values());
}

export type RowImage = { sheet: string; row: number; blob: Blob; extension: string };

/**
 * Every embedded image with the sheet and 1-based Excel row it sits in, for
 * matching photos to rows that have no SR in the file.
 */
export async function extractImagesByRow(buf: ArrayBuffer): Promise<RowImage[]> {
  const wb = new ExcelJS.Workbook();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await wb.xlsx.load(buf as any);
  const out: RowImage[] = [];
  for (const ws of wb.worksheets) {
    for (const img of ws.getImages()) {
      const tlRow = typeof img.range.tl.row === "number" ? img.range.tl.row : (img.range.tl.nativeRow ?? 0);
      const brRow = (img.range.br && typeof img.range.br.row === "number")
        ? img.range.br.row
        : (img.range.br?.nativeRow ?? tlRow);
      const row = Math.floor((tlRow + brRow) / 2) + 1;
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const imgData = wb.getImage(Number(img.imageId) || (img.imageId as any));
      if (!imgData || !imgData.buffer) continue;
      const extension = (imgData.extension || "jpeg").toLowerCase();
      const type = extension === "png" ? "image/png" : extension === "webp" ? "image/webp" : "image/jpeg";
      out.push({ sheet: ws.name, row, blob: new Blob([imgData.buffer], { type }), extension });
    }
  }
  return out;
}
