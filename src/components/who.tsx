"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";

const COOKIE = "hs_user"; // read by auditHeaders() on the server

function readName(): string {
  const m = document.cookie.match(/(?:^|;\s*)hs_user=([^;]*)/);
  if (!m) return "";
  try { return decodeURIComponent(m[1]); } catch { return ""; }
}

/**
 * "Your name" chip for the header. Asks once per device; the name is saved in
 * a cookie and recorded with every stock change, upload, photo and delete.
 */
export function WhoAmI() {
  const [name, setName] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");

  useEffect(() => {
    const n = readName();
    setName(n);
    setDraft(n);
    if (!n) setOpen(true);
  }, []);

  const save = () => {
    const n = draft.replace(/[^\x20-\x7E]/g, "").replace(/\s+/g, " ").trim().slice(0, 40);
    if (!n) return;
    document.cookie = `${COOKIE}=${encodeURIComponent(n)}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
    setName(n);
    setOpen(false);
  };

  if (name === null) return null;
  return (
    <>
      <button type="button" className="who-chip" onClick={() => { setDraft(name); setOpen(true); }}
        title="Your name is saved with every change you make">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0 1 16 0" /></svg>
        <span>{name || "Your name"}</span>
      </button>
      {/* Portalled: the header's backdrop-filter would trap a fixed overlay. */}
      {open && createPortal(
        <div className="who-backdrop" role="dialog" aria-modal="true" aria-labelledby="who-title">
          <form className="who-box" onSubmit={(e) => { e.preventDefault(); save(); }}>
            <h2 id="who-title">Your name</h2>
            <p>It’s saved with every stock change, upload and photo you make on this device.</p>
            <input autoFocus value={draft} onChange={(e) => setDraft(e.target.value)}
              placeholder="e.g. Aniket" maxLength={40} autoComplete="name" />
            <div className="who-actions">
              {name && <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>}
              <button type="submit" className="btn primary" disabled={!draft.replace(/[^\x20-\x7E]/g, "").trim()}>Save</button>
            </div>
          </form>
        </div>,
        document.body
      )}
    </>
  );
}
