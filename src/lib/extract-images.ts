import ExcelJS from "exceljs";
import { uploadImage, uploadConfigured } from "./cloudinary";
import type { SupabaseClient } from "@supabase/supabase-js";
import { GROUP_HEADERS, normGroup } from "./parse-workbook";
import { ITEM_TABLE } from "@/lib/tables";

function safe(seg: string): string {
  return seg.replace(/[^a-zA-Z0-9._-]/g, "_");
}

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

export type ExtractedImage = {
  department: string;
  thaily: string;
  sr: number;
  buffer: Buffer;
  extension: string;
};

const SR_SYNONYMS = ["sr no", "sr", "serial", "serial no", "s.no", "s no", "sno"];
const GROUP_SYNONYMS = GROUP_HEADERS;

/**
 * Extract embedded photos from each worksheet in the Excel workbook,
 * upload them to Cloudinary, and update the rm_item photo_path in Supabase.
 */
export async function extractAndUploadExcelImages(
  buf: ArrayBuffer | Buffer,
  department: string,
  supabase: SupabaseClient,
  srOffsets?: Record<string, number>
): Promise<number> {
  if (!uploadConfigured()) return 0;

  const wb = new ExcelJS.Workbook();
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  await wb.xlsx.load(buf as any);

  const imagesMap = new Map<string, ExtractedImage>();

  for (const ws of wb.worksheets) {
    const sheetName = ws.name;
    const m = /(\d+)\s*$/.exec(sheetName);
    // Align exactly with parse-workbook.ts group naming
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
      // Calculate vertical center of the image anchor to precisely identify row
      const tlRow = typeof img.range.tl.row === "number" ? img.range.tl.row : (img.range.tl.nativeRow ?? 0);
      const brRow = (img.range.br && typeof img.range.br.row === "number")
        ? img.range.br.row
        : (img.range.br?.nativeRow ?? tlRow);
      const midRow = (tlRow + brRow) / 2;
      let rowIdx = Math.floor(midRow) + 1;

      if (rowIdx <= 1) continue;

      let row = ws.getRow(rowIdx);
      let srVal = cellValue(row.getCell(srColIdx).value);

      // Fallback check if top-left or adjacent row contains the SR number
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

      const key = `${department}::${thaily}::${sr}`;
      imagesMap.set(key, {
        department,
        thaily,
        sr,
        buffer: Buffer.from(imgData.buffer),
        extension: imgData.extension || "jpeg",
      });
    }
  }

  const imagesToUpload = Array.from(imagesMap.values());

  if (imagesToUpload.length === 0) return 0;

  let uploadedCount = 0;
  const CONCURRENCY = 5;
  for (let i = 0; i < imagesToUpload.length; i += CONCURRENCY) {
    const chunk = imagesToUpload.slice(i, i + CONCURRENCY);
    await Promise.all(
      chunk.map(async (item) => {
        try {
          const ext = item.extension.toLowerCase();
          const mime = ext === "jpg" || ext === "jpeg" ? "image/jpeg" : `image/${ext}`;
          const file = new File([new Uint8Array(item.buffer)], `photo.${ext}`, { type: mime });
          const folder = `rm-stock/thaily-${safe(item.thaily)}`;
          const publicId = `${safe(String(item.sr))}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
          const uploaded = await uploadImage(file, folder, publicId);

          await supabase
            .from(ITEM_TABLE)
            .update({ photo_path: uploaded.publicId, photo_updated_at: new Date().toISOString() })
            .eq("department", item.department)
            .eq("thaily", item.thaily)
            .eq("sr", item.sr);

          uploadedCount++;
        } catch {
          /* continue on single photo error */
        }
      })
    );
  }

  return uploadedCount;
}
