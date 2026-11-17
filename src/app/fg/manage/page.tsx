import type { Metadata } from "next";
import Link from "next/link";
import { isConfigured, readClient } from "@/lib/supabase";
import { manageConfigured, isUnlocked } from "@/lib/manage";
import { fetchFgItems, type FgItem } from "@/lib/fg";
import { WhoAmI } from "@/components/who";
import { FgManageClient } from "./manage-client";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "High Spirit · FG Library · Manage" };

export default async function FgManagePage() {
  const configured = isConfigured();
  const unlocked = await isUnlocked();
  let items: FgItem[] = [];
  let error: string | null = null;
  if (configured && unlocked) {
    try {
      items = await fetchFgItems(readClient());
    } catch (e) {
      error = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? "read failed");
    }
  }

  return (
    <>
      <header>
        <div className="head-inner">
          <Link href="/fg" className="brand" style={{ textDecoration: "none" }}>
            <div className="mark" aria-label="Back to FG Library">
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
            </div>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="High Spirit Logo" className="brand-logo" />
            <div className="title-wrap">
              <h1>FG Library · Manage</h1>
              <p>High Spirit · Upload, seasons & families</p>
            </div>
          </Link>
          <div className="head-right">
            <WhoAmI />
            <Link href="/fg" className="btn">View FG Library</Link>
          </div>
        </div>
      </header>
      <main>
        {!configured ? (
          <p className="empty-grid">Connect Supabase first (see the RM portal home page).</p>
        ) : error ? (
          <div className="notice">
            <h2>FG Library isn’t set up yet</h2>
            <p>Couldn’t read the finished-goods table: <code>{error}</code></p>
            <p>Run <code>supabase/migrations/0011_fg_item.sql</code> once in the Supabase SQL editor, then reload.</p>
          </div>
        ) : (
          <FgManageClient unlocked={unlocked} gated={manageConfigured()} items={items} />
        )}
      </main>
    </>
  );
}
