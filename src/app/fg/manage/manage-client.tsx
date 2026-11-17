"use client";

import Link from "next/link";
import { useActionState, useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { unlock, type UnlockState } from "@/app/manage/actions";
import {
  fgAddItem, fgImportRows, fgRename, fgSetFamilySeason, fgUploadPhoto,
  type FgImportOutcome, type FgImportRow,
} from "@/app/fg/actions";
import { readFgWorkbook, type FgSheet, type FgSheetRow } from "@/lib/fg-import-client";
import { compareSeason, compareText, parseItemName, type FgItem, type FgPatch } from "@/lib/fg";
import { downscale } from "@/lib/downscale";

type Tab = "import" | "seasons" | "add";

export function FgManageClient({ unlocked, gated, items }: { unlocked: boolean; gated: boolean; items: FgItem[] }) {
  const [tab, setTab] = useState<Tab>(items.length ? "seasons" : "import");
  if (!unlocked) return <LockForm />;
  const seasons = [...new Set(items.map((i) => i.season).filter((s): s is string => !!s))].sort(compareText);
  const families = [...new Set(items.map((i) => i.family))].sort(compareText);
  return (
    <div className="panels">
      <div className="manage-tabs">
        <button type="button" className={`manage-tab ${tab === "import" ? "active" : ""}`} onClick={() => setTab("import")}>📤 Upload Excel</button>
        <button type="button" className={`manage-tab ${tab === "seasons" ? "active" : ""}`} onClick={() => setTab("seasons")}>🗂️ Seasons & families</button>
        <button type="button" className={`manage-tab ${tab === "add" ? "active" : ""}`} onClick={() => setTab("add")}>➕ Add article</button>
      </div>
      <datalist id="fgm-seasons">{seasons.map((s) => <option key={s} value={s} />)}</datalist>
      <datalist id="fgm-families">{families.map((s) => <option key={s} value={s} />)}</datalist>
      {tab === "import" && <ImportPanel />}
      {tab === "seasons" && <SeasonsPanel items={items} />}
      {tab === "add" && <AddPanel />}
      {gated && (
        <p className="hint-note" style={{ textAlign: "center" }}>
          You’re unlocked on this device. Viewing, photographing and editing an article don’t need the passcode.
        </p>
      )}
    </div>
  );
}

/* ── Passcode (same passcode as the RM Manage page) ── */
function LockForm() {
  const router = useRouter();
  const [state, action, pending] = useActionState<UnlockState, FormData>(unlock, { ok: false });
  useEffect(() => { if (state.ok) router.refresh(); }, [state.ok, router]);
  return (
    <div className="panels">
      <form action={action} className="panel">
        <h2>Enter passcode</h2>
        <p className="sub">Uploading and organising FG articles uses the same passcode as the RM Manage page.</p>
        <div className="fld">
          <label htmlFor="pc">Passcode</label>
          <input id="pc" name="passcode" type="password" autoComplete="off" autoFocus />
        </div>
        {state.error && <div className="msg err">{state.error}</div>}
        <button className="btn primary block" type="submit" disabled={pending}>{pending ? "Checking…" : "Unlock"}</button>
      </form>
    </div>
  );
}

/* ── Upload Excel ─────────────────────────────────── */
type Progress = { phase: "rows" | "photos" | "done"; done: number; total: number };
type Summary = { added: number; updated: number; photos: number; photoErrors: string[]; error?: string };

function ImportPanel() {
  const router = useRouter();
  const [sheets, setSheets] = useState<FgSheet[] | null>(null);
  const [include, setInclude] = useState<Record<string, boolean>>({});
  const [famOverride, setFamOverride] = useState<Record<string, string>>({});
  const [season, setSeason] = useState("");
  const [replacePhotos, setReplacePhotos] = useState(false);
  const [reading, setReading] = useState(false);
  const [readErr, setReadErr] = useState<string | null>(null);
  const [progress, setProgress] = useState<Progress | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const onFile = async (f: File | undefined) => {
    setSheets(null); setSummary(null); setReadErr(null); setFamOverride({});
    if (!f) return;
    setReading(true);
    try {
      const s = await readFgWorkbook(await f.arrayBuffer());
      setSheets(s);
      setInclude(Object.fromEntries(s.map((x) => [x.name, !x.skipReason])));
    } catch (e) {
      setReadErr(e instanceof Error ? e.message : "Couldn’t read this file. Is it an .xlsx?");
    } finally {
      setReading(false);
    }
  };

  // Rows to import, with the sheet's family override applied to rows that use the sheet's family.
  const rows = useMemo<FgSheetRow[]>(() => {
    if (!sheets) return [];
    return sheets.filter((s) => include[s.name] && !s.skipReason).flatMap((s) => {
      const fam = famOverride[s.name]?.trim();
      return s.rows.map((r) => (fam && r.family === s.family ? { ...r, family: fam } : r));
    });
  }, [sheets, include, famOverride]);

  const run = async () => {
    if (!rows.length) return;
    setSummary(null);
    const sum: Summary = { added: 0, updated: 0, photos: 0, photoErrors: [] };
    const outcomes: FgImportOutcome[] = [];
    try {
      setProgress({ phase: "rows", done: 0, total: rows.length });
      for (let i = 0; i < rows.length; i += 100) {
        const batch: FgImportRow[] = rows.slice(i, i + 100).map((r) => ({
          key: r.key, inv: r.inv, name: r.name, family: r.family, model: r.model,
          category: r.category, colour: r.colour, customer: r.customer, hasPhoto: Boolean(r.photo),
        }));
        const res = await fgImportRows(batch, { season: season.trim() || null, replacePhotos });
        if (!res.ok) { sum.error = res.error; break; }
        outcomes.push(...res.outcomes);
        setProgress({ phase: "rows", done: Math.min(i + 100, rows.length), total: rows.length });
      }
      for (const o of outcomes) o.status === "added" ? sum.added++ : sum.updated++;

      const byKey = new Map(rows.map((r) => [r.key, r]));
      const todo = outcomes.filter((o) => o.wantsPhoto && byKey.get(o.key)?.photo);
      let done = 0;
      setProgress({ phase: "photos", done, total: todo.length });
      const queue = [...todo];
      const worker = async () => {
        for (let o = queue.shift(); o; o = queue.shift()) {
          const r = byKey.get(o.key)!;
          try {
            let blob: Blob = r.photo!;
            try { blob = await downscale(blob, 1600, 0.85); } catch { /* keep original */ }
            const fd = new FormData();
            fd.set("id", String(o.id));
            fd.set("photo", new File([blob], `${r.inv ?? o.id}.jpg`, { type: blob.type || "image/jpeg" }));
            const res = await fgUploadPhoto(fd);
            if (res.ok) sum.photos++;
            else sum.photoErrors.push(`${r.inv ?? r.key}: ${res.error}`);
          } catch (e) {
            sum.photoErrors.push(`${r.inv ?? r.key}: ${e instanceof Error ? e.message : "upload failed"}`);
          }
          setProgress({ phase: "photos", done: ++done, total: todo.length });
        }
      };
      await Promise.all([worker(), worker(), worker()]);
    } catch (e) {
      sum.error = e instanceof Error ? e.message : "Import failed.";
    }
    setProgress({ phase: "done", done: 1, total: 1 });
    setSummary(sum);
    router.refresh();
  };

  const busy = progress != null && progress.phase !== "done";
  const photoCount = rows.filter((r) => r.photo).length;
  const famCount = new Set(rows.map((r) => r.family)).size;

  return (
    <div className="panel">
      <h2>Upload FG Excel</h2>
      <p className="sub">
        One sheet per family, with an <b>INV</b> column, an <b>ITEM NAME</b> column and the bag photo on each row.
        Model, category, colour and customer are read from the item name. Re-uploading the same file updates articles
        by INV instead of adding them twice.
      </p>
      <div className="file-drop">
        Choose the .xlsx file
        <input ref={fileRef} type="file" accept=".xlsx" disabled={busy} onChange={(e) => onFile(e.target.files?.[0])} />
      </div>
      {reading && <div className="msg ok">Reading workbook and photos…</div>}
      {readErr && <div className="msg err">{readErr}</div>}

      {sheets && (
        <>
          <div className="form-grid" style={{ marginTop: 14 }}>
            <div className="fld">
              <label htmlFor="imp-season">Season (optional)</label>
              <input id="imp-season" list="fgm-seasons" value={season} onChange={(e) => setSeason(e.target.value)}
                placeholder="Leave blank to set later" disabled={busy} />
            </div>
            <div className="fld" style={{ justifyContent: "flex-end" }}>
              <label className="check-row">
                <input type="checkbox" checked={replacePhotos} onChange={(e) => setReplacePhotos(e.target.checked)} disabled={busy} />
                Replace photos already in the library
              </label>
            </div>
          </div>

          <table className="fg-preview">
            <thead>
              <tr><th></th><th>Sheet</th><th>Family</th><th>Articles</th><th>Photos</th></tr>
            </thead>
            <tbody>
              {sheets.map((s) => {
                const fams = [...new Set(s.rows.map((r) => r.family))];
                const other = fams.filter((f) => f !== s.family);
                return (
                  <tr key={s.name} className={s.skipReason ? "skip" : include[s.name] ? "" : "off"}>
                    <td>
                      <input type="checkbox" aria-label={`Import sheet ${s.name}`} disabled={!!s.skipReason || busy}
                        checked={!s.skipReason && !!include[s.name]}
                        onChange={(e) => setInclude((x) => ({ ...x, [s.name]: e.target.checked }))} />
                    </td>
                    <td>{s.name}</td>
                    <td>
                      {s.skipReason ? <span className="muted">Skipped · {s.skipReason}</span> : (
                        <>
                          {fams.includes(s.family) && (
                            <input className="fam-input" list="fgm-families" value={famOverride[s.name] ?? s.family} disabled={busy}
                              onChange={(e) => setFamOverride((x) => ({ ...x, [s.name]: e.target.value }))}
                              aria-label={`Family for sheet ${s.name}`} />
                          )}
                          {other.length > 0 && <span className="muted">{fams.includes(s.family) ? " + " : ""}{other.join(", ")} (from item names)</span>}
                        </>
                      )}
                    </td>
                    <td className="num">{s.rows.length || "—"}</td>
                    <td className="num">{s.rows.filter((r) => r.photo).length || "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>

          <button className="btn primary block" disabled={busy || rows.length === 0} onClick={run}>
            {busy ? "Importing…" : `Import ${rows.length} articles in ${famCount} families (${photoCount} photos)`}
          </button>
        </>
      )}

      {progress && progress.phase !== "done" && (
        <div className="msg ok">
          {progress.phase === "rows" ? "Saving articles" : "Uploading photos"} · {progress.done} / {progress.total}
          <div className="bar"><div style={{ width: `${progress.total ? (100 * progress.done) / progress.total : 0}%` }} /></div>
          Keep this page open until it finishes.
        </div>
      )}
      {summary && (
        <div className={`msg ${summary.error || summary.photoErrors.length ? "err" : "ok"}`}>
          {summary.error && <div><b>Stopped:</b> {summary.error}</div>}
          <div>Added <b>{summary.added}</b> · updated <b>{summary.updated}</b> · photos uploaded <b>{summary.photos}</b></div>
          {summary.photoErrors.length > 0 && (
            <details><summary>{summary.photoErrors.length} photo(s) failed</summary>
              <ul>{summary.photoErrors.slice(0, 50).map((e) => <li key={e}>{e}</li>)}</ul>
            </details>
          )}
          {!summary.error && <div style={{ marginTop: 6 }}><Link href="/fg">Open the FG Library →</Link></div>}
        </div>
      )}
    </div>
  );
}

/* ── Seasons & families ───────────────────────────── */
function SeasonsPanel({ items }: { items: FgItem[] }) {
  const router = useRouter();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});

  const families = useMemo(() => {
    const m = new Map<string, { total: number; photos: number; seasons: Map<string | null, number> }>();
    for (const i of items) {
      const f = m.get(i.family) ?? { total: 0, photos: 0, seasons: new Map() };
      f.total++; if (i.photo_path) f.photos++;
      f.seasons.set(i.season, (f.seasons.get(i.season) ?? 0) + 1);
      m.set(i.family, f);
    }
    return [...m.entries()].sort(([a], [b]) => compareText(a, b));
  }, [items]);

  const seasons = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of items) if (i.season) m.set(i.season, (m.get(i.season) ?? 0) + 1);
    return [...m.entries()].sort(([a], [b]) => compareSeason(a, b));
  }, [items]);

  const done = (ok: boolean, text: string) => { setMsg({ ok, text }); setBusy(null); if (ok) router.refresh(); };

  const setFamilySeason = async (fam: string) => {
    const s = (draft[fam] ?? "").trim();
    setBusy(fam);
    const r = await fgSetFamilySeason(fam, s || null);
    if (!r.ok) return done(false, r.error);
    done(true, s ? `${fam}: ${r.changed} article(s) set to season ${s}.` : `${fam}: season cleared on ${r.changed} article(s).`);
    setDraft((d) => ({ ...d, [fam]: "" }));
  };

  const rename = async (kind: "season" | "family", from: string) => {
    const to = prompt(`Rename ${kind} “${from}” to:`, from)?.trim();
    if (!to || to === from) return;
    setBusy(`${kind}:${from}`);
    const r = await fgRename(kind, from, to);
    if (!r.ok) return done(false, r.error);
    done(true, `Renamed ${kind} “${from}” to “${to}” on ${r.changed} article(s).`);
  };

  if (!items.length) {
    return (
      <div className="panel">
        <h2>Seasons & families</h2>
        <p className="sub">Nothing here yet. Upload an FG Excel first.</p>
      </div>
    );
  }

  return (
    <>
      <div className="panel">
        <h2>Families</h2>
        <p className="sub">
          Set a family’s season here (it applies to every article in the family), or rename a family. To give one
          article a different season, open it in the library and choose <b>Edit details</b>.
        </p>
        {msg && <div className={`msg ${msg.ok ? "ok" : "err"}`} style={{ marginTop: 0, marginBottom: 12 }}>{msg.text}</div>}
        <div className="fam-list">
          {families.map(([fam, f]) => (
            <div className="fam-row" key={fam}>
              <div className="fam-head">
                <b>{fam}</b>
                <span className="muted">{f.total} articles · {f.photos} photos</span>
                <button className="btn sm" onClick={() => rename("family", fam)} disabled={busy != null}>Rename</button>
              </div>
              <div className="chips">
                {[...f.seasons.entries()].sort(([a], [b]) => compareSeason(a, b)).map(([s, n]) => (
                  <span key={s ?? "-"} className={`chip season${s ? "" : " unset"}`}>{s ?? "No season"} · {n}</span>
                ))}
              </div>
              <form className="fam-season" onSubmit={(e) => { e.preventDefault(); setFamilySeason(fam); }}>
                <input list="fgm-seasons" placeholder="Season for all, e.g. SS26" value={draft[fam] ?? ""}
                  onChange={(e) => setDraft((d) => ({ ...d, [fam]: e.target.value }))} aria-label={`Season for ${fam}`} />
                <button className="btn sm primary" type="submit" disabled={busy != null || !(draft[fam] ?? "").trim()}>
                  {busy === fam ? "Saving…" : "Set season"}
                </button>
              </form>
            </div>
          ))}
        </div>
      </div>

      <div className="panel">
        <h2>Seasons</h2>
        {seasons.length === 0 ? (
          <p className="sub" style={{ marginBottom: 0 }}>No seasons yet. Set one on a family above, or while uploading.</p>
        ) : (
          <>
            <p className="sub">Rename a season everywhere it’s used.</p>
            <div className="fam-list">
              {seasons.map(([s, n]) => (
                <div className="fam-row" key={s}>
                  <div className="fam-head">
                    <b>{s}</b><span className="muted">{n} articles</span>
                    <button className="btn sm" onClick={() => rename("season", s)} disabled={busy != null}>Rename</button>
                  </div>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    </>
  );
}

/* ── Add one article ──────────────────────────────── */
function AddPanel() {
  const router = useRouter();
  const empty: FgPatch = { family: "", season: "", inv: "", name: "", model: "", colour: "", category: "", customer: "" };
  const [f, setF] = useState<FgPatch>(empty);
  const [photo, setPhoto] = useState<File | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [saving, setSaving] = useState(false);
  const photoRef = useRef<HTMLInputElement>(null);

  const set = (k: keyof FgPatch) => (e: React.ChangeEvent<HTMLInputElement>) => {
    const v = e.target.value;
    setF((x) => {
      const next = { ...x, [k]: v };
      // Typing a full item name fills in the parts that are still blank.
      if (k === "name") {
        const p = parseItemName(v);
        if (!x.model && p.model) next.model = p.model;
        if (!x.category && p.category) next.category = p.category;
        if (!x.colour && p.colour) next.colour = p.colour;
        if (!x.customer && p.customer) next.customer = p.customer;
        if (!x.family && p.modelFamily) next.family = p.modelFamily;
      }
      return next;
    });
  };
  const field = (k: keyof FgPatch, label: string, opts: { list?: string; full?: boolean; ph?: string } = {}) => (
    <div className={`fld${opts.full ? " full" : ""}`}>
      <label htmlFor={`add-${k}`}>{label}</label>
      <input id={`add-${k}`} value={f[k] ?? ""} onChange={set(k)} list={opts.list} placeholder={opts.ph} autoComplete="off" />
    </div>
  );

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true); setMsg(null);
    const r = await fgAddItem(f);
    if (!r.ok) { setSaving(false); return setMsg({ ok: false, text: r.error }); }
    let note = "";
    if (photo) {
      let blob: Blob = photo;
      try { blob = await downscale(photo, 1600, 0.85); } catch { /* original */ }
      const fd = new FormData();
      fd.set("id", String(r.item.id));
      fd.set("photo", new File([blob], "photo.jpg", { type: blob.type || "image/jpeg" }));
      const pr = await fgUploadPhoto(fd);
      note = pr.ok ? " with photo" : ` — but the photo failed: ${pr.error}`;
    }
    setSaving(false);
    setMsg({ ok: true, text: `Added ${r.item.inv ?? r.item.model ?? "article"} to ${r.item.family} as #${r.item.sr}${note}.` });
    setF((x) => ({ ...empty, family: x.family, season: x.season }));
    setPhoto(null);
    if (photoRef.current) photoRef.current.value = "";
    router.refresh();
  };

  return (
    <form className="panel" onSubmit={submit}>
      <h2>Add one article</h2>
      <p className="sub">For a new family, just type its name. Typing the full item name fills in model, category and colour.</p>
      <div className="form-grid">
        {field("name", "Item name", { full: true, ph: "e.g. Priority Cupcake 046 School bag DM NBL" })}
        {field("family", "Family", { list: "fgm-families" })}
        {field("season", "Season (optional)", { list: "fgm-seasons" })}
        {field("inv", "INV")}
        {field("model", "Model")}
        {field("colour", "Colour")}
        {field("category", "Category")}
        {field("customer", "Customer")}
        <div className="fld full">
          <label htmlFor="add-photo">Photo (optional)</label>
          <input id="add-photo" ref={photoRef} type="file" accept="image/*" onChange={(e) => setPhoto(e.target.files?.[0] ?? null)} />
        </div>
      </div>
      {msg && <div className={`msg ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}
      <button className="btn primary block" type="submit" disabled={saving || !(f.family ?? "").trim()}>
        {saving ? "Adding…" : "Add article"}
      </button>
    </form>
  );
}
