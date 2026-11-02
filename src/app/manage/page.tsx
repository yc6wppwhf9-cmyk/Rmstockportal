import Link from "next/link";
import { isConfigured, readClient } from "@/lib/supabase";
import { fetchDepartmentGroups } from "@/lib/fetch-items";
import { manageConfigured, isUnlocked } from "@/lib/manage";
import { ManageClient } from "./manage-client";
import { WhoAmI } from "@/components/who";

export const dynamic = "force-dynamic";

export default async function ManagePage() {
  const configured = isConfigured();
  const unlocked = await isUnlocked();
  const gated = manageConfigured();

  const DEFAULT_DEPTS = ["Digital Print", "Runner", "Labels"];
  let departments: string[] = DEFAULT_DEPTS;
  let groups: Record<string, string[]> = {};
  let maxSr: Record<string, number> = {};
  if (configured && unlocked) {
    ({ groups, maxSr } = await fetchDepartmentGroups(readClient()).catch(() => ({ groups: {}, maxSr: {} })));
    const fromDb = Object.keys(groups);
    departments = [...new Set([...DEFAULT_DEPTS, ...fromDb])].sort((a, b) => a.localeCompare(b));
  }

  return (
    <>
      <header>
        <div className="head-inner">
            <Link href="/" className="brand" style={{ textDecoration: "none" }}>
              <div className="mark" aria-label="Back to stock">
                <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
              </div>
              <img src="/logo.png" alt="High Spirit Logo" className="brand-logo" />
              <div className="title-wrap">
                <h1>Manage items</h1>
                <p>High Spirit · Upload & Download</p>
              </div>
            </Link>
          <div className="head-right">
            <WhoAmI />
            <Link href="/design" className="btn">Design from photo</Link>
            <Link href="/" className="btn">View stock</Link>
          </div>
        </div>
      </header>
      <main>
        {!configured ? (
          <p className="empty-grid">Connect Supabase first (see the home page).</p>
        ) : (
          <ManageClient unlocked={unlocked} gated={gated} departments={departments} groups={groups} maxSr={maxSr} />
        )}
      </main>
    </>
  );
}
