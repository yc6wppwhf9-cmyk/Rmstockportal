import Link from "next/link";
import { isUnlocked } from "@/lib/manage";
import { DesignClient } from "./design-client";

export const dynamic = "force-dynamic";
// Two AI calls (shortlist + photo comparison) can take up to a minute or two.
export const maxDuration = 300;

export default async function DesignPage() {
  const unlocked = await isUnlocked();
  const configured = Boolean(process.env.ANTHROPIC_API_KEY);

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
              <h1>Design from photo</h1>
              <p>High Spirit · AI bag designer</p>
            </div>
          </Link>
          <div className="head-right">
            <Link href="/manage" className="btn">Manage</Link>
          </div>
        </div>
      </header>
      <main>
        {!unlocked ? (
          <div className="panels">
            <div className="panel">
              <h2>Passcode needed</h2>
              <p className="sub">Unlock on the Manage page first, then come back here.</p>
              <Link href="/manage" className="btn primary block">Go to Manage</Link>
            </div>
          </div>
        ) : !configured ? (
          <div className="panels">
            <div className="panel">
              <h2>AI not connected yet</h2>
              <p className="sub">
                Add an <code>ANTHROPIC_API_KEY</code> environment variable to the site (Vercel → Project → Settings →
                Environment Variables), then redeploy.
              </p>
            </div>
          </div>
        ) : (
          <DesignClient />
        )}
      </main>
    </>
  );
}
