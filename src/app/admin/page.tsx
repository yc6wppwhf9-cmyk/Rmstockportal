import Link from "next/link";
import { isConfigured, writeClient } from "@/lib/supabase";
import { adminConfigured, isAdmin } from "@/lib/admin";
import { fetchAudit, parseFilters, fmtWhen, AUDIT_ACTIONS, type AuditRow } from "@/lib/audit-log";
import { ITEM_TABLE } from "@/lib/tables";
import { adminLogout } from "./actions";
import { AdminLoginForm } from "./login-form";
import { RestoreButton } from "./restore-button";

export const dynamic = "force-dynamic";

const n = (v: number | null | undefined) => (v == null ? "—" : Number(v).toLocaleString("en-IN"));

export default async function AdminPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const admin = await isAdmin();
  const sp = await searchParams;
  const f = parseFilters(sp);

  let rows: AuditRow[] = [];
  let error: string | null = null;
  let people: string[] = [];
  let departments: string[] = [];
  const present = new Set<string>();
  if (admin && isConfigured()) {
    try {
      const sb = writeClient();
      rows = await fetchAudit(sb, f);
      const all = await fetchAudit(sb, {}, 5000);
      people = [...new Set(all.map((r) => r.changed_by ?? "(no name)"))].sort((a, b) => a.localeCompare(b));
      departments = [...new Set(all.map((r) => r.department))].sort((a, b) => a.localeCompare(b));
      // Which deleted items are already back (same group and SR), so Restore is only offered when it can work.
      const deleted = rows.filter((r) => r.action === "deleted" && r.has_snapshot);
      if (deleted.length) {
        const { data } = await sb.from(ITEM_TABLE).select("department, thaily, sr")
          .in("department", [...new Set(deleted.map((r) => r.department))]);
        for (const it of data ?? []) present.add(`${it.department}\u0000${it.thaily}\u0000${it.sr}`);
      }
    } catch (e) {
      error = e instanceof Error ? e.message : "Couldn’t read the history.";
    }
  }

  const stockRows = rows.filter((r) => r.action === "stock" || r.action === "out of stock");
  const deducted = stockRows.reduce((a, r) => a + Math.max((r.old_inventory ?? 0) - (r.new_inventory ?? 0), 0), 0);
  const added = stockRows.reduce((a, r) => a + Math.max((r.new_inventory ?? 0) - (r.old_inventory ?? 0), 0), 0);
  const byPerson = new Map<string, { changes: number; deducted: number; added: number; oos: number; deleted: number }>();
  for (const r of rows) {
    const k = r.changed_by ?? "(no name)";
    const p = byPerson.get(k) ?? { changes: 0, deducted: 0, added: 0, oos: 0, deleted: 0 };
    p.changes++;
    if (r.action === "stock" || r.action === "out of stock") {
      p.deducted += Math.max((r.old_inventory ?? 0) - (r.new_inventory ?? 0), 0);
      p.added += Math.max((r.new_inventory ?? 0) - (r.old_inventory ?? 0), 0);
    }
    if (r.action === "out of stock") p.oos++;
    if (r.action === "deleted") p.deleted++;
    byPerson.set(k, p);
  }
  const qs = new URLSearchParams(Object.entries(f).filter(([, v]) => v) as [string, string][]).toString();

  return (
    <>
      <header>
        <div className="head-inner">
          <Link href="/" className="brand" style={{ textDecoration: "none" }}>
            <img src="/logo.png" alt="High Spirit Logo" className="brand-logo" />
            <div className="title-wrap">
              <h1>Admin · Audit log</h1>
              <p>High Spirit · who changed what</p>
            </div>
          </Link>
          <div className="head-right">
            {admin && (
              <form action={adminLogout}><button className="btn" type="submit">Log out</button></form>
            )}
            <Link href="/" className="btn">View stock</Link>
          </div>
        </div>
      </header>
      <main className="admin">
        {!admin ? (
          <div className="panels"><AdminLoginForm configured={adminConfigured()} /></div>
        ) : (
          <>
            <form className="panel admin-filters" method="get">
              <div className="fld"><label htmlFor="from">From</label><input id="from" type="date" name="from" defaultValue={f.from} /></div>
              <div className="fld"><label htmlFor="to">To</label><input id="to" type="date" name="to" defaultValue={f.to} /></div>
              <div className="fld"><label htmlFor="who">Person</label>
                <select id="who" name="who" defaultValue={f.who ?? ""}>
                  <option value="">Everyone</option>
                  {people.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
              </div>
              <div className="fld"><label htmlFor="department">Department</label>
                <select id="department" name="department" defaultValue={f.department ?? ""}>
                  <option value="">All</option>
                  {departments.map((d) => <option key={d} value={d}>{d}</option>)}
                </select>
              </div>
              <div className="fld"><label htmlFor="action">Change</label>
                <select id="action" name="action" defaultValue={f.action ?? ""}>
                  <option value="">All</option>
                  {AUDIT_ACTIONS.map((a) => <option key={a} value={a}>{a}</option>)}
                </select>
              </div>
              <div className="admin-filter-btns">
                <button className="btn primary" type="submit">Apply</button>
                <Link className="btn" href="/admin">Clear</Link>
                <a className="btn" href={`/admin/export${qs ? `?${qs}` : ""}`}>Download Excel</a>
              </div>
            </form>

            {error && <div className="msg err">{error}</div>}

            <div className="admin-stats">
              <div><b>{n(rows.length)}</b><span>changes{rows.length >= 2000 ? " (latest 2,000)" : ""}</span></div>
              <div><b>{n(deducted)}</b><span>pcs deducted</span></div>
              <div><b>{n(added)}</b><span>pcs added</span></div>
              <div><b>{n(rows.filter((r) => r.action === "out of stock").length)}</b><span>made out of stock</span></div>
              <div><b>{n(rows.filter((r) => r.action === "deleted").length)}</b><span>deleted</span></div>
            </div>

            <div className="panel admin-scroll">
              <h2>By person</h2>
              <table className="admin-table">
                <thead><tr><th>Person</th><th>Changes</th><th>Deducted</th><th>Added</th><th>Out of stock</th><th>Deleted</th></tr></thead>
                <tbody>
                  {[...byPerson.entries()].sort((a, b) => b[1].changes - a[1].changes).map(([who, p]) => (
                    <tr key={who}>
                      <td><Link href={`/admin?${new URLSearchParams({ ...Object.fromEntries(new URLSearchParams(qs)), who })}`}>{who}</Link></td>
                      <td>{n(p.changes)}</td><td>{n(p.deducted)}</td><td>{n(p.added)}</td><td>{n(p.oos)}</td>
                      <td className={p.deleted ? "admin-bad" : ""}>{n(p.deleted)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="panel admin-scroll">
              <h2>All changes</h2>
              <table className="admin-table">
                <thead><tr><th>When</th><th>Person</th><th>Department</th><th>SR</th><th>Item</th><th>Change</th><th>Before</th><th>After</th><th>Device / IP</th><th></th></tr></thead>
                <tbody>
                  {rows.map((r) => {
                    const back = present.has(`${r.department}\u0000${r.thaily}\u0000${r.sr}`);
                    return (
                      <tr key={r.id} className={r.action === "deleted" ? "admin-row-del" : ""}>
                        <td className="nowrap">{fmtWhen(r.changed_at)}</td>
                        <td>{r.changed_by ?? "—"}</td>
                        <td>{r.department}{/^\d+$/.test(r.thaily) ? ` · T${r.thaily}` : ""}</td>
                        <td>{r.sr}</td>
                        <td>{r.name ?? "—"}</td>
                        <td>{r.action}</td>
                        <td>{n(r.old_inventory)}</td>
                        <td>{n(r.new_inventory)}</td>
                        <td className="muted">{[r.device, r.ip].filter(Boolean).join(" · ") || "—"}</td>
                        <td>
                          {r.action === "deleted" && (r.has_snapshot
                            ? (back ? <span className="muted">Back on portal</span> : <RestoreButton historyId={r.id} label={`${r.department} SR ${r.sr}`} />)
                            : <span className="muted">{back ? "Back on portal" : "No saved copy"}</span>)}
                        </td>
                      </tr>
                    );
                  })}
                  {rows.length === 0 && <tr><td colSpan={10} className="muted">No changes match these filters.</td></tr>}
                </tbody>
              </table>
            </div>
          </>
        )}
      </main>
    </>
  );
}
