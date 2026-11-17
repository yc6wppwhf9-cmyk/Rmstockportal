"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { RmItem, RmItemView } from "@/lib/types";
import { uploadPhoto, removePhoto, updateInv, updateStock, deleteItem, initialStock } from "@/app/actions";
import { fetchAllItems } from "@/lib/fetch-items";
import { godownsOf, godownSplit, splitLabel } from "@/lib/godown";
import { WhoAmI } from "@/components/who";
import { ITEM_TABLE } from "@/lib/tables";
import { CameraModal } from "./camera";

const keyOf = (d: string, t: string, s: number) => `${d}::${t}::${s}`;
// Virtual tab holding every item with 0 stock, whatever its Thaily.
const OUT_OF_STOCK = "__out_of_stock__";
const isOutOfStock = (i: { inventory: number | null }) => i.inventory === 0;
const tabOf = (i: { thaily: string; inventory: number | null }) => (isOutOfStock(i) ? OUT_OF_STOCK : i.thaily);
const groupLabel = (_dept: string, t: string | null | undefined) =>
  t === OUT_OF_STOCK ? "Out of Stock" : t ? (/^\d+$/.test(String(t)) ? `Thaily ${t}` : String(t)) : "";

/** Client-safe Cloudinary URL (reads only the public cloud name). */
const CLOUD = process.env.NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME;
function cloudUrl(publicId: string | null | undefined): string | null {
  if (!publicId || !CLOUD) return null;
  const enc = String(publicId).split("/").map(encodeURIComponent).join("/");
  return `https://res.cloudinary.com/${CLOUD}/image/upload/f_auto,q_auto/${enc}`;
}
const toView = (row: RmItem): RmItemView => ({ ...row, photoUrl: cloudUrl(row.photo_path) });

/* Typo-tolerant search: "mrveal" finds "Marvel", "spidrman" finds "Spiderman". */

// Edit distance counting swapped neighbours as one edit (optimal string alignment).
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++) {
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

// True when every word of the query matches a word in the item, allowing typos
// (1 for 4–5 letters, 2 for longer). Anything with digits (SR, codes, sizes)
// must match exactly.
function fuzzyMatch(query: string, hay: string): boolean {
  const words = hay.split(/[^a-z0-9]+/).filter(Boolean);
  return query.split(/[^a-z0-9]+/).filter(Boolean).every((t) => {
    if (hay.includes(t)) return true;
    if (t.length < 4 || /\d/.test(t)) return false;
    const max = t.length <= 5 ? 1 : 2;
    return words.some((w) =>
      editDistance(t, w, max) <= max ||
      // still typing: compare against the start of a longer word
      (w.length > t.length && editDistance(t, w.slice(0, t.length), max) <= max && t.length >= 5)
    );
  });
}

function getInvCode(i: RmItem): string | null {
  if (!i.extra || typeof i.extra !== "object") return null;
  for (const [k, v] of Object.entries(i.extra)) {
    if (/^(inv|invoice|lot)\b/i.test(k) && v) return String(v);
  }
  return null;
}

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
const Layers = ({ w = 15 }: { w?: number }) => (
  <svg width={w} height={w} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="m12 2 9 5-9 5-9-5 9-5Z" /><path d="m3 12 9 5 9-5" /><path d="m3 17 9 5 9-5" /></svg>
);

/* ── Image downscale ───────────────────────────────── */
function downscale(file: Blob, maxDim = 1100, quality = 0.75): Promise<Blob> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(url);
      let { width: w, height: h } = img;
      if (w > h && w > maxDim) { h = Math.round((h * maxDim) / w); w = maxDim; }
      else if (h >= w && h > maxDim) { w = Math.round((w * maxDim) / h); h = maxDim; }
      const cv = document.createElement("canvas");
      cv.width = w; cv.height = h;
      const ctx = cv.getContext("2d");
      if (!ctx) return reject(new Error("no canvas"));
      ctx.drawImage(img, 0, 0, w, h);
      cv.toBlob((b) => (b ? resolve(b) : reject(new Error("encode failed"))), "image/jpeg", quality);
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error("decode")); };
    img.src = url;
  });
}

type Target = { department: string; thaily: string; sr: number };

