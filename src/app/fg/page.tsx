import type { Metadata } from "next";
import { isConfigured, readClient } from "@/lib/supabase";
import { fetchFgItems, type FgItem } from "@/lib/fg";
import { FgPortal } from "@/components/fg-portal";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "High Spirit · FG Library",
  description: "Photos of every finished-goods article, by season and family.",
};

export default async function FgPage() {
  if (!isConfigured()) {
    return (
      <main>
        <div className="notice">
          <h2>Connect Supabase first</h2>
          <p>See the RM Stock Portal home page for the setup steps.</p>
        </div>
      </main>
    );
  }

  let items: FgItem[];
  try {
    items = await fetchFgItems(readClient());
  } catch (e) {
    const msg = e instanceof Error ? e.message : String((e as { message?: string })?.message ?? "read failed");
    return (
      <main>
        <div className="notice">
          <h2>FG Library isn’t set up yet</h2>
          <p>
            Couldn’t read the finished-goods table: <code>{msg}</code>
          </p>
          <p>
            Run <code>supabase/migrations/0011_fg_item.sql</code> once in the Supabase SQL editor, then reload
            this page.
          </p>
        </div>
      </main>
    );
  }

  return <FgPortal items={items} />;
}
