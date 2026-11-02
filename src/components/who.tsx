"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

const COOKIE = "hs_user"; // read by auditHeaders() on the server
const STORE = "hs_user"; // localStorage copy, restores the cookie if it is cleared
const YEAR = 60 * 60 * 24 * 365;

function readCookie(): string {
  const m = document.cookie.match(/(?:^|;\s*)hs_user=([^;]*)/);
  if (!m) return "";
  try { return decodeURIComponent(m[1]); } catch { return ""; }
}

function readStore(): string {
  try { return localStorage.getItem(STORE) ?? ""; } catch { return ""; }
}

function remember(name: string) {
  document.cookie = `${COOKIE}=${encodeURIComponent(name)}; path=/; max-age=${YEAR}; samesite=lax`;
  try { localStorage.setItem(STORE, name); } catch { /* private mode */ }
}

/**
 * "Your name" for the header. Asked once per device, then fixed: the name is
 * kept in a cookie (sent with every change and recorded in the history) and in
 * localStorage, and can't be changed from the portal.
 */
export function WhoAmI() {
  const [name, setName] = useState<string | null>(null);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    const n = readCookie() || readStore();
    if (n) remember(n); // restore a lost cookie and push its expiry out a year
    setName(n);
  }, []);

  const clean = (s: string) => s.replace(/[^\x20-\x7E]/g, "").replace(/\s+/g, " ").trim().slice(0, 40);
  const save = () => {
    const n = clean(draft);
    if (!n) return;
    remember(n);
    setName(n);
  };

  if (name === null) return null;
  if (name) {
    return (
      <span className="who-chip" title={`Changes on this device are saved as ${name}`}>
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>
        <span>{name}</span>
      </span>
    );
  }
  // Portalled: the header's backdrop-filter would trap a fixed overlay.
  return createPortal(
    <div className="who-backdrop" role="dialog" aria-modal="true" aria-labelledby="who-title">
      <form className="who-box" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <h2 id="who-title">Your name</h2>
        <p>It’s saved with every stock change, upload and photo you make on this device, and can’t be changed later.</p>
        <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)}
          placeholder="e.g. Aniket" maxLength={40} autoComplete="name" />
        <div className="who-actions">
          <button type="submit" className="btn primary" disabled={!clean(draft)}>Save</button>
        </div>
      </form>
    </div>,
    document.body
  );
}
