import * as XLSX from "xlsx";
import { computePcs } from "./pcs";

export type ParsedRow = {
  department: string;
  thaily: string;
  sr: number;
  size: string | null;
  colour: string | null;
  character: string | null;
  name: string | null;
  inventory: number | null;
  uom: string | null;
  qty_pcs: number | null;
  extra: Record<string, string>;
};

const norm = (h: unknown) => String(h ?? "").trim().toLowerCase();
const clean = (v: unknown): string | null => {
  if (v === null || v === undefined) return null;
  const s = String(v).trim();
  return s === "" ? null : s;
};
const num = (v: unknown): number | null => {
  const s = clean(v);
  if (s === null) return null;
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) ? n : null;
};

// Header synonyms → our core fields. First match wins.
export const GROUP_HEADERS = [
  "thaily", "thally", "thaly", "thaili", "thali",
  "thaily no", "thaily no.", "thally no", "thally no.", "thaily number", "thally number",
  "group", "group no", "group no.",
];

const MAP: Record<string, string[]> = {
  sr: ["sr no", "sr", "serial", "serial no", "s.no", "s no", "sno"],
  thaily: GROUP_HEADERS,
  size: ["size"],
  colourCode: ["colour code", "color code"],
  colour: ["colour", "color"],
  character: ["character(design)", "character", "design"],
  name: ["item name", "name", "article name"],
  updatedInventory: ["updated qty", "updated stock", "new qty", "new stock", "revised qty", "revised stock", "update qty", "update stock"],
  inventory: ["stock (pcs)", "stock", "inventory", "qty", "quantity", "stock qty", "soh", "stock on hand"],
  uom: ["uom", "unit"],
  inv: ["inv", "inv no", "inv no.", "inv code", "lot", "invoice", "invoice no", "inv_no", "inv_code", "inv."],
};

// Columns we consume into typed fields (so they don't also land in `extra`).
const CONSUMED = new Set([
  ...MAP.sr, ...MAP.thaily, ...MAP.size, ...MAP.colourCode, ...MAP.colour,
  ...MAP.character, ...MAP.name, ...MAP.updatedInventory, ...MAP.inventory, ...MAP.uom,
  "chain image", "image", "image map", "photo", "picture", // embedded-image columns: ignored here
]);

// "Thaily 1" / "Thally-1" / "Group 2" → "1" / "2", so values typed in a
// column match the numeric groups taken from sheet names.
export function normGroup(v: string): string {
  const m = /^(?:thai?l+y|thali|thaili|group)\s*(?:no\.?)?\s*[-:#.]?\s*(\S.*)$/i.exec(v);
  return m ? m[1].trim() : v;
}

// SheetJS only keeps a merged cell's value in its top-left cell; copy it into
// every cell of the merge so e.g. a Thaily merged down many rows applies to all.
function fillMerges(ws: XLSX.WorkSheet) {
  for (const mg of ws["!merges"] ?? []) {
    const src = ws[XLSX.utils.encode_cell(mg.s)];
    if (!src) continue;
    for (let r = mg.s.r; r <= mg.e.r; r++) {
      for (let c = mg.s.c; c <= mg.e.c; c++) {
        if (r === mg.s.r && c === mg.s.c) continue;
        ws[XLSX.utils.encode_cell({ r, c })] = { ...src };
      }
    }
  }
}

function titleCase(h: string): string {
  return h.replace(/\b\w/g, (m) => m.toUpperCase());
}

export function parseWorkbook(buf: ArrayBuffer, department: string): ParsedRow[] {
  const wb = XLSX.read(buf, { type: "array" });
  const out: ParsedRow[] = [];

  for (const sheetName of wb.SheetNames) {
    const ws = wb.Sheets[sheetName];
    fillMerges(ws);
    const aoa = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, blankrows: false });
    if (!aoa.length) continue;

    const header = (aoa[0] as unknown[]).map(norm);
    const idx: Record<string, number> = {};
    header.forEach((h, i) => { if (!(h in idx)) idx[h] = i; });
    const col = (names: string[]): number | undefined => {
      for (const n of names) if (n in idx) return idx[n];
      return undefined;
    };

    const iSr = col(MAP.sr);
    if (iSr === undefined) continue; // not a data sheet

    // Group: an explicit Thaily/Group column, else the sheet's trailing number,
    // else "All".
    const iGroup = col(MAP.thaily);
    const m = /(\d+)\s*$/.exec(sheetName);
    const sheetGroup = m ? m[1] : "All";

    const iColourCode = col(MAP.colourCode);
    const iColour = col(MAP.colour);
    const iInv = col(MAP.inv);

    for (const rowRaw of aoa.slice(1)) {
      const row = rowRaw as unknown[];
      const sr = num(row[iSr]);
      if (sr === null) continue;

      const rawGroup = iGroup !== undefined ? clean(row[iGroup]) : null;
      const group = rawGroup !== null ? normGroup(rawGroup) : sheetGroup;

      // colour: prefer the code column; if both code and full colour exist, the
      // full name goes to extra.
      let colour: string | null = null;
      const extra: Record<string, string> = {};
      if (iColourCode !== undefined) {
        colour = clean(row[iColourCode]);
        const full = iColour !== undefined ? clean(row[iColour]) : null;
        if (full) extra["Colour"] = full;
        if (!colour && full) colour = full;
      } else if (iColour !== undefined) {
        colour = clean(row[iColour]);
      }

      if (iInv !== undefined) {
        const inv = clean(row[iInv]);
        if (inv) extra["INV"] = inv;
      }

      // Any other unrecognised column → extra, keyed by its original header.
      header.forEach((h, i) => {
        if (!h || CONSUMED.has(h) || MAP.inv.includes(h)) return;
        const v = clean(row[i]);
        if (v !== null && !(titleCase(h) in extra)) extra[titleCase(h)] = v;
      });

      const iSize = col(MAP.size);
      const iChar = col(MAP.character);
      const iName = col(MAP.name);
      const iUpdatedInv = col(MAP.updatedInventory);
      const iInvq = col(MAP.inventory);
      const iUom = col(MAP.uom);
      // Infer UOM from a "Stock (Pcs)" style header when there's no UOM column.
      const stockHeader = (iUpdatedInv !== undefined ? MAP.updatedInventory : MAP.inventory).find((n) => n in idx);
      const inferredUom = stockHeader && /\(([^)]+)\)/.exec(stockHeader)?.[1];

      const size = iSize !== undefined ? clean(row[iSize]) : null;
      const updatedVal = iUpdatedInv !== undefined ? num(row[iUpdatedInv]) : null;
      const inventory = updatedVal !== null ? updatedVal : (iInvq !== undefined ? num(row[iInvq]) : null);
      const uom = (iUom !== undefined ? clean(row[iUom]) : null) ?? (inferredUom ? titleCase(inferredUom) : null);

      out.push({
        department,
        thaily: group,
        sr,
        size,
        colour,
        character: iChar !== undefined ? clean(row[iChar]) : null,
        name: iName !== undefined ? clean(row[iName]) : null,
        inventory,
        uom,
        qty_pcs: computePcs(uom, inventory, size),
        extra,
      });
    }
  }

  return out;
}
