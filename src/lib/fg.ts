/**
 * FG Library — finished-goods photo catalogue. Shared by server and browser:
 * no Node-only imports here.
 */

export const FG_TABLE = "fg_item";

export const FG_SELECT =
  "id, season, family, sr, inv, name, model, category, colour, customer, photo_path, photo_updated_at, extra, updated_by";

export type FgItem = {
  id: number;
  season: string | null;
  family: string;
  sr: number;
  inv: string | null;
  name: string | null;
  model: string | null;
  category: string | null;
  colour: string | null;
  customer: string | null;
  photo_path: string | null;
  photo_updated_at: string | null;
  extra: Record<string, string> | null;
  updated_by: string | null;
};

/** Fields a user may edit on one article. */
export const FG_EDITABLE = ["season", "family", "inv", "name", "model", "category", "colour", "customer"] as const;
export type FgEditable = (typeof FG_EDITABLE)[number];
export type FgPatch = Partial<Record<FgEditable, string | null>>;

/** Short customer codes used inside item names. */
const CUSTOMERS: Record<string, string> = { DM: "DMart" };

/** "NEW YORK" → "New York", "STREAMER" → "Streamer"; mixed-case words are kept. */
export function titleCase(s: string): string {
  return s
    .trim()
    .replace(/\s+/g, " ")
    .split(" ")
    .map((w) => (w === w.toUpperCase() && /[A-Z]/.test(w) && w.length > 1 ? w[0] + w.slice(1).toLowerCase() : w))
    .join(" ");
}

export type ParsedName = {
  brand: string | null;
  /** Design within the family, e.g. "Cupcake 034", "Hiking Hunt 034". */
  model: string | null;
  /** The model without its number, e.g. "Cupcake", "Hiking Hunt". */
  modelFamily: string | null;
  category: string | null;
  customer: string | null;
  colour: string | null;
};

const NAME_RE = /^\s*(\S+)\s+(.+?)\s+(\d{1,4}[A-Za-z]?)\s+(.*?\bbag)\s+(?:([A-Z]{2,3})\s+)?(.+?)\s*$/i;

/**
 * Split an item name such as "Priority Cupcake 034 School bag DM LPNK" into
 * brand (Priority), model (Cupcake 034), category (School bag), customer
 * (DMart) and colour (LPNK). Names that don't follow the pattern give nulls,
 * and the full name is still kept on the item.
 */
export function parseItemName(name: string | null | undefined): ParsedName {
  const empty: ParsedName = { brand: null, model: null, modelFamily: null, category: null, customer: null, colour: null };
  if (!name) return empty;
  const m = NAME_RE.exec(name);
  if (!m) return empty;
  const [, brand, fam, num, category, cust, colour] = m;
  // A 2–3 letter word before the colour is a customer code only if we know it;
  // otherwise it's part of the colour (e.g. "LVD-BPNK" has no customer).
  const known = cust ? CUSTOMERS[cust.toUpperCase()] : undefined;
  const modelFamily = titleCase(fam);
  return {
    brand: titleCase(brand),
    model: `${modelFamily} ${num}`,
    modelFamily,
    // "School bag" / "School Bag" → "School Bag", so both spellings group together.
    category: category.trim().replace(/\s+/g, " ").toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()),
    customer: known ?? null,
    colour: (cust && !known ? `${cust} ${colour}` : colour).trim(),
  };
}

const squash = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

/**
 * The family for one row of an uploaded sheet. Each sheet is normally one
 * family (sheet "CUPCAKE" → "Cupcake"). When the item's own name points to a
 * different family — e.g. a catch-all sheet "INV NEW" holding "Priority Neo
 * 005 …" — the family from the name wins.
 */
export function familyFor(sheetName: string, parsed: ParsedName): string {
  const sheet = titleCase(sheetName);
  const fromName = parsed.modelFamily;
  if (!fromName) return sheet;
  const a = squash(sheet), b = squash(fromName);
  if (a && b && (b.includes(a) || a.includes(b))) return sheet;
  return fromName;
}

/** Colour codes of an article: "LVD-ARBL" → ["LVD", "ARBL"]. */
export function colourParts(colour: string | null | undefined): string[] {
  return String(colour ?? "").split(/[-/]/).map((x) => x.trim()).filter(Boolean);
}

/** Seasons first in natural order, then "no season" last. */
export function compareSeason(a: string | null, b: string | null): number {
  if (a === b) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });
}

export const compareText = (a: string, b: string) =>
  a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" });

/** Trim and collapse spaces; empty → null. */
export function clean(v: unknown, max = 200): string | null {
  if (v == null) return null;
  const s = String(v).replace(/\s+/g, " ").trim().slice(0, max);
  return s ? s : null;
}

/** Every FG article, paging past Supabase's per-request row cap. */
export async function fetchFgItems(
  sb: import("@supabase/supabase-js").SupabaseClient
): Promise<FgItem[]> {
  const PAGE = 1000;
  const out: FgItem[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await sb
      .from(FG_TABLE)
      .select(FG_SELECT)
      .order("family", { ascending: true })
      .order("sr", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as FgItem[];
    out.push(...rows);
    if (rows.length < PAGE) break;
  }
  return out;
}

/** Public Cloudinary URL for a stored photo; works in the browser and on the server. */
export function fgPhotoUrl(publicId: string | null | undefined, transform = "f_auto,q_auto"): string | null {
  const cloud = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME;
  if (!publicId || !cloud) return null;
  const enc = String(publicId).split("/").map(encodeURIComponent).join("/");
  return `https://res.cloudinary.com/${cloud}/image/upload/${transform}/${enc}`;
}