export function Portal({ items: initial }: { items: RmItemView[] }) {
  const [items, setItems] = useState<RmItemView[]>(initial ?? []);
  const [theme, setTheme] = useState<"light" | "dark">("light");

  const departments = useMemo(
    () => [...new Set((initial ?? []).map((i) => i.department).filter(Boolean))].sort((a, b) => (a || "").localeCompare(b || "")),
    [initial]
  );
  const [activeDept, setActiveDept] = useState<string>(departments[0] ?? "Digital Print");

  const thailysFor = useCallback(
    (dept: string) =>
    {
      const inDept = (items ?? []).filter((i) => i.department === dept);
      const groups = [...new Set(inDept.map((i) => i.thaily).filter(Boolean))]
        .sort((a, b) => (Number(a) - Number(b)) || (a || "").localeCompare(b || ""));
      // Every department always gets an Out of Stock tab, even when it's empty.
      return inDept.length ? [...groups, OUT_OF_STOCK] : groups;
    },
    [items]
  );
  const [activeTab, setActiveTab] = useState<string>(thailysFor(departments[0] ?? "")[0] ?? "All");

  const [query, setQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<"all" | "todo" | "done">("all");
  const [colours, setColours] = useState<Set<string>>(new Set());
  const [invMin, setInvMin] = useState("");
  const [invMax, setInvMax] = useState("");
  const [extraFilters, setExtraFilters] = useState<Record<string, Set<string>>>({});
  const [filterOpen, setFilterOpen] = useState(false);
  const [sortBy, setSortBy] = useState<"sr" | "stock-asc" | "stock-desc">("sr");
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [lightbox, setLightbox] = useState<Target | null>(null);
  const [editingInv, setEditingInv] = useState(false);
  const [invInput, setInvInput] = useState("");
  const [savingInv, setSavingInv] = useState(false);
  const [editingStock, setEditingStock] = useState(false);
  const [stockInput, setStockInput] = useState("");
  const [savingStock, setSavingStock] = useState(false);
  const [cardEditingKey, setCardEditingKey] = useState<string | null>(null);
  const [cardInvValue, setCardInvValue] = useState("");
  const [cardSaving, setCardSaving] = useState(false);
  const [cardStockKey, setCardStockKey] = useState<string | null>(null);
  const [cardStockValue, setCardStockValue] = useState("");
  const [cardStockSaving, setCardStockSaving] = useState(false);
  const [camTarget, setCamTarget] = useState<Target | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const toastTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chipRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const swipeStart = useRef<{ x: number; y: number } | null>(null);
  const sbRef = useRef<SupabaseClient | null>(null);

  /* Live updates: keep the gallery current across devices without a manual
     refresh. Realtime pushes changes instantly (when enabled on the table);
     a gentle poll and a refetch-on-focus cover the case where it isn't. */
  const refetch = useCallback(async () => {
    const sb = sbRef.current;
    if (!sb) return;
    try {
      const rows = await fetchAllItems(sb);
      setItems(rows.map(toView));
    } catch { /* keep current items on a transient read error */ }
  }, []);

  useEffect(() => {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
    if (!url || !key) return;
    const sb = createClient(url, key, { auth: { persistSession: false } });
    sbRef.current = sb;

    const channel = sb
      .channel("rm_item-live")
      .on("postgres_changes", { event: "*", schema: "public", table: ITEM_TABLE }, () => refetch())
      .subscribe();

    const onVisible = () => { if (document.visibilityState === "visible") refetch(); };
    document.addEventListener("visibilitychange", onVisible);
    const poll = setInterval(() => {
      if (document.visibilityState === "visible") refetch();
    }, 15000);

    return () => {
      clearInterval(poll);
      document.removeEventListener("visibilitychange", onVisible);
      sb.removeChannel(channel);
      sbRef.current = null;
    };
  }, [refetch]);

  /* Theme */
  useEffect(() => {
    let saved: string | null = null;
    try { saved = localStorage.getItem("rmsp.theme"); } catch {}
    const t = saved === "dark" || saved === "light"
      ? saved
      : (document.documentElement.getAttribute("data-theme") as "dark" | "light") ||
        (matchMedia("(prefers-color-scheme: dark)").matches ? "dark" : "light");
    setTheme(t);
  }, []);
  const toggleTheme = () => {
    const t = theme === "dark" ? "light" : "dark";
    setTheme(t);
    document.documentElement.setAttribute("data-theme", t);
    try { localStorage.setItem("rmsp.theme", t); } catch {}
  };

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2800);
  }, []);

  const pickDept = (dept: string) => {
    setActiveDept(dept);
    setActiveTab(thailysFor(dept)[0] ?? "");
    setQuery("");
    setColours(new Set());
    setInvMin("");
    setInvMax("");
    setExtraFilters({});
  };

  // Colour codes present in the active department (for the colour filter).
  const availColours = useMemo(() => {
    const s = new Set<string>();
    for (const i of items ?? []) {
      if (i.department !== activeDept) continue;
      String(i.colour ?? "").split(/[-/]/).map((x) => x.trim()).filter(Boolean).forEach((c) => s.add(c));
    }
    return [...s].sort((a, b) => (a || "").localeCompare(b || ""));
  }, [items, activeDept]);

  // Extra fields present in the active department (Gender, Brand, Godown, …),
  // each with its distinct values — only where the value list is small enough
  // to pick from.
  const availExtra = useMemo(() => {
    const m: Record<string, Set<string>> = {};
    for (const i of items ?? []) {
      if (i.department !== activeDept || !i.extra || typeof i.extra !== "object") continue;
      for (const [k, v] of Object.entries(i.extra)) {
        if (v == null || v === "" || k === "INV") continue;
        // An item in several godowns ("B7, CFC") counts under each one.
        if (k === "Godown") godownsOf(i.extra).forEach((g) => (m[k] ??= new Set()).add(g));
        else (m[k] ??= new Set()).add(String(v));
      }
    }
    const out: Record<string, string[]> = {};
    for (const [k, set] of Object.entries(m)) {
      if (set.size >= 2 && set.size <= 50) out[k] = [...set].sort((a, b) => (a || "").localeCompare(b || ""));
    }
    return out;
  }, [items, activeDept]);

  const toggleColour = (c: string) =>
    setColours((prev) => {
      const n = new Set(prev);
      if (n.has(c)) n.delete(c); else n.add(c);
      return n;
    });
  const toggleExtra = (key: string, val: string) =>
    setExtraFilters((prev) => {
      const set = new Set(prev[key] ?? []);
      if (set.has(val)) set.delete(val); else set.add(val);
      const next = { ...prev, [key]: set };
      if (set.size === 0) delete next[key];
      return next;
    });
  const clearFilters = () => { setColours(new Set()); setInvMin(""); setInvMax(""); setExtraFilters({}); };
  const extraCount = Object.values(extraFilters).reduce((a, s) => a + s.size, 0);
  const activeFilters = colours.size + (invMin ? 1 : 0) + (invMax ? 1 : 0) + extraCount;

  const stepDept = (dir: 1 | -1) => {
    const i = departments.indexOf(activeDept);
    const j = i + dir;
    if (j >= 0 && j < departments.length) pickDept(departments[j]);
  };

  // Keep the active department chip centred as it changes.
  useEffect(() => {
    chipRefs.current[activeDept]?.scrollIntoView({ inline: "center", block: "nearest", behavior: "smooth" });
  }, [activeDept]);

  // Swipe left/right on the catalogue to switch department.
  const onSwipeStart = (e: React.TouchEvent) => {
    const t = e.touches[0];
    swipeStart.current = { x: t.clientX, y: t.clientY };
  };
  const onSwipeEnd = (e: React.TouchEvent) => {
    const s = swipeStart.current;
    swipeStart.current = null;
    if (!s || departments.length < 2) return;
    const t = e.changedTouches[0];
    const dx = t.clientX - s.x;
    const dy = t.clientY - s.y;
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5) {
      stepDept(dx < 0 ? 1 : -1);
    }
  };

  /* Counts */
  const deptStats = useMemo(() => {
    const m: Record<string, { done: number; total: number }> = {};
    for (const i of items) {
      const e = (m[i.department] ??= { done: 0, total: 0 });
      e.total++;
      if (i.photoUrl) e.done++;
    }
    return m;
  }, [items]);

  const thailys = thailysFor(activeDept);
  // A tab can vanish (e.g. Out of Stock once everything is restocked): fall back to the first one.
  useEffect(() => {
    if (thailys.length && !thailys.includes(activeTab)) setActiveTab(thailys[0]);
  }, [thailys, activeTab]);
  const perThaily = useMemo(() => {
    const m: Record<string, { done: number; total: number }> = {};
    for (const i of items) {
      if (i.department !== activeDept) continue;
      const e = (m[tabOf(i)] ??= { done: 0, total: 0 });
      e.total++;
      if (i.photoUrl) e.done++;
    }
    return m;
  }, [items, activeDept]);

  const dStat = deptStats[activeDept] ?? { done: 0, total: 0 };

  /* Filtering */
  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const mn = invMin ? Number(invMin) : null;
    const mx = invMax ? Number(invMax) : null;
    const list = items.filter((i) => {
      if (i.department !== activeDept) return false;
      if (tabOf(i) !== activeTab) return false;
      if (statusFilter === "done" && !i.photoUrl) return false;
      if (statusFilter === "todo" && i.photoUrl) return false;
      if (colours.size) {
        const toks = (i.colour ?? "").split(/[-/]/).map((x) => x.trim()).filter(Boolean);
        if (!toks.some((t) => colours.has(t))) return false;
      }
      if (mn != null && (i.inventory == null || i.inventory < mn)) return false;
      if (mx != null && (i.inventory == null || i.inventory > mx)) return false;
      for (const [k, set] of Object.entries(extraFilters)) {
        if (set.size === 0) continue;
        if (k === "Godown") {
          if (!godownsOf(i.extra).some((g) => set.has(g))) return false;
          continue;
        }
        const v = (i.extra ?? {})[k];
        if (v == null || !set.has(String(v))) return false;
      }
      if (q) {
        const invCode = getInvCode(i);
        const hay = [
          i.sr,
          `#${i.sr}`,
          i.size,
          i.colour,
          i.character,
          i.name,
          invCode,
          ...(i.extra ? Object.values(i.extra) : []),
        ].filter(Boolean).join(" ").toLowerCase();
        const cleanQ = q.replace(/[\s\-_]+/g, "");
        const cleanHay = hay.replace(/[\s\-_]+/g, "");
        if (!hay.includes(q) && !cleanHay.includes(cleanQ) && !fuzzyMatch(q, hay)) return false;
      }
      return true;
    });
    if (sortBy === "sr") return list;
    // Items with no stock figure go last either way.
    const dir = sortBy === "stock-asc" ? 1 : -1;
    return [...list].sort((a, b) => {
      if (a.inventory == null || b.inventory == null) return (a.inventory == null ? 1 : 0) - (b.inventory == null ? 1 : 0);
      return (a.inventory - b.inventory) * dir || a.sr - b.sr;
    });
  }, [items, activeDept, activeTab, statusFilter, query, colours, invMin, invMax, extraFilters, sortBy]);
  const totalInTab = perThaily[activeTab]?.total ?? 0;

  /* Capture */
  const beginCapture = (t: Target) => setCamTarget(t);
  const onShotClick = (i: RmItemView) => {
    const t = { department: i.department, thaily: i.thaily, sr: i.sr };
    setEditingInv(false);
    setEditingStock(false);
    setLightbox(t);
  };

  const onCaptured = async (raw: Blob) => {
    const t = camTarget;
    setCamTarget(null);
    if (!t) return;
    const k = keyOf(t.department, t.thaily, t.sr);
    setBusyKey(k);
    try {
      const blob = await downscale(raw);
      const fd = new FormData();
      fd.append("department", t.department);
      fd.append("thaily", t.thaily);
      fd.append("sr", String(t.sr));
      fd.append("photo", new File([blob], "photo.jpg", { type: "image/jpeg" }));
      const res = await uploadPhoto(fd);
      if (res.ok) {
        setItems((prev) => prev.map((i) =>
          i.department === t.department && i.thaily === t.thaily && i.sr === t.sr
            ? { ...i, photoUrl: `${res.photoUrl}?t=${Date.now()}` } : i));
        showToast(`Photo saved — ${groupLabel(t.department, t.thaily)} · #${t.sr}`);
      } else showToast(res.error);
    } catch {
      showToast("Couldn’t process that image. Try again.");
    } finally { setBusyKey(null); }
  };

  const doRemove = async () => {
    if (!lightbox) return;
    const t = lightbox;
    setLightbox(null);
    const fd = new FormData();
    fd.append("department", t.department);
    fd.append("thaily", t.thaily);
    fd.append("sr", String(t.sr));
    const res = await removePhoto(fd);
    if (res.ok) {
      setItems((prev) => prev.map((i) =>
        i.department === t.department && i.thaily === t.thaily && i.sr === t.sr
          ? { ...i, photoUrl: null } : i));
      showToast(`Photo removed — ${groupLabel(t.department, t.thaily)} · #${t.sr}`);
    } else showToast(res.error ?? "Couldn’t remove photo.");
  };

  const doDeleteItem = async () => {
    if (!lbItem) return;
    const t = lbItem;
    if (!window.confirm(`Are you sure you want to permanently delete item #${t.sr} (${t.name || t.department})?`)) {
      return;
    }
    setLightbox(null);
    const fd = new FormData();
    fd.append("department", t.department);
    fd.append("thaily", t.thaily);
    fd.append("sr", String(t.sr));
    const res = await deleteItem(fd);
    if (res.ok) {
      setItems((prev) =>
        prev.filter((i) => !(i.department === t.department && i.thaily === t.thaily && i.sr === t.sr))
      );
      showToast(`Item #${t.sr} deleted`);
    } else {
      showToast(res.error ?? "Couldn’t delete item.");
    }
  };

  const handleSaveInv = async () => {
    if (!lbItem) return;
    setSavingInv(true);
    const fd = new FormData();
    fd.append("department", lbItem.department);
    fd.append("thaily", lbItem.thaily);
    fd.append("sr", String(lbItem.sr));
    fd.append("inv", invInput.trim());
    try {
      const res = await updateInv(fd);
      if (res.ok) {
        setItems((prev) =>
          prev.map((i) => {
            if (i.department === lbItem.department && i.thaily === lbItem.thaily && i.sr === lbItem.sr) {
              const extra = { ...(i.extra ?? {}) };
              if (res.inv) extra["INV"] = res.inv;
              else {
                delete extra["INV"];
                delete extra["inv"];
                delete extra["Inv"];
              }
              return { ...i, extra };
            }
            return i;
          })
        );
        setEditingInv(false);
        showToast(`INV updated — #${lbItem.sr}`);
      } else {
        showToast(res.error ?? "Couldn’t update INV.");
      }
    } catch {
      showToast("Something went wrong while updating INV.");
    } finally {
      setSavingInv(false);
    }
  };

  const handleSaveCardInv = async (item: RmItemView) => {
    setCardSaving(true);
    const fd = new FormData();
    fd.append("department", item.department);
    fd.append("thaily", item.thaily);
    fd.append("sr", String(item.sr));
    fd.append("inv", cardInvValue.trim());
    try {
      const res = await updateInv(fd);
      if (res.ok) {
        setItems((prev) =>
          prev.map((i) => {
            if (i.department === item.department && i.thaily === item.thaily && i.sr === item.sr) {
              const extra = { ...(i.extra ?? {}) };
              if (res.inv) extra["INV"] = res.inv;
              else {
                delete extra["INV"];
                delete extra["inv"];
                delete extra["Inv"];
              }
              return { ...i, extra };
            }
            return i;
          })
        );
        setCardEditingKey(null);
        showToast(`INV updated — #${item.sr}`);
      } else {
        showToast(res.error ?? "Couldn’t update INV.");
      }
    } catch {
      showToast("Something went wrong while updating INV.");
    } finally {
      setCardSaving(false);
    }
  };

  const handleSaveStock = async () => {
    if (!lbItem) return;
    setSavingStock(true);
    const fd = new FormData();
    fd.append("department", lbItem.department);
    fd.append("thaily", lbItem.thaily);
    fd.append("sr", String(lbItem.sr));
    fd.append("inventory", stockInput.trim());
    try {
      const res = await updateStock(fd);
      if (res.ok) {
        setItems((prev) =>
          prev.map((i) => {
            if (i.department === lbItem.department && i.thaily === lbItem.thaily && i.sr === lbItem.sr) {
              return { ...i, inventory: res.inventory ?? null, qty_pcs: res.qty_pcs ?? null };
            }
            return i;
          })
        );
        setEditingStock(false);
        showToast(`Stock updated — #${lbItem.sr}`);
      } else {
        showToast(res.error ?? "Couldn’t update stock.");
      }
    } catch {
      showToast("Something went wrong while updating stock.");
    } finally {
      setSavingStock(false);
    }
  };

  const handleSaveCardStock = async (item: RmItemView) => {
    setCardStockSaving(true);
    const fd = new FormData();
    fd.append("department", item.department);
    fd.append("thaily", item.thaily);
    fd.append("sr", String(item.sr));
    fd.append("inventory", cardStockValue.trim());
    try {
      const res = await updateStock(fd);
      if (res.ok) {
        setItems((prev) =>
          prev.map((i) => {
            if (i.department === item.department && i.thaily === item.thaily && i.sr === item.sr) {
              return { ...i, inventory: res.inventory ?? null, qty_pcs: res.qty_pcs ?? null };
            }
            return i;
          })
        );
        setCardStockKey(null);
        showToast(`Stock updated — #${item.sr}`);
      } else {
        showToast(res.error ?? "Couldn’t update stock.");
      }
    } catch {
      showToast("Something went wrong while updating stock.");
    } finally {
      setCardStockSaving(false);
    }
  };

  const lbItem = lightbox
    ? items.find((i) => i.department === lightbox.department && i.thaily === lightbox.thaily && i.sr === lightbox.sr)
    : null;
  // Initial stock of the open item (before any recorded change).
  const [init, setInit] = useState<{ id: number; initial: number | null; since: string | null; added: boolean } | null>(null);
  const lbId = lbItem?.id;
  useEffect(() => {
    if (lbId == null) return;
    let live = true;
    initialStock(lbId).then((r) => { if (live && r.ok) setInit({ id: lbId, ...r }); }).catch(() => {});
    return () => { live = false; };
  }, [lbId]);
  const lbInit = init && init.id === lbId ? init : null;

  const lbIndex = lightbox
    ? shown.findIndex((i) => i.department === lightbox.department && i.thaily === lightbox.thaily && i.sr === lightbox.sr)
    : -1;
  const stepLightbox = (dir: 1 | -1) => {
    if (lbIndex < 0) return;
    const n = shown[lbIndex + dir];
    if (n) {
      setEditingInv(false);
      setEditingStock(false);
      setLightbox({ department: n.department, thaily: n.thaily, sr: n.sr });
    }
  };

  const C = 2 * Math.PI * 15.5;

  useEffect(() => {
    if (!lightbox) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setLightbox(null);
      else if (e.key === "ArrowLeft") stepLightbox(-1);
      else if (e.key === "ArrowRight") stepLightbox(1);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lightbox, shown]);

  return (
    <>
      <header>
        <div className="head-inner">
          <div className="brand">
            <img src="/logo.png" alt="High Spirit Logo" className="brand-logo" />
            <div className="title-wrap">
              <h1>RM Stock Portal</h1>
              <p>High Spirit · {activeDept}</p>
            </div>
          </div>
          <div className="head-right">
            <WhoAmI />
            <div className="progress-chip" title={`Photographed in ${activeDept}`}>
              <svg className="ring" viewBox="0 0 36 36" aria-hidden="true">
                <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--line-strong)" strokeWidth="3" />
                <circle cx="18" cy="18" r="15.5" fill="none" stroke="var(--accent)" strokeWidth="3"
                  strokeLinecap="round" transform="rotate(-90 18 18)"
                  strokeDasharray={C.toFixed(1)}
                  strokeDashoffset={(C * (1 - (dStat.total ? dStat.done / dStat.total : 0))).toFixed(1)} />
              </svg>
              <div className="txt"><span>Photographed </span><b>{dStat.done} / {dStat.total}</b></div>
            </div>
            <a className="portal-switch fg" href="/fg" title="Finished-goods photos by season and family">FG Library</a>
            <a className="theme-btn" href={`/export?department=${encodeURIComponent(activeDept)}`}
              aria-label="Export this department to Excel" title="Export to Excel (with photos)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v12m0 0 4-4m-4 4-4-4M4 17v2a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-2" /></svg>
            </a>
            <a className="theme-btn" href="/design" aria-label="Design a bag from a photo" title="Design from photo (AI)">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m12 3 1.9 5.8L20 10l-5 3.6L16.8 20 12 16.4 7.2 20 9 13.6 4 10l6.1-1.2Z" /></svg>
            </a>
            <a className="theme-btn" href="/manage" aria-label="Add or import items" title="Add / import items">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 5v14M5 12h14" /></svg>
            </a>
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

      {/* Department selector */}
      <div className="dept-bar" role="tablist" aria-label="Department">
        {departments.map((d) => {
          const c = deptStats[d] ?? { done: 0, total: 0 };
          return (
            <button key={d} className="dept-chip" role="tab" aria-selected={d === activeDept}
              ref={(el) => { chipRefs.current[d] = el; }}
              onClick={() => pickDept(d)}>
              <Layers /> {d} <span className="c">{c.done}/{c.total}</span>
            </button>
          );
        })}
      </div>

      {/* Group (Thaily) tabs */}
      <div className="tabs-wrap">
        <div className="tabs" role="tablist" aria-label="Group">
          {thailys.map((t) => {
            const c = perThaily[t] ?? { done: 0, total: 0 };
            const dot = c.done === 0 ? "empty" : c.done === c.total ? "" : "partial";
            return (
              <button key={t} className={`tab${t === OUT_OF_STOCK ? " tab-oos" : ""}`} role="tab" aria-selected={t === activeTab}
                onClick={() => setActiveTab(t)}>
                <span className={`dot ${dot}`} />
                {groupLabel(activeDept, t)}
                <span className="count">{c.done}/{c.total}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="toolbar">
        <div className="search">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="7" /><path d="m21 21-4.3-4.3" /></svg>
          <input type="search" placeholder="Search INV, size, colour, design or SR no…"
            value={query} onChange={(e) => setQuery(e.target.value)} autoComplete="off" />
        </div>
        <div className="filter-toggle" role="group" aria-label="Filter by photo status">
          {(["all", "todo", "done"] as const).map((f) => (
            <button key={f} aria-pressed={statusFilter === f} onClick={() => setStatusFilter(f)}>
              {f === "all" ? "All" : f === "todo" ? "No photo" : "Photographed"}
            </button>
          ))}
        </div>
        <select className="sort-select" value={sortBy} aria-label="Sort items"
          onChange={(e) => setSortBy(e.target.value as typeof sortBy)}>
          <option value="sr">Sort: SR no</option>
          <option value="stock-asc">Stock: low → high</option>
          <option value="stock-desc">Stock: high → low</option>
        </select>
        <button className="filters-btn" onClick={() => setFilterOpen(true)} aria-label="Open filters">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 5h18M6 12h12M10 19h4" /></svg>
          Filters{activeFilters > 0 && <span className="fbadge">{activeFilters}</span>}
        </button>
      </div>

      {activeFilters > 0 && (
        <div className="active-filters">
          {[...colours].map((c) => (
            <button key={c} className="afchip" onClick={() => toggleColour(c)}>{c} ✕</button>
          ))}
          {(invMin || invMax) && (
            <button className="afchip" onClick={() => { setInvMin(""); setInvMax(""); }}>
              Stock {invMin || "0"}–{invMax || "∞"} ✕
            </button>
          )}
          {Object.entries(extraFilters).flatMap(([k, set]) =>
            [...set].map((v) => (
              <button key={`${k}:${v}`} className="afchip" onClick={() => toggleExtra(k, v)}>{v} ✕</button>
            ))
          )}
          <button className="afclear" onClick={clearFilters}>Clear all</button>
        </div>
      )}

      <div className="count-line">
        Showing <b>{shown.length}</b> of <b>{totalInTab}</b> in {groupLabel(activeDept, activeTab)}
      </div>

      <main onTouchStart={onSwipeStart} onTouchEnd={onSwipeEnd}>
        <div className="grid">
          {shown.length === 0 ? (
            <div className="empty-grid">
              {activeTab === OUT_OF_STOCK && totalInTab === 0
                ? `Nothing is out of stock in ${activeDept}.`
                : "No designs match your search or filter."}
            </div>
          ) : (
            shown.map((i) => {
              const k = keyOf(i.department, i.thaily, i.sr);
              const busy = busyKey === k;
              const has = Boolean(i.photoUrl);
              const invCode = getInvCode(i);
              const outOfStock = i.inventory === 0;
              return (
                <article className={`card${outOfStock ? " out" : ""}`} key={i.id}>
                  <div className={`shot${busy ? " busy" : ""}`} onClick={() => onShotClick(i)}
                    role="button" tabIndex={0}
                    onKeyDown={(e) => { if (e.key === "Enter") onShotClick(i); }}
                    aria-label={`Serial ${i.sr}${has ? ", view or retake photo" : ", take photo"}`}>
                    <span className="sr-badge">
                      {activeTab === OUT_OF_STOCK && `${groupLabel(i.department, i.thaily)} · `}#{i.sr}
                    </span>
                    {outOfStock && <span className="oos-badge">Out of stock</span>}
                    <span
                      className={`stat ${has ? "done" : "todo"}`}
                      aria-hidden="true"
                      title={has ? "Photographed" : "Quick camera capture"}
                      onClick={(e) => {
                        if (!has) {
                          e.stopPropagation();
                          beginCapture({ department: i.department, thaily: i.thaily, sr: i.sr });
                        }
                      }}
                    >
                      {has ? <Check /> : <Cam w={14} />}
                    </span>
                    {has ? (
                      <>
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={i.photoUrl!} alt={`Design ${i.sr}${i.size ? `, ${i.size}` : ""}`} loading="lazy" />
                        <div className="retake-hint"><Cam w={13} /><span>Tap to view / retake</span></div>
                      </>
                    ) : (
                      <div className="empty-state"><Cam w={30} /><span>DETAILS / TAKE PHOTO</span></div>
                    )}
                    {busy && <div className="spinner"><div /></div>}
                  </div>
                  <div className="body" onClick={() => onShotClick(i)} style={{ cursor: "pointer" }}>
                    <div className="row-top">
                      <div className="size-inv">
                        <span className="size">{i.size || invCode || "—"}</span>
                        {i.size && invCode && (
                          <span
                            className="inv-tag editable"
                            title="Click to edit INV directly"
                            onClick={(e) => {
                              e.stopPropagation();
                              setCardEditingKey(k);
                              setCardInvValue(invCode);
                            }}
                          >
                            {invCode}
                          </span>
                        )}
                      </div>
                      <span
                        className="uom-inv editable"
                        title="Click to edit stock quantity"
                        onClick={(e) => {
                          e.stopPropagation();
                          setCardStockKey(k);
                          setCardStockValue(i.inventory != null ? String(i.inventory) : "");
                        }}
                      >
                        {cardStockKey === k ? (
                          <div className="card-stock-edit" onClick={(e) => e.stopPropagation()}>
                            <input
                              className="card-stock-input"
                              type="number"
                              min="0"
                              value={cardStockValue}
                              onChange={(e) => setCardStockValue(e.target.value)}
                              placeholder="Stock"
                              autoFocus
                              onKeyDown={(e) => {
                                if (e.key === "Enter") handleSaveCardStock(i);
                                else if (e.key === "Escape") setCardStockKey(null);
                              }}
                            />
                            <button
                              type="button"
                              className="btn-card-save"
                              title="Save Stock"
                              disabled={cardStockSaving}
                              onClick={() => handleSaveCardStock(i)}
                            >
                              {cardStockSaving ? "…" : "✓"}
                            </button>
                            <button
                              type="button"
                              className="btn-card-cancel"
                              title="Cancel"
                              disabled={cardStockSaving}
                              onClick={() => setCardStockKey(null)}
                            >
                              ✕
                            </button>
                          </div>
                        ) : (
                          <>
                            <span className="qty">{i.inventory ?? "—"}</span>{" "}
                            <span className="uom">{i.uom || ""}</span>
                            <span className="stock-edit-icon" title="Edit stock">✎</span>
                          </>
                        )}
                      </span>
                    </div>
                    {/^\s*m/i.test(i.uom ?? "") && i.qty_pcs != null && (
                      <div className="pcs-note">≈ {i.qty_pcs.toLocaleString()} Pcs</div>
                    )}
                    {godownSplit(i).length > 0 && (
                      <div className="godown-split">{splitLabel(godownSplit(i))}</div>
                    )}
                    {i.name && <div className="name">{i.name}</div>}
                    <div className="chips">
                      {cardEditingKey === k ? (
                        <div className="card-inv-edit" onClick={(e) => e.stopPropagation()}>
                          <input
                            className="card-inv-input"
                            value={cardInvValue}
                            onChange={(e) => setCardInvValue(e.target.value)}
                            placeholder="INV code…"
                            autoFocus
                            onKeyDown={(e) => {
                              if (e.key === "Enter") handleSaveCardInv(i);
                              else if (e.key === "Escape") setCardEditingKey(null);
                            }}
                          />
                          <button
                            type="button"
                            className="btn-card-save"
                            title="Save INV"
                            disabled={cardSaving}
                            onClick={() => handleSaveCardInv(i)}
                          >
                            {cardSaving ? "…" : "✓"}
                          </button>
                          <button
                            type="button"
                            className="btn-card-cancel"
                            title="Cancel"
                            disabled={cardSaving}
                            onClick={() => setCardEditingKey(null)}
                          >
                            ✕
                          </button>
                        </div>
                      ) : (
                        <>
                          {i.character && <span className="chip design">{i.character}</span>}
                          {(i.colour ?? "").split(/[-/]/).map((x) => x.trim()).filter(Boolean)
                            .map((c, idx) => <span className="chip" key={idx}>{c}</span>)}
                          <button
                            type="button"
                            className={invCode ? "chip inv editable" : "chip add-inv"}
                            onClick={(e) => {
                              e.stopPropagation();
                              setCardEditingKey(k);
                              setCardInvValue(invCode || "");
                            }}
                            title={invCode ? "Click to edit INV directly" : "Click to add INV"}
                          >
                            {invCode ? `INV: ${invCode}` : "+ INV"}
                            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </main>

      <div className="foot">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 2 3 7v6c0 5 3.5 8 9 9 5.5-1 9-4 9-9V7l-9-5Z" /></svg>
        <span>Photos are stored in the cloud and shared with everyone.</span>
      </div>

      {lightbox && lbItem && (
        <div className="lb" role="dialog" aria-modal="true" aria-label="Design photo"
          onClick={(e) => { if (e.target === e.currentTarget) setLightbox(null); }}>
          <div className="lb-card">
            <div className="lb-img">
              {lbItem.photoUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={lbItem.photoUrl} alt={`Design ${lbItem.sr}`} />
              ) : (
                <div className="lb-empty"><Cam w={34} /><span>No photo yet</span></div>
              )}
              <button className="lb-nav prev" onClick={() => stepLightbox(-1)} disabled={lbIndex <= 0} aria-label="Previous item">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
              </button>
              <button className="lb-nav next" onClick={() => stepLightbox(1)} disabled={lbIndex < 0 || lbIndex >= shown.length - 1} aria-label="Next item">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="m9 18 6-6-6-6" /></svg>
              </button>
              {lbIndex >= 0 && <span className="lb-pos">{lbIndex + 1} / {shown.length}</span>}
            </div>
            <div className="lb-meta">
              <span className="k">{lbItem.department} · {groupLabel(lbItem.department, lbItem.thaily)} · #{lbItem.sr}</span>
              {lbItem.name && <h3>{lbItem.name}</h3>}
              <div className="lb-details">
                <div><span className="dk">Size</span><span className="dv">{lbItem.size || "—"}</span></div>
                <div>
                  <span className="dk">Inventory / Stock</span>
                  {editingStock ? (
                    <div className="inv-edit-row">
                      <input
                        className="inv-input"
                        type="number"
                        min="0"
                        step="any"
                        value={stockInput}
                        onChange={(e) => setStockInput(e.target.value)}
                        placeholder="e.g. 28000"
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleSaveStock();
                          else if (e.key === "Escape") setEditingStock(false);
                        }}
                      />
                      <button type="button" className="btn primary sm" onClick={handleSaveStock} disabled={savingStock}>
                        {savingStock ? "Saving…" : "Save"}
                      </button>
                      <button type="button" className="btn sm" onClick={() => setEditingStock(false)} disabled={savingStock}>
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="inv-display-row">
                      <span className="dv">{lbItem.inventory != null ? Number(lbItem.inventory).toLocaleString("en-IN") : "—"} {lbItem.uom || ""}</span>
                      <button
                        type="button"
                        className="btn-edit-inv"
                        onClick={() => {
                          setStockInput(lbItem.inventory != null ? String(lbItem.inventory) : "");
                          setEditingStock(true);
                        }}
                        title="Edit stock quantity"
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>
                        Edit
                      </button>
                    </div>
                  )}
                </div>
                {lbInit && (
                  <div>
                    <span className="dk">Initial stock</span>
                    <span className="dv">
                      {Number(lbInit.since ? lbInit.initial ?? 0 : lbItem.inventory ?? 0).toLocaleString("en-IN")} {lbItem.uom || ""}
                    </span>
                    {lbInit.since && (
                      <span className="lb-hist-note">
                        {lbInit.added ? "when added, " : "from stock update, "}
                        {new Date(lbInit.since).toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric", timeZone: "Asia/Kolkata" })}
                      </span>
                    )}
                  </div>
                )}
                {/^\s*m/i.test(lbItem.uom ?? "") && lbItem.qty_pcs != null && (
                  <div><span className="dk">Pieces (calc)</span><span className="dv">{lbItem.qty_pcs.toLocaleString()} Pcs</span></div>
                )}
                {lbItem.character && (
                  <div className="full"><span className="dk">Design</span><span className="dv">{lbItem.character}</span></div>
                )}
                {lbItem.colour && (
                  <div className="full">
                    <span className="dk">Colour</span>
                    <span className="lb-chips">
                      {String(lbItem.colour).split(/[-/]/).map((c) => c.trim()).filter(Boolean)
                        .map((c, idx) => <span className="chip" key={idx}>{c}</span>)}
                    </span>
                  </div>
                )}
                <div className="full">
                  <span className="dk">INV</span>
                  {editingInv ? (
                    <div className="inv-edit-row">
                      <input
                        className="inv-input"
                        value={invInput}
                        onChange={(e) => setInvInput(e.target.value)}
                        placeholder="e.g. INV22369"
                        autoFocus
                        onKeyDown={(e) => {
                          if (e.key === "Enter") handleSaveInv();
                          else if (e.key === "Escape") setEditingInv(false);
                        }}
                      />
                      <button type="button" className="btn primary sm" onClick={handleSaveInv} disabled={savingInv}>
                        {savingInv ? "Saving…" : "Save"}
                      </button>
                      <button type="button" className="btn sm" onClick={() => setEditingInv(false)} disabled={savingInv}>
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <div className="inv-display-row">
                      <span className="dv">{getInvCode(lbItem) || "—"}</span>
                      <button
                        type="button"
                        className="btn-edit-inv"
                        onClick={() => {
                          setInvInput(getInvCode(lbItem) || "");
                          setEditingInv(true);
                        }}
                        title="Edit INV code"
                      >
                        <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/><path d="m15 5 4 4"/></svg>
                        Edit
                      </button>
                    </div>
                  )}
                </div>
                {lbItem.extra && Object.entries(lbItem.extra).map(([k, v]) =>
                  v && !/^(inv|invoice|lot)\b/i.test(k) && k !== "Qty (Pcs)" ? (
                    <div className="full" key={k}>
                      <span className="dk">{k}</span>
                      <span className="dv">{v}</span>
                    </div>
                  ) : null
                )}
              </div>
            </div>
            <div className="lb-actions">
              <button className="btn primary" onClick={() => { const t = lightbox; beginCapture(t); }}>
                <Cam w={15} /> {lbItem.photoUrl ? "Retake" : "Take photo"}
              </button>
              <button className="btn" onClick={() => setLightbox(null)}>Close</button>
              {lbItem.photoUrl && <button className="btn" onClick={doRemove}>Remove photo</button>}
              <button className="btn danger" onClick={doDeleteItem} title="Delete product completely">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18m-2 0v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6m3 0V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2"/></svg>
                Delete product
              </button>
            </div>
          </div>
        </div>
      )}

      {filterOpen && (
        <div className="sheet" role="dialog" aria-modal="true" aria-label="Filters"
          onClick={(e) => { if (e.target === e.currentTarget) setFilterOpen(false); }}>
          <div className="sheet-card">
            <div className="sheet-head">
              <h3>Filters</h3>
              <button className="cam-x" style={{ background: "var(--surface-2)", color: "var(--ink)" }} onClick={() => setFilterOpen(false)} aria-label="Close">✕</button>
            </div>

            <div className="sheet-section">
              <div className="sheet-label">Stock range ({activeDept === "Digital Print" ? "Pcs/Mtr" : "units"})</div>
              <div className="range-row">
                <input type="number" inputMode="numeric" placeholder="Min" value={invMin} onChange={(e) => setInvMin(e.target.value)} />
                <span className="range-dash">–</span>
                <input type="number" inputMode="numeric" placeholder="Max" value={invMax} onChange={(e) => setInvMax(e.target.value)} />
              </div>
            </div>

            {availColours.length > 0 && (
              <div className="sheet-section">
                <div className="sheet-label">Colour {colours.size > 0 && `· ${colours.size} selected`}</div>
                <div className="fchips">
                  {availColours.map((c) => (
                    <button key={c} className={`fchip${colours.has(c) ? " on" : ""}`} onClick={() => toggleColour(c)}>{c}</button>
                  ))}
                </div>
              </div>
            )}

            {Object.entries(availExtra).map(([key, values]) => (
              <div className="sheet-section" key={key}>
                <div className="sheet-label">
                  {key} {(extraFilters[key]?.size ?? 0) > 0 && `· ${extraFilters[key].size} selected`}
                </div>
                <div className="fchips">
                  {values.map((v) => (
                    <button key={v} className={`fchip${extraFilters[key]?.has(v) ? " on" : ""}`} onClick={() => toggleExtra(key, v)}>{v}</button>
                  ))}
                </div>
              </div>
            ))}

            <div className="sheet-actions">
              <button className="btn" onClick={clearFilters} disabled={activeFilters === 0}>Clear all</button>
              <button className="btn primary" onClick={() => setFilterOpen(false)}>
                Show {shown.length} result{shown.length === 1 ? "" : "s"}
              </button>
            </div>
          </div>
        </div>
      )}

      {camTarget && (
        <CameraModal
          title={`${camTarget.department} · ${groupLabel(camTarget.department, camTarget.thaily)}`}
          subtitle={`Serial #${camTarget.sr}`}
          onCapture={onCaptured}
          onClose={() => setCamTarget(null)}
        />
      )}
      <div className={`toast${toast ? " show" : ""}`}>{toast}</div>
    </>
  );
}

