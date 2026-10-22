"use client";

import { useEffect, useRef, useState } from "react";
import { suggestDesign, type DesignState, type DesignItem } from "./actions";
import { downscale } from "@/lib/downscale";
import { BulkClient } from "./bulk-client";

const CATS = ["Digital Print", "Labels", "Runner"] as const;
type Cat = (typeof CATS)[number];
const COLOR: Record<Cat, string> = { "Digital Print": "#2563eb", Labels: "#db2777", Runner: "#059669" };

const groupLabel = (t: string) => (/^\d+$/.test(t) ? `Thaily ${t}` : t);

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

export function DesignClient() {
  const [mode, setMode] = useState<"single" | "bulk">("single");
  return (
    <div className="panels" style={{ maxWidth: 1100 }}>
      <div className="manage-tabs">
        <button type="button" className={`manage-tab ${mode === "single" ? "active" : ""}`} onClick={() => setMode("single")}>
          📷 Single photo
        </button>
        <button type="button" className={`manage-tab ${mode === "bulk" ? "active" : ""}`} onClick={() => setMode("bulk")}>
          📊 Excel of bags
        </button>
      </div>
      {/* keep both mounted so switching tabs doesn't lose results */}
      <div style={{ display: mode === "single" ? "contents" : "none" }}><SingleDesign /></div>
      <div style={{ display: mode === "bulk" ? "contents" : "none" }}><BulkClient /></div>
    </div>
  );
}

