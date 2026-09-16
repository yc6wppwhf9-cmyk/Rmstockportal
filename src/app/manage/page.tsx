import Link from "next/link";
import { isConfigured, readClient } from "@/lib/supabase";
import { manageConfigured, isUnlocked } from "@/lib/manage";
import { ManageClient } from "./manage-client";

export const dynamic = "force-dynamic";

export default async function ManagePage() {
  const configured = isConfigured();
  const unlocked = await isUnlocked();
  const gated = manageConfigured();

  const DEFAULT_DEPTS = ["Digital Print", "Runner", "Labels"];
  let departments: string[] = DEFAULT_DEPTS;
  if (configured && unlocked) {
    const supabase = readClient();
    const { data } = await supabase
      .from("rm_item")
      .select("department")
      .order("department", { ascending: true })
      .limit(5000);
    const fromDb = (data ?? []).map((r: { department: string }) => r.department).filter(Boolean);
    departments = [...new Set([...DEFAULT_DEPTS, ...fromDb])].sort((a, b) => a.localeCompare(b));
  }

  return (
    <>
      <header>
        <div className="head-inner">
          <div className="brand">
            <Link href="/" className="mark" aria-label="Back to stock" style={{ textDecoration: "none" }}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
            </Link>
            <div className="title-wrap">
              <h1>Manage items</h1>
              <p>Upload Excel, update stock, or download data</p>
            </div>
          </div>
          <div className="head-right">
            <Link href="/" className="btn">View stock</Link>
          </div>
        </div>
      </header>
      <main>
        {!configured ? (
          <p className="empty-grid">Connect Supabase first (see the home page).</p>
        ) : (
          <ManageClient unlocked={unlocked} gated={gated} departments={departments} />
        )}
      </main>
    </>
  );
}
