"use client";

import { useEffect, useRef, useState } from "react";
import { suggestDesign, type DesignItem } from "./actions";
import type { BagRow } from "@/lib/extract-bags-client";
import { downscale } from "@/lib/downscale";

const CATS = ["Digital Print", "Labels", "Runner"] as const;
type Cat = (typeof CATS)[number];
const COLOR: Record<Cat, string> = { "Digital Print": "#2563eb", Labels: "#db2777", Runner: "#059669" };
const CONCURRENCY = 3;

type Bag = BagRow & { url: string | null };
type Outcome =
  | { status: "waiting" }
  | { status: "running" }
  | { status: "done"; summary: string; picks: Record<Cat, DesignItem[]> }
  | { status: "error"; error: string };

const groupLabel = (t: string) => (/^\d+$/.test(t) ? `Thaily ${t}` : t);
const itemLabel = (it: DesignItem) =>
  `${groupLabel(it.thaily)} #${it.sr} · ${it.name || it.design || "—"}${it.inv ? ` · ${it.inv}` : ""} · stock ${it.inventory ?? "—"}`;

async function toBase64Jpeg(url: string, max = 300): Promise<string | null> {
  try {
    const res = await fetch(url);
    const blob = await downscale(await res.blob(), max, 0.8);
    const buf = new Uint8Array(await blob.arrayBuffer());
    let bin = "";
    for (let i = 0; i < buf.length; i++) bin += String.fromCharCode(buf[i]);
    return btoa(bin);
  } catch {
    return null;
  }
}