function SingleDesign() {
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState<DesignState | null>(null);
  const [chosen, setChosen] = useState<Record<Cat, number>>({ "Digital Print": 0, Labels: 0, Runner: 0 });
  const [shown, setShown] = useState<Record<Cat, boolean>>({ "Digital Print": true, Labels: true, Runner: true });
  const [opacity, setOpacity] = useState(0.85);
  const [elapsed, setElapsed] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!pending) return;
    setElapsed(0);
    const t = setInterval(() => setElapsed((s) => s + 1), 1000);
    return () => clearInterval(t);
  }, [pending]);

  const onPick = async (f: File | undefined) => {
    if (!f) return;
    try {
      const blob = await downscale(f, 1400, 0.85);
      setPhoto((p) => { if (p) URL.revokeObjectURL(p.url); return { blob, url: URL.createObjectURL(blob) }; });
      setResult(null);
    } catch {
      setResult({ ok: false, error: "Couldn’t read that image." });
    }
  };

  const run = async () => {
    if (!photo) return;
    setPending(true);
    setResult(null);
    try {
      const fd = new FormData();
      fd.append("photo", new File([photo.blob], "bag.jpg", { type: "image/jpeg" }));
      fd.append("note", note);
      const res = await suggestDesign(fd);
      setResult(res);
      setChosen({ "Digital Print": 0, Labels: 0, Runner: 0 });
    } catch {
      setResult({ ok: false, error: "Something went wrong. Try again." });
    } finally {
      setPending(false);
    }
  };

  const ok = result && result.ok ? result : null;
  const current = (cat: Cat): DesignItem | undefined => ok?.picks[cat]?.[chosen[cat]];

  const downloadMockup = async () => {
    if (!photo || !ok) return;
    const bag = await loadImage(photo.url);
    const cv = document.createElement("canvas");
    cv.width = bag.naturalWidth;
    cv.height = bag.naturalHeight;
    const ctx = cv.getContext("2d")!;
    ctx.drawImage(bag, 0, 0);
    for (const cat of CATS) {
      const it = current(cat);
      if (!it || !shown[cat]) continue;
      const { x, y, w, h } = it.box;
      const bx = x * cv.width, by = y * cv.height, bw = Math.max(w * cv.width, 8), bh = Math.max(h * cv.height, 8);
      if (it.photoUrl) {
        try {
          const img = await loadImage(it.photoUrl);
          // cover-fit the item photo into its box
          const s = Math.max(bw / img.naturalWidth, bh / img.naturalHeight);
          const sw = bw / s, sh = bh / s;
          ctx.globalAlpha = opacity;
          ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, bx, by, bw, bh);
          ctx.globalAlpha = 1;
        } catch { /* draw the outline only */ }
      }
      ctx.strokeStyle = COLOR[cat];
      ctx.lineWidth = Math.max(3, cv.width / 300);
      ctx.strokeRect(bx, by, bw, bh);
      const label = `${cat} · ${groupLabel(it.thaily)} #${it.sr}`;
      ctx.font = `bold ${Math.max(14, Math.round(cv.width / 55))}px sans-serif`;
      const tw = ctx.measureText(label).width + 12;
      const th = Math.max(20, Math.round(cv.width / 40));
      ctx.fillStyle = COLOR[cat];
      ctx.fillRect(bx, Math.max(0, by - th), tw, th);
      ctx.fillStyle = "#fff";
      ctx.fillText(label, bx + 6, Math.max(0, by - th) + th * 0.75);
    }
    const a = document.createElement("a");
    a.href = cv.toDataURL("image/png");
    a.download = "bag-design-mockup.png";
    a.click();
  };

  return (
    <>
      <div className="panel">
        <h2>Upload a bag photo</h2>
        <p className="sub">
          The AI looks at the bag, picks matching Digital Print, Labels and Runner items from the portal, and shows
          them placed on the bag as a mock-up. It’s a layout guide, not a realistic render.
        </p>
        <div className="form-grid">
          <div className="fld full">
            <div className="file-drop">
              {photo ? "Change photo" : "Take or choose a photo of the bag"}
              <input ref={fileRef} type="file" accept="image/*" capture="environment" disabled={pending}
                onChange={(e) => onPick(e.target.files?.[0])} />
            </div>
          </div>
          <div className="fld full">
            <label htmlFor="design-note">Notes for the AI (optional)</label>
            <input id="design-note" placeholder="e.g. kids school bag, use Marvel theme, avoid pink" value={note}
              onChange={(e) => setNote(e.target.value)} disabled={pending} maxLength={500} />
          </div>
        </div>
        <button className="btn primary block" type="button" onClick={run} disabled={!photo || pending}>
          {pending ? `Finding matches… ${elapsed}s (usually 30–90 s)` : "Find matching items"}
        </button>
        {result && !result.ok && <div className="msg err">{result.error}</div>}
      </div>

      {photo && (
        <div className="panel">
          <h2>{ok ? "Mock-up" : "Your bag"}</h2>
          {ok && <p className="sub">{ok.summary}</p>}
          <div style={{ position: "relative", width: "100%", maxWidth: 640, margin: "0 auto" }}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.url} alt="Bag" style={{ width: "100%", display: "block", borderRadius: 8 }} />
            {ok && CATS.map((cat) => {
              const it = current(cat);
              if (!it || !shown[cat]) return null;
              const { x, y, w, h } = it.box;
              return (
                <div key={cat} title={`${cat}: ${it.name || it.design || `#${it.sr}`}`}
                  style={{
                    position: "absolute", left: `${x * 100}%`, top: `${y * 100}%`,
                    width: `${Math.max(w * 100, 3)}%`, height: `${Math.max(h * 100, 3)}%`,
                    border: `3px solid ${COLOR[cat]}`, borderRadius: 4, overflow: "visible",
                  }}>
                  {it.photoUrl && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={it.photoUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover", opacity }} />
                  )}
                  <span style={{
                    position: "absolute", top: -22, left: -3, background: COLOR[cat], color: "#fff",
                    fontSize: 11, fontWeight: 700, padding: "2px 6px", borderRadius: 4, whiteSpace: "nowrap",
                  }}>{cat} · #{it.sr}</span>
                </div>
              );
            })}
          </div>
          {ok && (
            <>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 12, alignItems: "center", marginTop: 12 }}>
                {CATS.map((cat) => (
                  <label key={cat} style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                    <input type="checkbox" checked={shown[cat]} onChange={(e) => setShown((s) => ({ ...s, [cat]: e.target.checked }))} />
                    <span style={{ color: COLOR[cat], fontWeight: 600 }}>{cat}</span>
                  </label>
                ))}
                <label style={{ display: "inline-flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                  Overlay
                  <input type="range" min={0.2} max={1} step={0.05} value={opacity} onChange={(e) => setOpacity(Number(e.target.value))} />
                </label>
                <button type="button" className="btn" onClick={downloadMockup}>Download mock-up (PNG)</button>
              </div>
              <p className="hint-note">AI read of the bag: {ok.bag}</p>
            </>
          )}
        </div>
      )}

      {ok && CATS.map((cat) => (
        <div className="panel" key={cat}>
          <h2 style={{ color: COLOR[cat] }}>{cat}</h2>
          {ok.picks[cat].length === 0 ? (
            <p className="sub">No good match found in {cat}.</p>
          ) : (
            <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))", gap: 12 }}>
              {ok.picks[cat].map((it, i) => (
                <button key={it.id} type="button" onClick={() => setChosen((c) => ({ ...c, [cat]: i }))}
                  style={{
                    textAlign: "left", padding: 10, borderRadius: 10, cursor: "pointer", background: "var(--surface)",
                    border: `2px solid ${chosen[cat] === i ? COLOR[cat] : "var(--line-strong)"}`, color: "var(--ink)",
                  }}>
                  <div style={{ aspectRatio: "1", background: "var(--surface-2)", borderRadius: 6, overflow: "hidden", marginBottom: 8 }}>
                    {it.photoUrl
                      // eslint-disable-next-line @next/next/no-img-element
                      ? <img src={it.photoUrl} alt="" style={{ width: "100%", height: "100%", objectFit: "cover" }} />
                      : <div style={{ padding: 20, fontSize: 12 }}>No photo</div>}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>
                    {i === 0 ? "Best match · " : `Option ${i + 1} · `}{groupLabel(it.thaily)} · #{it.sr}
                  </div>
                  <div style={{ fontWeight: 600, fontSize: 14 }}>{it.name || it.design || "—"}</div>
                  <div style={{ fontSize: 12, color: "var(--muted)" }}>
                    {[it.inv, it.size && `Size ${it.size}`, `Stock ${it.inventory ?? "—"}`].filter(Boolean).join(" · ")}
                  </div>
                  <div style={{ fontSize: 12, marginTop: 6 }}>{it.reason}</div>
                </button>
              ))}
            </div>
          )}
        </div>
      ))}
    </>
  );
}
