import type { SupabaseClient } from "@supabase/supabase-js";
import type { RmItem } from "@/lib/types";

export const ITEM_SELECT =
  "id, department, thaily, sr, size, colour, character, name, inventory, uom, qty_pcs, photo_path, photo_updated_at, extra";

/**
 * Fetch every rm_item row, paging past Supabase's per-request row cap (1000 by
 * default). Without this, large catalogues silently truncate — e.g. a second
 * department beyond the first 1000 rows only partly appears.
 */
export async function fetchAllItems(
  sb: SupabaseClient,
  opts: { department?: string } = {}
): Promise<RmItem[]> {
  const PAGE = 1000;
  let from = 0;
  const out: RmItem[] = [];
  for (;;) {
    let q = sb
      .from("rm_item")
      .select(ITEM_SELECT)
      .order("department", { ascending: true })
      .order("thaily", { ascending: true })
      .order("sr", { ascending: true })
      .range(from, from + PAGE - 1);
    if (opts.department) q = q.ilike("department", opts.department);
    const { data, error } = await q;
    if (error) throw error;
    const rows = (data ?? []) as RmItem[];
    out.push(...rows);
    if (rows.length < PAGE) break;
    from += PAGE;
  }
  return out;
}

/**
 * Every department with its groups (Thaily), paging past the per-request row
 * cap so departments that sort after the first 1000 rows aren't dropped.
 */
export async function fetchDepartmentGroups(sb: SupabaseClient): Promise<Record<string, string[]>> {
  const PAGE = 1000;
  let from = 0;
  const seen = new Map<string, Set<string>>();
  for (;;) {
    const { data, error } = await sb
      .from("rm_item")
      .select("department, thaily")
      .order("department", { ascending: true })
      .order("id", { ascending: true })
      .range(from, from + PAGE - 1);
    if (error) throw error;
    const rows = (data ?? []) as { department: string | null; thaily: string | null }[];
    for (const r of rows) {
      if (!r.department) continue;
      const set = seen.get(r.department) ?? new Set<string>();
      if (r.thaily) set.add(r.thaily);
      seen.set(r.department, set);
    }
    if (rows.length < PAGE) break;
    from += PAGE;
  }
  const out: Record<string, string[]> = {};
  for (const [d, set] of seen) out[d] = [...set].sort(compareGroups);
  return out;
}

/** Numeric groups first in number order ("1", "2", "10"), then names A–Z. */
export function compareGroups(a: string, b: string): number {
  const na = /^\d+$/.test(a), nb = /^\d+$/.test(b);
  if (na && nb) return Number(a) - Number(b);
  if (na !== nb) return na ? -1 : 1;
  return a.localeCompare(b);
}
