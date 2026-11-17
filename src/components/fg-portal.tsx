"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import {
  FG_TABLE, colourParts, compareSeason, compareText, fetchFgItems, fgPhotoUrl,
  type FgItem, type FgPatch,
} from "@/lib/fg";
import { fgDeleteItem, fgRemovePhoto, fgUpdateItem, fgUploadPhoto } from "@/app/fg/actions";
import { downscale } from "@/lib/downscale";
import { WhoAmI } from "@/components/who";
import { CameraModal } from "@/components/camera";

const ALL = "__all__";
const NONE = "__none__"; // articles with no season yet

const seasonKey = (s: string | null) => (s == null ? NONE : s);
const seasonLabel = (k: string) => (k === ALL ? "All seasons" : k === NONE ? "No season yet" : k);
const modelKey = (i: FgItem) => `${i.family}\u0000${(i.model ?? "").toLowerCase()}`;
const THUMB = "f_auto,q_auto,c_limit,w_640";

type Sort = "sr" | "model" | "inv";

/* ── Icons ─────────────────────────────────────────── */
const Cam = ({ w = 24 }: { w?: number }) => (
  <svg width={w} height={w} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14.5 4h-5L7 7H4a1 1 0 0 0-1 1v11a1 1 0 0 0 1 1h16a1 1 0 0 0 1-1V8a1 1 0 0 0-1-1h-3l-2.5-3Z" />
    <circle cx="12" cy="13" r="3.2" />
  </svg>
);
const Check = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5" /></svg>
);
const Leaf = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M11 20A7 7 0 0 1 9.8 6.1C15.5 5 17 4.5 19 2c1 2 2 4.2 2 8 0 5.5-4.8 10-10 10Z" /><path d="M2 21c0-3 1.9-5.4 5.1-6" /></svg>
);