export function BulkClient() {
  const [bags, setBags] = useState<Bag[]>([]);
  const [outcomes, setOutcomes] = useState<Outcome[]>([]);
  const [reading, setReading] = useState(false);
  const [running, setRunning] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState("");
  const stopRef = useRef(false);

  useEffect(() => {
    if (!running) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [running]);

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setReading(true);
    setError(null);
    try {
      bags.forEach((b) => b.url && URL.revokeObjectURL(b.url));
      const { extractBags } = await import("@/lib/extract-bags-client");
      const rows = await extractBags(await f.arrayBuffer());
      if (rows.length === 0) throw new Error("No bags found. Each sheet needs an “INV” column header.");
      setBags(rows.map((r) => ({ ...r, url: r.photo ? URL.createObjectURL(r.photo) : null })));
      setOutcomes(rows.map(() => ({ status: "waiting" })));
    } catch (e) {
      setBags([]);
      setError(e instanceof Error ? e.message : "Couldn’t read that file.");
    } finally {
      setReading(false);
    }
  };

  const matchOne = async (bag: Bag): Promise<Outcome> => {
    if (!bag.photo) return { status: "error", error: "No photo in the file for this bag." };
    const blob = await downscale(bag.photo, 1400, 0.85);
    const context = [`Bag: ${bag.name}`, bag.inv && `INV ${bag.inv}`, `Range: ${bag.sheet}`, note].filter(Boolean).join(". ");
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const fd = new FormData();
        fd.append("photo", new File([blob], "bag.jpg", { type: "image/jpeg" }));
        fd.append("note", context);
        const res = await suggestDesign(fd);
        if (res.ok) return { status: "done", summary: res.summary, picks: res.picks };
        if (attempt === 1) return { status: "error", error: res.error };
      } catch (e) {
        if (attempt === 1) return { status: "error", error: e instanceof Error ? e.message : "Request failed." };
      }
    }
    return { status: "error", error: "Request failed." };
  };

  const runAll = async (onlyFailed = false) => {
    stopRef.current = false;
    setRunning(true);
    const queue = bags.map((_, i) => i).filter((i) =>
      onlyFailed ? outcomes[i]?.status === "error" : outcomes[i]?.status !== "done");
    const set = (i: number, o: Outcome) => setOutcomes((prev) => prev.map((p, j) => (j === i ? o : p)));
    const worker = async () => {
      while (queue.length && !stopRef.current) {
        const i = queue.shift()!;
        set(i, { status: "running" });
        set(i, await matchOne(bags[i]));
      }
    };
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    setRunning(false);
  };

  const exportExcel = async () => {
    setExporting(true);
    try {
      const ExcelJS = (await import("exceljs")).default;
      const wb = new ExcelJS.Workbook();
      const ws = wb.addWorksheet("Bag matches");
      ws.columns = [
        { header: "Range", key: "sheet", width: 12 },
        { header: "Bag INV", key: "inv", width: 12 },
        { header: "Bag name", key: "name", width: 34 },
        { header: "Bag photo", key: "photo", width: 16 },
        ...CATS.flatMap((c) => [
          { header: `${c} (best)`, key: `${c}-best`, width: 34 },
          { header: `${c} photo`, key: `${c}-photo`, width: 16 },
          { header: `${c} other options`, key: `${c}-alt`, width: 40 },
        ]),
        { header: "Design note", key: "summary", width: 50 },
      ];
      ws.getRow(1).font = { bold: true };
      const addImg = async (url: string | null, col: number, row: number) => {
        if (!url) return;
        const b64 = await toBase64Jpeg(url);
        if (!b64) return;
        const id = wb.addImage({ base64: b64, extension: "jpeg" });
        ws.addImage(id, { tl: { col: col + 0.05, row: row - 1 + 0.05 }, ext: { width: 100, height: 100 }, editAs: "oneCell" });
      };
      for (let i = 0; i < bags.length; i++) {
        const b = bags[i], o = outcomes[i];
        const row: Record<string, string> = { sheet: b.sheet, inv: b.inv, name: b.name };
        if (o?.status === "done") {
          for (const c of CATS) {
            const [best, ...alt] = o.picks[c];
            row[`${c}-best`] = best ? `${itemLabel(best)}\n${best.reason}` : "No match";
            row[`${c}-alt`] = alt.map(itemLabel).join("\n");
          }
          row.summary = o.summary;
        } else {
          row.summary = o?.status === "error" ? `Error: ${o.error}` : "Not matched yet";
        }
        const r = ws.addRow(row);
        r.height = 80;
        r.alignment = { vertical: "top", wrapText: true };
        await addImg(b.url, 3, r.number);
        if (o?.status === "done") {
          for (let k = 0; k < CATS.length; k++) await addImg(o.picks[CATS[k]][0]?.photoUrl ?? null, 5 + k * 3, r.number);
        }
      }
      ws.views = [{ state: "frozen", ySplit: 1 }];
      const buf = await wb.xlsx.writeBuffer();
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
      a.download = "bag-matches.xlsx";
      a.click();
    } finally {
      setExporting(false);
    }
  };

  const done = outcomes.filter((o) => o.status === "done").length;
  const failed = outcomes.filter((o) => o.status === "error").length;
  const withPhoto = bags.filter((b) => b.photo).length;

  return (
    <>
      <div className="panel">
        <h2>Match a whole Excel of bags</h2>
        <p className="sub">
          Upload a workbook with an “INV” and “ITEM NAME” column and a photo on each row (every sheet is read). The AI
          finds matching Digital Print, Labels and Runner items for each bag. Keep this page open while it runs.
        </p>
        <div className="form-grid">
          <div className="fld full">
            <div className="file-drop">
              {bags.length ? "Choose a different file" : "Choose the bags Excel (.xlsx)"}
              <input type="file" accept=".xlsx" disabled={reading || running} onChange={(e) => onFile(e.target.files?.[0])} />
            </div>
          </div>
          <div className="fld full">
            <label htmlFor="bulk-note">Notes for the AI (optional, applies to every bag)</label>
            <input id="bulk-note" placeholder="e.g. DMart school bags, prefer Priority labels" value={note}
              onChange={(e) => setNote(e.target.value)} disabled={running} maxLength={300} />
          </div>
        </div>
        {reading && <div className="msg">Reading the file…</div>}
        {error && <div className="msg err">{error}</div>}
        {bags.length > 0 && (
          <>
            <p className="hint-note">
              {bags.length} bag(s) found, {withPhoto} with a photo. Roughly {Math.ceil(withPhoto / CONCURRENCY)} min and
              about ${(withPhoto * 0.1).toFixed(0)} of AI usage for the whole file.
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {!running ? (
                <>
                  <button className="btn primary" type="button" onClick={() => runAll(false)} disabled={done === withPhoto}>
                    {done ? `Continue (${withPhoto - done} left)` : `Find matches for ${withPhoto} bags`}
                  </button>
                  {failed > 0 && <button className="btn" type="button" onClick={() => runAll(true)}>Retry {failed} failed</button>}
                </>
              ) : (
                <button className="btn danger" type="button" onClick={() => { stopRef.current = true; }}>Stop after current bags</button>
              )}
              <button className="btn" type="button" onClick={exportExcel} disabled={done === 0 || exporting}>
                {exporting ? "Building Excel…" : "Download results (Excel)"}
              </button>
            </div>
            <div className="msg" style={{ marginTop: 10 }}>
              {running ? "⏳ " : ""}{done} / {withPhoto} matched{failed ? ` · ${failed} failed` : ""}
            </div>
          </>
        )}
      </div>

      {bags.map((b, i) => {
        const o = outcomes[i];
        return (
          <div className="panel" key={`${b.sheet}-${b.row}`} style={{ display: "grid", gridTemplateColumns: "140px 1fr", gap: 14 }}>
            <div>
              {b.url
                // eslint-disable-next-line @next/next/no-img-element
                ? <img src={b.url} alt="" style={{ width: "100%", borderRadius: 8 }} />
                : <div className="sub">No photo</div>}
              <div style={{ fontSize: 12, marginTop: 6 }}><b>{b.inv}</b><br />{b.name}<br /><span style={{ color: "var(--muted)" }}>{b.sheet}</span></div>
            </div>
            <div>
              {o?.status === "waiting" && <p className="sub">Waiting…</p>}
              {o?.status === "running" && <p className="sub">⏳ Finding matches…</p>}
              {o?.status === "error" && <div className="msg err">{o.error}</div>}
              {o?.status === "done" && (
                <>
                  <p className="sub" style={{ marginTop: 0 }}>{o.summary}</p>
                  {CATS.map((c) => (
                    <div key={c} style={{ marginBottom: 10 }}>
                      <div style={{ fontWeight: 700, color: COLOR[c], fontSize: 13 }}>{c}</div>
                      {o.picks[c].length === 0 ? <div className="sub">No match</div> : (
                        <div style={{ display: "flex", gap: 8, overflowX: "auto" }}>
                          {o.picks[c].map((it, k) => (
                            <div key={it.id} title={it.reason} style={{
                              minWidth: 150, maxWidth: 170, border: `2px solid ${k === 0 ? COLOR[c] : "var(--line-strong)"}`,
                              borderRadius: 8, padding: 6, fontSize: 11,
                            }}>
                              {it.photoUrl
                                // eslint-disable-next-line @next/next/no-img-element
                                ? <img src={it.photoUrl} alt="" style={{ width: "100%", aspectRatio: "1", objectFit: "cover", borderRadius: 4 }} />
                                : null}
                              <div><b>{groupLabel(it.thaily)} #{it.sr}</b>{k === 0 ? " · best" : ""}</div>
                              <div>{it.name || it.design || "—"}</div>
                              <div style={{ color: "var(--muted)" }}>{[it.inv, `stock ${it.inventory ?? "—"}`].filter(Boolean).join(" · ")}</div>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </>
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}
