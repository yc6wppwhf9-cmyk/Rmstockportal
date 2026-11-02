/** Godowns an item is in: extra.Godown holds one ("B7") or a list ("B7, CFC"). */
export function godownsOf(extra: Record<string, string> | null | undefined): string[] {
  return String(extra?.["Godown"] ?? "").split(",").map((g) => g.trim()).filter(Boolean);
}

/** Per-godown stock for items held in two or more godowns, in A–Z order; empty otherwise. */
export function godownSplit(it: { godown_stock: Record<string, number> | null }): [string, number][] {
  const e = Object.entries(it.godown_stock ?? {}).filter(([, q]) => q != null);
  return e.length > 1 ? e.sort(([a], [b]) => a.localeCompare(b)) : [];
}

/** "B7 75,400 · CFC 8,000" */
export const splitLabel = (split: [string, number][]) =>
  split.map(([g, q]) => `${g} ${Number(q).toLocaleString("en-IN")}`).join(" · ");