export function FgPortal({ items: initial }: { items: FgItem[] }) {
  const [items, setItems] = useState<FgItem[]>(initial);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [season, setSeason] = useState<string>(ALL);
  const [family, setFamily] = useState<string>(ALL);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<"all" | "todo" | "done">("all");
  const [sortBy, setSortBy] = useState<Sort>("sr");
  const [openId, setOpenId] = useState<number | null>(null);
  const [camId, setCamId] = useState<number | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const sbRef = useRef<SupabaseClient | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);
  const fileTarget = useRef<number | null>(null);

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 3000);
  }, []);

  /* Live updates across devices: realtime when enabled, plus a gentle poll. */
  const refetch = useCallback(async () => {
    const sb = sbRef.current;
    if (!sb) return;
    try { setItems(await fetchFgItems(sb)); } catch { /* keep what we have */ }
  }, []);
  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) return;
    const sb = createClient(url, key, { auth: { persistSession: false } });
    sbRef.current = sb;
    const ch = sb.channel("fg_item-live")
      .on("postgres_changes", { event: "*", schema: "public", table: FG_TABLE }, () => refetch())
      .subscribe();
    const onVis = () => { if (document.visibilityState === "visible") refetch(); };
    document.addEventListener("visibilitychange", onVis);
    const poll = setInterval(() => { if (document.visibilityState === "visible") refetch(); }, 20000);
    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVis);
      sb.removeChannel(ch);
      sbRef.current = null;
    };
  }, [refetch]);

  /* Theme (shared with the RM portal) */
  useEffect(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem("rmsp.theme"); } catch {}
    setTheme(saved === "dark" || saved === "light" ? saved
      : (document.documentElement.getAttribute("data-theme") as "dark" | "light") ||
        (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light"));
  }, []);
  const toggleTheme = () => {
    const t = theme === "dark" ? "light" : "dark";
    setTheme(t);
    document.documentElement.setAttribute("data-theme", t);
    try { localStorage.setItem("rmsp.theme", t); } catch {}
  };

  /* A model's photo stands in for its other colours until they get their own. */
  const modelPhoto = useMemo(() => {
    const m = new Map<string, string>();
    for (const i of items) if (i.photo_path && i.model && !m.has(modelKey(i))) m.set(modelKey(i), i.photo_path);
    return m;
  }, [items]);
  const photoOf = useCallback((i: FgItem): { path: string | null; shared: boolean } => {
    if (i.photo_path) return { path: i.photo_path, shared: false };
    const p = i.model ? modelPhoto.get(modelKey(i)) : undefined;
    return { path: p ?? null, shared: Boolean(p) };
  }, [modelPhoto]);
  // Counts and the photo filter go by an article's OWN photo, so colours that
  // only borrow their model's photo still show up as needing one.
  const hasPhoto = useCallback((i: FgItem) => Boolean(i.photo_path), []);

  /* Seasons → families → articles */
  const seasons = useMemo(() => {
    const m = new Map<string, { done: number; total: number }>();
    for (const i of items) {
      const k = seasonKey(i.season);
      const c = m.get(k) ?? { done: 0, total: 0 };
      c.total++; if (hasPhoto(i)) c.done++;
      m.set(k, c);
    }
    return [...m.entries()].sort(([a], [b]) => compareSeason(a === NONE ? null : a, b === NONE ? null : b));
  }, [items, hasPhoto]);

  const inSeason = useMemo(
    () => (season === ALL ? items : items.filter((i) => seasonKey(i.season) === season)),
    [items, season]
  );

  const families = useMemo(() => {
    const m = new Map<string, { done: number; total: number }>();
    for (const i of inSeason) {
      const c = m.get(i.family) ?? { done: 0, total: 0 };
      c.total++; if (hasPhoto(i)) c.done++;
      m.set(i.family, c);
    }
    return [...m.entries()].sort(([a], [b]) => compareText(a, b));
  }, [inSeason, hasPhoto]);

  // Fall back to "All families" when the chosen one isn't in this season.
  useEffect(() => {
    if (family !== ALL && !families.some(([f]) => f === family)) setFamily(ALL);
  }, [families, family]);
  useEffect(() => {
    if (season !== ALL && !seasons.some(([s]) => s === season)) setSeason(ALL);
  }, [seasons, season]);

  const inTab = useMemo(
    () => (family === ALL ? inSeason : inSeason.filter((i) => i.family === family)),
    [inSeason, family]
  );

  const searching = query.trim().length > 0;
  // A search looks across every family in the season, not just the open tab.
  const pool = searching ? inSeason : inTab;
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const words = q.split(/\s+/).filter(Boolean);
    const out = pool.filter((i) => {
      if (status === "done" && !hasPhoto(i)) return false;
      if (status === "todo" && hasPhoto(i)) return false;
      if (!words.length) return true;
      const hay = [i.inv, i.name, i.model, i.family, i.colour, i.category, i.customer, i.season, `#${i.sr}`]
        .filter(Boolean).join(" ").toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    out.sort((a, b) => {
      if (sortBy === "model") return compareText(a.model ?? a.name ?? "", b.model ?? b.name ?? "") || a.sr - b.sr;
      if (sortBy === "inv") return compareText(a.inv ?? "~", b.inv ?? "~");
      return compareText(a.family, b.family) || a.sr - b.sr;
    });
    return out;
  }, [pool, query, status, sortBy, hasPhoto]);

  const stat = useMemo(() => {
    let done = 0;
    for (const i of inSeason) if (hasPhoto(i)) done++;
    return { done, total: inSeason.length };
  }, [inSeason, hasPhoto]);

  const allSeasons = useMemo(
    () => [...new Set(items.map((i) => i.season).filter((s): s is string => !!s))].sort(compareText),
    [items]
  );
  const allFamilies = useMemo(() => [...new Set(items.map((i) => i.family))].sort(compareText), [items]);

  /* ── Writes ───────────────────────────────────────── */
  const patchLocal = (id: number, p: Partial<FgItem>) =>
    setItems((xs) => xs.map((x) => (x.id === id ? { ...x, ...p } : x)));

  const savePhoto = async (id: number, blob: Blob) => {
    setBusyId(id);
    try {
      let small: Blob = blob;
      try { small = await downscale(blob, 1600, 0.82); } catch { /* send the original */ }
      const fd = new FormData();
      fd.set("id", String(id));
      fd.set("photo", new File([small], "photo.jpg", { type: small.type || "image/jpeg" }));
      const r = await fgUploadPhoto(fd);
      if (!r.ok) return showToast(r.error);
      patchLocal(id, { photo_path: r.photo_path, photo_updated_at: new Date().toISOString() });
      showToast("Photo saved");
    } catch {
      showToast("Upload failed — check your connection.");
    } finally {
      setBusyId(null);
    }
  };

  const pickFile = (id: number) => {
    fileTarget.current = id;
    fileRef.current?.click();
  };

  const removePhoto = async (id: number) => {
    if (!confirm("Remove this article’s photo?")) return;
    setBusyId(id);
    const r = await fgRemovePhoto(id);
    setBusyId(null);
    if (!r.ok) return showToast(r.error);
    patchLocal(id, { photo_path: null, photo_updated_at: null });
    showToast("Photo removed");
  };

  const deleteItem = async (it: FgItem) => {
    if (!confirm(`Delete ${it.inv ?? it.model ?? `#${it.sr}`} from the FG Library? This can’t be undone.`)) return;
    const r = await fgDeleteItem(it.id);
    if (!r.ok) return showToast(r.error);
    setItems((xs) => xs.filter((x) => x.id !== it.id));
    setOpenId(null);
    showToast("Article deleted");
  };

  const saveDetails = async (id: number, p: FgPatch): Promise<string | null> => {
    const r = await fgUpdateItem(id, p);
    if (!r.ok) return r.error;
    patchLocal(id, r.item);
    showToast("Saved");
    return null;
  };

  /* ── Lightbox ─────────────────────────────────────── */
  const openIdx = openId == null ? -1 : shown.findIndex((i) => i.id === openId);
  const open = openId == null ? null : items.find((i) => i.id === openId) ?? null;
  const step = useCallback((d: number) => {
    const n = openIdx + d;
    if (openIdx >= 0 && n >= 0 && n < shown.length) setOpenId(shown[n].id);
  }, [openIdx, shown]);
  const [editing, setEditing] = useState(false);
  useEffect(() => { setEditing(false); }, [openId]);
  useEffect(() => {
    if (openId == null) return;
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest("input, textarea, select")) return;
      if (e.key === "Escape") setOpenId(null);
      else if (e.key === "ArrowLeft") step(-1);
      else if (e.key === "ArrowRight") step(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [openId, step]);

  const C = 2 * Math.PI * 15.5;
  const camItem = camId == null ? null : items.find((i) => i.id === camId);

  return (
    <>
      <header>
        <div className="head-inner">
          <div className="brand">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src="/logo.png" alt="High Spirit Logo" className="brand-logo" />
            <div className="title-wrap">
              <h1>FG Library</h1>
              <p>High Spirit · Finished goods · {seasonLabel(season)}</p>
            </div>
          </div>
          <div className="head-right">
            <WhoAmI />
            <div className="progress-chip" title={`Articles with their own photo in ${seasonLabel(season)}`}>
              <svg className="ring" viewBox="0 0 36 36" aria-hidden="true">
                <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--line-strong)" strokeWidth="3" />
                <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--accent)" strokeWidth="3"
                  strokeLinecap="round" transform="rotate(-90 18 18)" strokeDasharray={C.toFixed(1)}
                  strokeDashoffset={(C * (1 - (stat.total ? stat.done / stat.total : 0))).toFixed(1)} />
              </svg>
              <div className="txt"><span>Photographed </span><b>{stat.done} / {stat.total}</b></div>
            </div>
            <Link className="portal-switch" href="/" title="Go to RM Stock Portal">RM Stock</Link>
            <Link className="theme-btn" href="/fg/manage" aria-label="Upload, add and organise articles" title="Upload / add / seasons">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14M5 12h14" /></svg>
            </Link>
            <button className="theme-btn" onClick={toggleTheme} aria-label="Toggle light and dark theme">
              {theme === "dark" ? (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4" /></svg>
              ) : (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z" /></svg>
              )}
            </button>
          </div>
        </div>
      </header>

      {items.length === 0 ? (
        <main>
          <div className="notice">
            <h2>No finished goods yet</h2>
            <p>Upload your FG Excel (one sheet per family, with INV, ITEM NAME and a photo on each row) to fill the library.</p>
            <p><Link className="btn primary" href="/fg/manage">Upload Excel</Link></p>
          </div>
        </main>
      ) : (
        <>
          {/* Season selector */}
          <div className="dept-bar" role="tablist" aria-label="Season">
            <button className="dept-chip" role="tab" aria-selected={season === ALL} onClick={() => setSeason(ALL)}>
              <Leaf /> All seasons <span className="c">{items.filter(hasPhoto).length}/{items.length}</span>
            </button>
            {seasons.map(([k, c]) => (
              <button key={k} className={`dept-chip${k === NONE ? " muted" : ""}`} role="tab" aria-selected={season === k}
                onClick={() => setSeason(k)}>
                <Leaf /> {seasonLabel(k)} <span className="c">{c.done}/{c.total}</span>
              </button>
            ))}
          </div>

          {/* Family tabs */}
          <div className="tabs-wrap">
            <div className="tabs" role="tablist" aria-label="Family">
              <button className="tab" role="tab" aria-selected={family === ALL} onClick={() => setFamily(ALL)}>
                All families <span className="count">{inSeason.length}</span>
              </button>
              {families.map(([f, c]) => (
                <button key={f} className="tab" role="tab" aria-selected={family === f} onClick={() => setFamily(f)}>
                  <span className={`dot ${c.done === 0 ? "empty" : c.done === c.total ? "" : "partial"}`} />
                  {f}
                  <span className="count">{c.done}/{c.total}</span>
                </button>
              ))}
            </div>
          </div>

          <div className="toolbar">
            <div className="search">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
              <input type="search" placeholder="Search INV, model, colour, category…"
                value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
            </div>
            <div className="filter-toggle" role="group" aria-label="Filter by photo">
              {(["all", "todo", "done"] as const).map((f) => (
                <button key={f} aria-pressed={status === f} onClick={() => setStatus(f)}>
                  {f === "all" ? "All" : f === "todo" ? "No photo" : "Photographed"}
                </button>
              ))}
            </div>
            <select className="sort-select" value={sortBy} aria-label="Sort articles"
              onChange={(e) => setSortBy(e.target.value as Sort)}>
              <option value="sr">Sort: Family, SR no</option>
              <option value="model">Sort: Model</option>
              <option value="inv">Sort: INV</option>
            </select>
          </div>

          <div className="count-line">
            Showing <b>{shown.length}</b> of <b>{pool.length}</b> in {searching || family === ALL ? "all families" : family} · {seasonLabel(season)}
          </div>

          <main>
            <div className="grid">
              {shown.length === 0 ? (
                <div className="empty-grid">No articles match your search or filter.</div>
              ) : shown.map((i) => {
                const ph = photoOf(i);
                const url = fgPhotoUrl(ph.path, THUMB);
                const busy = busyId === i.id;
                return (
                  <article className="card" key={i.id}>
                    <div className={`shot${busy ? " busy" : ""}`} role="button" tabIndex={0}
                      onClick={() => setOpenId(i.id)} onKeyDown={(e) => { if (e.key === "Enter") setOpenId(i.id); }}
                      aria-label={`${i.model ?? i.name ?? "Article"} ${i.colour ?? ""}, open details`}>
                      <span className="sr-badge">{family === ALL || searching ? `${i.family} · ` : ""}#{i.sr}</span>
                      <span className={`stat ${i.photo_path ? "done" : "todo"}`} aria-hidden="true"
                        title={i.photo_path ? "Has its own photo" : "Take a photo"}
                        onClick={(e) => { if (!i.photo_path) { e.stopPropagation(); setCamId(i.id); } }}>
                        {i.photo_path ? <Check /> : <Cam w={14} />}
                      </span>
                      {url ? (
                        <>
                          {/* eslint-disable-next-line @next/next/no-img-element */}
                          <img src={url} alt={`${i.model ?? i.name ?? "Article"} ${i.colour ?? ""}`} loading="lazy" />
                          {ph.shared && <span className="shared-tag" title="This colour has no photo of its own yet; showing the model’s photo">Model photo</span>}
                        </>
                      ) : (
                        <div className="empty-state"><Cam w={30} /><span>NO PHOTO · TAP TO ADD</span></div>
                      )}
                      {busy && <div className="spinner"><div /></div>}
                    </div>
                    <div className="body" onClick={() => setOpenId(i.id)} style={{ cursor: "pointer" }}>
                      <div className="row-top">
                        <span className="size">{i.model ?? i.name ?? "—"}</span>
                        {i.inv && <span className="inv-tag">{i.inv}</span>}
                      </div>
                      {i.category && <div className="name">{i.category}</div>}
                      <div className="chips">
                        {colourParts(i.colour).map((c, n) => <span className="chip" key={n}>{c}</span>)}
                        {i.customer && <span className="chip design">{i.customer}</span>}
                        <span className={`chip season${i.season ? "" : " unset"}`}>{i.season ?? "No season"}</span>
                      </div>
                    </div>
                  </article>
                );
              })}
            </div>
          </main>
        </>
      )}

      <div className="foot">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2 3 7v6c0 5 3.5 8 9 9 5.5-1 9-4 9-9V7l-9-5Z" /></svg>
        <span>Photos are stored in the cloud and shared with everyone.</span>
      </div>

      <input ref={fileRef} type="file" accept="image/*" hidden
        onChange={(e) => {
          const f = e.target.files?.[0];
          const id = fileTarget.current;
          e.target.value = "";
          if (f && id != null) savePhoto(id, f);
        }} />

      {open && (
        <div className="lb" role="dialog" aria-modal="true" aria-label="Article"
          onClick={(e) => { if (e.target === e.currentTarget) setOpenId(null); }}>
          <div className="lb-card fg-lb">
            <div className="lb-img">
              {(() => {
                const ph = photoOf(open);
                const url = fgPhotoUrl(ph.path);
                return url ? (
                  <>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={url} alt={`${open.model ?? open.name ?? "Article"}`} />
                    {ph.shared && <span className="shared-tag big">Model photo · this colour has none yet</span>}
                  </>
                ) : (
                  <div className="lb-empty"><Cam w={34} /><span>No photo yet</span></div>
                );
              })()}
              <button className="lb-nav prev" onClick={() => step(-1)} disabled={openIdx <= 0} aria-label="Previous article">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
              </button>
              <button className="lb-nav next" onClick={() => step(1)} disabled={openIdx < 0 || openIdx >= shown.length - 1} aria-label="Next article">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
              </button>
              {openIdx >= 0 && <span className="lb-pos">{openIdx + 1} / {shown.length}</span>}
              {busyId === open.id && <div className="spinner"><div /></div>}
            </div>

            {editing ? (
              <EditForm key={open.id} item={open} seasons={allSeasons} families={allFamilies}
                onCancel={() => setEditing(false)}
                onSave={async (p) => {
                  const err = await saveDetails(open.id, p);
                  if (!err) setEditing(false);
                  return err;
                }} />
            ) : (
              <div className="lb-meta">
                <span className="k">{open.family} · {open.season ?? "No season yet"} · #{open.sr}</span>
                {open.name && <h3>{open.name}</h3>}
                <div className="lb-details">
                  <div><span className="dk">INV</span><span className="dv">{open.inv ?? "—"}</span></div>
                  <div><span className="dk">Season</span><span className="dv">{open.season ?? "—"}</span></div>
                  <div><span className="dk">Model</span><span className="dv">{open.model ?? "—"}</span></div>
                  <div><span className="dk">Colour</span><span className="dv">{open.colour ?? "—"}</span></div>
                  <div><span className="dk">Category</span><span className="dv">{open.category ?? "—"}</span></div>
                  <div><span className="dk">Customer</span><span className="dv">{open.customer ?? "—"}</span></div>
                </div>
                {open.updated_by && <p className="lb-hist-note">Last changed by {open.updated_by}</p>}
              </div>
            )}

            {!editing && (
              <div className="lb-actions">
                <button className="btn primary" onClick={() => setCamId(open.id)}>
                  <Cam w={15} /> {open.photo_path ? "Retake" : "Take photo"}
                </button>
                <button className="btn" onClick={() => pickFile(open.id)}>Upload photo</button>
                <button className="btn" onClick={() => setEditing(true)}>Edit details</button>
                {open.photo_path && <button className="btn" onClick={() => removePhoto(open.id)}>Remove photo</button>}
                {open.photo_path && (
                  <a className="btn" href={fgPhotoUrl(open.photo_path, "fl_attachment") ?? "#"} download>Download</a>
                )}
                <button className="btn danger" onClick={() => deleteItem(open)}>Delete</button>
              </div>
            )}
            <div className="lb-actions" style={{ paddingTop: 0 }}>
              <button className="btn block" style={{ marginTop: 0 }} onClick={() => setOpenId(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {camItem && (
        <CameraModal
          title={camItem.model ?? camItem.name ?? `#${camItem.sr}`}
          subtitle={`${camItem.family} · ${camItem.colour ?? ""} · ${camItem.inv ?? ""}`}
          onClose={() => setCamId(null)}
          onCapture={(blob) => { const id = camItem.id; setCamId(null); savePhoto(id, blob); }}
        />
      )}

      <div className={`toast${toast ? " show" : ""}`} role="status" aria-live="polite">{toast}</div>
    </>
  );
}

/* ── Edit details ─────────────────────────────────── */
function EditForm({
  item, seasons, families, onSave, onCancel,
}: {
  item: FgItem;
  seasons: string[];
  families: string[];
  onSave: (p: FgPatch) => Promise<string | null>;
  onCancel: () => void;
}) {
  const [f, setF] = useState<FgPatch>({
    season: item.season ?? "", family: item.family, inv: item.inv ?? "", model: item.model ?? "",
    colour: item.colour ?? "", category: item.category ?? "", customer: item.customer ?? "", name: item.name ?? "",
  });
  const [err, setErr] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (k: keyof FgPatch) => (e: React.ChangeEvent<HTMLInputElement>) => setF((x) => ({ ...x, [k]: e.target.value }));
  const field = (k: keyof FgPatch, label: string, opts: { list?: string; full?: boolean; ph?: string } = {}) => (
    <div className={`fld${opts.full ? " full" : ""}`}>
      <label htmlFor={`fg-${k}`}>{label}</label>
      <input id={`fg-${k}`} value={f[k] ?? ""} onChange={set(k)} list={opts.list} placeholder={opts.ph} autoComplete="off" />
    </div>
  );
  return (
    <form className="lb-meta fg-edit" onSubmit={async (e) => {
      e.preventDefault();
      setSaving(true);
      setErr(await onSave(f));
      setSaving(false);
    }}>
      <span className="k">Edit details · #{item.sr}</span>
      <div className="form-grid">
        {field("season", "Season", { list: "fg-seasons", ph: "e.g. SS26 (leave blank if not known)" })}
        {field("family", "Family", { list: "fg-families" })}
        {field("inv", "INV")}
        {field("model", "Model")}
        {field("colour", "Colour")}
        {field("category", "Category")}
        {field("customer", "Customer")}
        {field("name", "Item name", { full: true })}
      </div>
      <datalist id="fg-seasons">{seasons.map((s) => <option key={s} value={s} />)}</datalist>
      <datalist id="fg-families">{families.map((s) => <option key={s} value={s} />)}</datalist>
      {err && <div className="msg err">{err}</div>}
      <div className="sheet-actions">
        <button type="button" className="btn" onClick={onCancel} disabled={saving}>Cancel</button>
        <button type="submit" className="btn primary" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
      </div>
    </form>
  );
}
