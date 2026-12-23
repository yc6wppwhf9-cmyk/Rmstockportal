import type { SupabaseClient } from "@supabase/supabase-js";
import { HISTORY_TABLE } from "@/lib/tables";

export type AuditFilters = { from?: string; to?: string; who?: string; department?: string; action?: string };

export type AuditRow = {
  id: number;
  item_id: number;
  changed_at: string;
  department: string;
  thaily: string;
  sr: number;
  name: string | null;
  action: string;
  old_inventory: number | null;
  new_inventory: number | null;
  uom: string | null;
  changed_by: string | null;
  device: string | null;
  ip: string | null;
  has_snapshot: boolean;
};

export const AUDIT_ACTIONS = ["stock", "out of stock", "added", "deleted", "photo", "photo removed"] as const;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Read filters from page/route search params, keeping only well-formed values. */
export function parseFilters(sp: Record<string, string | string[] | undefined>): AuditFilters {
  const one = (k: string) => {
    const v = sp[k];
    return (Array.isArray(v) ? v[0] : v)?.trim() || undefined;
  };
  const f: AuditFilters = {};
  const from = one("from"), to = one("to"), action = one("action");
  if (from && DATE.test(from)) f.from = from;
  if (to && DATE.test(to)) f.to = to;
  if (action && (AUDIT_ACTIONS as readonly string[]).includes(action)) f.action = action;
  f.who = one("who")?.slice(0, 60);
  f.department = one("department")?.slice(0, 60);
  return f;
}

/**
 * History rows matching the filters, newest first, up to `limit`. Dates are
 * IST days. Paged, since the API returns at most 1,000 rows per request.
 */
export async function fetchAudit(sb: SupabaseClient, f: AuditFilters, limit = 2000): Promise<AuditRow[]> {
  const PAGE = 1000;
  const out: AuditRow[] = [];
  for (let from = 0; from < limit; from += PAGE) {
    let q = sb
      .from(HISTORY_TABLE)
      .select("id, item_id, changed_at, department, thaily, sr, name, action, old_inventory, new_inventory, uom, changed_by, device, ip, snapshot")
      .order("changed_at", { ascending: false })
      .order("id", { ascending: false })
      .range(from, Math.min(from + PAGE, limit) - 1);
    if (f.from) q = q.gte("changed_at", `${f.from}T00:00:00+05:30`);
    if (f.to) q = q.lte("changed_at", `${f.to}T23:59:59.999+05:30`);
    if (f.action) q = q.eq("action", f.action);
    if (f.department) q = q.eq("department", f.department);
    if (f.who === "(no name)") q = q.is("changed_by", null);
    else if (f.who) q = q.ilike("changed_by", `%${f.who.replace(/[%_\\]/g, "")}%`);
    const { data, error } = await q;
    if (error) throw error;
    const rows = data ?? [];
    out.push(...rows.map(({ snapshot, ...r }) => ({ ...r, has_snapshot: snapshot != null }) as AuditRow));
    if (rows.length < PAGE) break;
  }
  return out;
}

export const fmtWhen = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    day: "2-digit", month: "short", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "Asia/Kolkata",
  });
