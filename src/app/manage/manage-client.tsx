"use client";

import { useActionState, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { unlock, importWorkbook, addItem, saveImportedRows, itemsWithoutPhoto, type UnlockState, type ImportState } from "./actions";
import { uploadPhoto } from "@/app/actions";
import { CameraModal } from "@/components/camera";
import { computePcs, isMeter, sizeProduct } from "@/lib/pcs";
import { parseWorkbook, type ParsedRow } from "@/lib/parse-workbook";
import { downscale } from "@/lib/downscale";
import { groupKey } from "@/lib/fetch-items";
import { extractExcelImagesClient, extractImagesByRow, type ClientExtractedImage } from "@/lib/extract-images-client";

const NEW = "__new__";

export function ManageClient({
  unlocked,
  gated,
  departments,
  groups,
  maxSr,
}: {
  unlocked: boolean;
  gated: boolean;
  departments: string[];
  groups: Record<string, string[]>;
  maxSr: Record<string, number>;
}) {
  const [activeTab, setActiveTab] = useState<"import" | "update_stock" | "add" | "export">("import");

  if (!unlocked) return <LockForm />;
  return (
    <div className="panels">
      <div className="manage-tabs">
        <button
          type="button"
          className={`manage-tab ${activeTab === "import" ? "active" : ""}`}
          onClick={() => setActiveTab("import")}
        >
          📤 Upload Excel
        </button>
        <button
          type="button"
          className={`manage-tab ${activeTab === "update_stock" ? "active" : ""}`}
          onClick={() => setActiveTab("update_stock")}
        >
          🔄 Update Stock
        </button>
        <button
          type="button"
          className={`manage-tab ${activeTab === "add" ? "active" : ""}`}
          onClick={() => setActiveTab("add")}
        >
          ➕ Add Single Item
        </button>
        <button
          type="button"
          className={`manage-tab ${activeTab === "export" ? "active" : ""}`}
          onClick={() => setActiveTab("export")}
        >
          📥 Download Excel
        </button>
      </div>

      {activeTab === "import" && <ImportPanel departments={departments} groups={groups} />}
      {activeTab === "update_stock" && <UpdateStockPanel departments={departments} groups={groups} />}
      {activeTab === "add" && <AddItemPanel departments={departments} groups={groups} maxSr={maxSr} />}
      {activeTab === "export" && <ExportPanel departments={departments} />}

      {gated && (
        <p className="hint-note" style={{ textAlign: "center" }}>
          You’re unlocked on this device. Viewing and photographing don’t need the passcode.
        </p>
      )}
    </div>
  );
}

/* ── Passcode ─────────────────────────────────────── */
function LockForm() {
  const router = useRouter();
  const [state, action, pending] = useActionState<UnlockState, FormData>(unlock, { ok: false });
  useEffect(() => { if (state.ok) router.refresh(); }, [state.ok, router]);
  return (
    <div className="panels">
      <form action={action} className="panel">
        <h2>Enter passcode</h2>
        <p className="sub">Adding and importing items is passcode-protected.</p>
        <div className="fld">
          <label htmlFor="pc">Passcode</label>
          <input id="pc" name="passcode" type="password" autoComplete="off" autoFocus />
        </div>
        {state.error && <div className="msg err">{state.error}</div>}
        <button className="btn primary block" type="submit" disabled={pending}>
          {pending ? "Checking…" : "Unlock"}
        </button>
      </form>
    </div>
  );
}

/* ── Department picker (existing + new) ───────────── */
function DepartmentField({
  departments,
  value,
  onChange,
  id,
}: {
  departments: string[];
  value: string;
  onChange: (v: string) => void;
  id: string;
}) {
  const isNew = !departments.includes(value) || value === "";
  const [mode, setMode] = useState<string>(value && departments.includes(value) ? value : NEW);
  return (
    <div className="fld full">
      <label htmlFor={id}>Department</label>
      <select
        id={id}
        value={mode}
        onChange={(e) => {
          setMode(e.target.value);
          onChange(e.target.value === NEW ? "" : e.target.value);
        }}
      >
        {departments.map((d) => <option key={d} value={d}>{d}</option>)}
        <option value={NEW}>➕ New department…</option>
      </select>
      {mode === NEW && (
        <input
          style={{ marginTop: 8 }}
          placeholder="New department name (e.g. Labels, Runner)"
          value={isNew ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          autoFocus
        />
      )}
    </div>
  );
}

/* ── Group (Thaily) picker ────────────────────────── */
const FROM_FILE = "";
const groupLabel = (g: string) => (/^\d+$/.test(g) ? `Thaily ${g}` : g);

/**
 * Sub-category within a department (Thaily 1/2/3, Jeevika…). For uploads the
 * default "" keeps whatever the file says (sheet name or Thaily column);
 * picking a group puts every row of the file into that group.
 */
function GroupField({
  groups,
  value,
  onChange,
  id,
  fromFile,
  disabled,
}: {
  groups: string[];
  value: string;
  onChange: (v: string) => void;
  id: string;
  fromFile?: boolean;
  disabled?: boolean;
}) {
  const known = groups.includes(value) || (fromFile && value === FROM_FILE);
  const [typing, setTyping] = useState(!known);
  const mode = typing ? NEW : value;
  return (
    <div className="fld full">
      <label htmlFor={id}>Thaily / Group</label>
      <select
        id={id}
        value={mode}
        disabled={disabled}
        onChange={(e) => {
          const v = e.target.value;
          setTyping(v === NEW);
          onChange(v === NEW ? "" : v);
        }}
      >
        {fromFile && <option value={FROM_FILE}>As in the file (sheet name / Thaily column)</option>}
        {groups.map((g) => <option key={g} value={g}>{groupLabel(g)}</option>)}
        <option value={NEW}>➕ New thaily / group…</option>
      </select>
      {typing && (
        <input
          style={{ marginTop: 8 }}
          placeholder="e.g. 4 or Jeevika"
          value={value}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value.trim())}
        />
      )}
      {fromFile && value !== FROM_FILE && (
        <p className="hint-note">Every row in the file will be saved under {groupLabel(value)}.</p>
      )}
    </div>
  );
}

/** Put every parsed row into the chosen group (no-op for "as in the file"). */
function applyGroup<T extends { thaily: string }>(rows: T[], group: string): T[] {
  if (group) for (const r of rows) r.thaily = group;
  return rows;
}

/**
 * Photos embedded in the workbook, matched to the saved rows: the chosen group
 * (if any) overrides the sheet's, and append-mode SR offsets are applied.
 */
async function photosFromWorkbook(
  buf: ArrayBuffer,
  dept: string,
  group: string,
  srOffsets?: Record<string, number>
): Promise<ClientExtractedImage[]> {
  const imgs = await extractExcelImagesClient(buf, dept);
  return imgs.map((img) => {
    const thaily = group || img.thaily;
    return { ...img, thaily, sr: img.sr + (srOffsets?.[thaily] ?? 0) };
  });
}

/**
 * Photos for an Upload Excel append, matched to the saved rows by the Excel
 * row they sit in (so files without an SR column work too), with the SR
 * offsets the save applied.
 */
async function appendedPhotos(
  buf: ArrayBuffer,
  dept: string,
  source: Map<ParsedRow, { sheet: string; row: number }>,
  srOffsets?: Record<string, number>
): Promise<ClientExtractedImage[]> {
  const byRow = new Map<string, ParsedRow>();
  for (const [r, at] of source) byRow.set(`${at.sheet}\u0000${at.row}`, r);
  const seen = new Set<string>();
  const out: ClientExtractedImage[] = [];
  for (const img of await extractImagesByRow(buf)) {
    const r = byRow.get(`${img.sheet}\u0000${img.row}`);
    if (!r) continue;
    const sr = r.sr + (srOffsets?.[r.thaily] ?? 0);
    const k = `${r.thaily}\u0000${sr}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push({ department: dept, thaily: r.thaily, sr, blob: img.blob, extension: img.extension });
  }
  return out;
}

/**
 * Upload photos a few at a time, retrying each failure twice. Returns how many
 * were saved and "Thaily · SR" labels for any that still failed.
 */
async function uploadPhotos(
  imgs: ClientExtractedImage[],
  onProgress: (done: number, total: number) => void
): Promise<{ saved: number; failed: string[] }> {
  const CONCURRENCY = 4;
  let saved = 0, done = 0;
  const failed: string[] = [];
  const one = async (img: ClientExtractedImage) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const pf = new FormData();
        pf.append("department", img.department);
        pf.append("thaily", img.thaily);
        pf.append("sr", String(img.sr));
        pf.append("photo", new File([img.blob], `photo.${img.extension}`, { type: img.blob.type }));
        const res = await uploadPhoto(pf);
        if (res.ok) { saved++; return; }
      } catch {
        /* retry below */
      }
      await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
    }
    failed.push(`${groupLabel(img.thaily)} · SR ${img.sr}`);
  };
  for (let i = 0; i < imgs.length; i += CONCURRENCY) {
    await Promise.all(imgs.slice(i, i + CONCURRENCY).map(async (img) => {
      await one(img);
      onProgress(++done, imgs.length);
    }));
  }
  return { saved, failed };
}

/** Ask before leaving the page while photos are still uploading. */
function useLeaveWarning(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [active]);
}

const UPLOAD_HINT = "Keep this page open until it finishes — photos upload from this device.";

/* ── Import New Items (Append) ────────────────────── */
function ImportPanel({ departments, groups }: { departments: string[]; groups: Record<string, string[]> }) {
  const router = useRouter();
  const [dept, setDeptRaw] = useState<string>(departments[0] ?? "");
  const [group, setGroup] = useState<string>(FROM_FILE);
  const setDept = (d: string) => { setDeptRaw(d); setGroup(FROM_FILE); };
  const [withPhotos, setWithPhotos] = useState(true);
  const [pending, setPending] = useState(false);
  useLeaveWarning(pending);
  const [progressMsg, setProgressMsg] = useState<string | null>(null);
  const [state, setState] = useState<ImportState>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const onSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!dept) {
      setState({ ok: false, error: "Enter or select a department name." });
      return;
    }
    const file = fileInputRef.current?.files?.[0];
    if (!file) {
      setState({ ok: false, error: "Choose an .xlsx file." });
      return;
    }

    setPending(true);
    setState(null);
    setProgressMsg("Reading Excel file...");

    try {
      const arrayBuffer = await file.arrayBuffer();

      setProgressMsg("Parsing spreadsheet data...");
      // SR is optional here: new items are numbered after the existing ones anyway.
      const source = new Map<ParsedRow, { sheet: string; row: number }>();
      const rows = parseWorkbook(arrayBuffer, dept, { autoSr: true, group, source });
      if (!rows || rows.length === 0) {
        setPending(false);
        setProgressMsg(null);
        setState({ ok: false, error: "No rows found. The sheet needs a header row with an Item Name, INV or Stock column." });
        return;
      }

      setProgressMsg(`Appending ${rows.length} new item(s) to database...`);
      const saveRes = await saveImportedRows(dept, rows, "append");
      if (!saveRes.ok) {
        setPending(false);
        setProgressMsg(null);
        setState({ ok: false, error: saveRes.error });
        return;
      }

      let photosCount = 0;
      let photosFailed: string[] = [];
      if (withPhotos) {
        setProgressMsg("Checking for embedded photos in Excel...");
        try {
          const imgs = await appendedPhotos(arrayBuffer, dept, source, saveRes.srOffsets);
          if (imgs.length > 0) {
            setProgressMsg(`Found ${imgs.length} photo(s). Uploading 0 / ${imgs.length}… ${UPLOAD_HINT}`);
            const res = await uploadPhotos(imgs, (d, t) =>
              setProgressMsg(`Uploading photos: ${d} / ${t} (${Math.round((d / t) * 100)}%)… ${UPLOAD_HINT}`));
            photosCount = res.saved;
            photosFailed = res.failed;
          }
        } catch (err) {
          console.error("Photo extraction error:", err);
        }
      }

      setPending(false);
      setProgressMsg(null);
      setState({
        ok: true,
        imported: saveRes.imported,
        department: saveRes.department,
        groups: saveRes.groups,
        photos: photosCount,
        photosFailed,
      });

      if (formRef.current) {
        formRef.current.reset();
      }
      router.refresh();
    } catch (err) {
      setPending(false);
      setProgressMsg(null);
      setState({
        ok: false,
        error: err instanceof Error ? err.message : "Import failed. Please verify the file format.",
      });
    }
  };

  return (
    <form ref={formRef} onSubmit={onSubmit} className="panel">
      <h2>Upload Excel (with photos)</h2>
      <p className="sub">
        Upload an Excel workbook to add new items. An SR column is optional: serial numbers automatically continue after existing items so nothing is overwritten.
      </p>

      <div className="form-grid">
        <DepartmentField departments={departments} value={dept} onChange={setDept} id="imp-dept" />
        <input type="hidden" name="department" value={dept} />
        {dept && (
          <GroupField key={dept} groups={groups[dept] ?? []} value={group} onChange={setGroup}
            id="imp-group" fromFile disabled={pending} />
        )}

        <div className="fld full">
          <label htmlFor="imp-file">Excel file (.xlsx with or without photos)</label>
          <div className="file-drop">
            Choose the Excel file to upload (.xlsx)
            <input
              id="imp-file"
              ref={fileInputRef}
              name="file"
              type="file"
              accept=".xlsx,.xls"
              disabled={!dept || pending}
            />
          </div>
        </div>

        <div className="fld full">
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 13, textTransform: "none", color: "var(--ink)", fontWeight: 500 }}>
            <input
              type="checkbox"
              checked={withPhotos}
              onChange={(e) => setWithPhotos(e.target.checked)}
              disabled={pending}
            />
            <span>Extract & upload embedded photos from Excel</span>
          </label>
        </div>
      </div>

      {progressMsg && (
        <div className="msg" style={{ background: "#eff6ff", color: "#1e40af", borderColor: "#bfdbfe" }}>
          ⏳ {progressMsg}
        </div>
      )}

      {state && !state.ok && <div className="msg err">{state.error}</div>}
      {state && state.ok && (
        <div className="msg ok">
          Uploaded {state.imported} new item(s) into “{state.department}” ({state.groups.length} group
          {state.groups.length === 1 ? "" : "s"}: {state.groups.join(", ")})
          {state.photos ? ` with ${state.photos} photo(s) uploaded.` : "."}
        </div>
      )}
      {state && state.ok && state.photosFailed && state.photosFailed.length > 0 && (
        <div className="msg err">
          {state.photosFailed.length} photo(s) couldn’t be uploaded: {state.photosFailed.join(", ")}.
          Upload the same file again in “Update Stock” with “Add photos for items that have none” ticked to fill them in.
        </div>
      )}

      <button className="btn primary block" type="submit" disabled={!dept || pending}>
        {pending ? (progressMsg ?? "Uploading…") : "Upload Excel"}
      </button>
      {!dept && <p className="hint-note">Select or name a department to enable the file picker.</p>}
    </form>
  );
}

/* ── Update Existing Stock from Excel ─────────────── */
function UpdateStockPanel({ departments, groups }: { departments: string[]; groups: Record<string, string[]> }) {
  const router = useRouter();
  const [dept, setDeptRaw] = useState<string>(departments[0] ?? "");
  const [group, setGroup] = useState<string>(FROM_FILE);
  const setDept = (d: string) => { setDeptRaw(d); setGroup(FROM_FILE); };
  const [addMissing, setAddMissing] = useState(true);
  const [pending, setPending] = useState(false);
  useLeaveWarning(pending);
  const [progressMsg, setProgressMsg] = useState<string | null>(null);
  const [state, setState] = useState<ImportState>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const onSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!dept) {
      setState({ ok: false, error: "Enter or select a department name." });
      return;
    }
    const file = fileInputRef.current?.files?.[0];
    if (!file) {
      setState({ ok: false, error: "Choose an .xlsx file." });
      return;
    }

    setPending(true);
    setState(null);
    setProgressMsg("Reading Excel file...");

    try {
      const arrayBuffer = await file.arrayBuffer();

      setProgressMsg("Parsing spreadsheet stock data...");
      const rows = applyGroup(parseWorkbook(arrayBuffer, dept), group);
      if (!rows || rows.length === 0) {
        setPending(false);
        setProgressMsg(null);
        setState({ ok: false, error: "No rows found. The sheet needs an 'SR No' column." });
        return;
      }

      setProgressMsg(`Updating stock for ${rows.length} item(s)...`);
      const saveRes = await saveImportedRows(dept, rows, "update");
      if (!saveRes.ok) {
        setPending(false);
        setProgressMsg(null);
        setState({ ok: false, error: saveRes.error });
        return;
      }

      // Fill in photos only for items that still have none; existing photos stay.
      let photosCount = 0;
      let photosFailed: string[] = [];
      if (addMissing) {
        setProgressMsg("Checking for items without a photo...");
        try {
          const missing = await itemsWithoutPhoto(dept, saveRes.groups);
          if (missing.ok && missing.keys.length > 0) {
            const need = new Set(missing.keys);
            const imgs = (await photosFromWorkbook(arrayBuffer, dept, group))
              .filter((img) => need.has(`${img.thaily}\u0000${img.sr}`));
            if (imgs.length > 0) {
              setProgressMsg(`Adding ${imgs.length} missing photo(s): 0 / ${imgs.length}… ${UPLOAD_HINT}`);
              const res = await uploadPhotos(imgs, (d, t) =>
                setProgressMsg(`Adding missing photos: ${d} / ${t} (${Math.round((d / t) * 100)}%)… ${UPLOAD_HINT}`));
              photosCount = res.saved;
              photosFailed = res.failed;
            }
          }
        } catch (err) {
          console.error("Photo extraction error:", err);
        }
      }

      setPending(false);
      setProgressMsg(null);
      setState({
        ok: true,
        imported: saveRes.imported,
        department: saveRes.department,
        groups: saveRes.groups,
        photos: photosCount,
        photosFailed,
      });

      if (formRef.current) {
        formRef.current.reset();
      }
      router.refresh();
    } catch (err) {
      setPending(false);
      setProgressMsg(null);
      setState({
        ok: false,
        error: err instanceof Error ? err.message : "Stock update failed. Please verify the file format.",
      });
    }
  };

  return (
    <form ref={formRef} onSubmit={onSubmit} className="panel">
      <h2>Update Stock Quantities from Excel</h2>
      <p className="sub">
        Upload an updated Excel sheet to refresh Stock, SOH, Qty, and INV codes for existing items. Only quantities are updated; existing photos are preserved.
      </p>

      <div className="form-grid">
        <DepartmentField departments={departments} value={dept} onChange={setDept} id="upd-dept" />
        <input type="hidden" name="department" value={dept} />
        {dept && (
          <GroupField key={dept} groups={groups[dept] ?? []} value={group} onChange={setGroup}
            id="upd-group" fromFile disabled={pending} />
        )}

        <div className="fld full">
          <label htmlFor="upd-file">Stock Update Excel file (.xlsx)</label>
          <div className="file-drop">
            Choose the updated stock file (.xlsx)
            <input
              id="upd-file"
              ref={fileInputRef}
              name="file"
              type="file"
              accept=".xlsx,.xls"
              disabled={!dept || pending}
            />
          </div>
        </div>

        <div className="fld full">
          <label style={{ display: "inline-flex", alignItems: "center", gap: 8, cursor: "pointer", fontSize: 13, textTransform: "none", color: "var(--ink)", fontWeight: 500 }}>
            <input
              type="checkbox"
              checked={addMissing}
              onChange={(e) => setAddMissing(e.target.checked)}
              disabled={pending}
            />
            <span>Add photos for items that have none (from photos in the file; existing photos are kept)</span>
          </label>
        </div>
      </div>

      {progressMsg && (
        <div className="msg" style={{ background: "#eff6ff", color: "#1e40af", borderColor: "#bfdbfe" }}>
          ⏳ {progressMsg}
        </div>
      )}

      {state && !state.ok && <div className="msg err">{state.error}</div>}
      {state && state.ok && (
        <div className="msg ok">
          Successfully updated stock for {state.imported} item(s) in “{state.department}” ({state.groups.length} group
          {state.groups.length === 1 ? "" : "s"}: {state.groups.join(", ")})
          {state.photos ? ` and added ${state.photos} missing photo(s).` : "."}
        </div>
      )}
      {state && state.ok && state.photosFailed && state.photosFailed.length > 0 && (
        <div className="msg err">
          {state.photosFailed.length} photo(s) couldn’t be uploaded: {state.photosFailed.join(", ")}.
          Upload the same file again in “Update Stock” with “Add photos for items that have none” ticked to fill them in.
        </div>
      )}

      <button className="btn primary block" type="submit" disabled={!dept || pending}>
        {pending ? (progressMsg ?? "Updating…") : "Update stock quantities"}
      </button>
      {!dept && <p className="hint-note">Select or name a department to enable the file picker.</p>}
    </form>
  );
}

/* ── Download Excel ───────────────────────────────── */
function ExportPanel({ departments }: { departments: string[] }) {
  return (
    <div className="panel">
      <h2>Download Excel</h2>
      <p className="sub">Download an .xlsx file with all fields and each item’s photo embedded in the row.</p>
      <a className="btn primary block" href="/export">Download everything (with photos)</a>
      {departments.length > 1 && (
        <div className="form-grid" style={{ marginTop: 12 }}>
          {departments.map((d) => (
            <a key={d} className="btn" href={`/export?department=${encodeURIComponent(d)}`}>Download {d}</a>
          ))}
        </div>
      )}
      <p className="hint-note">Large departments take a few seconds to build while photos are fetched.</p>
    </div>
  );
}

/* ── Add one item ─────────────────────────────────── */
function AddItemPanel({ departments, groups, maxSr }: {
  departments: string[];
  groups: Record<string, string[]>;
  maxSr: Record<string, number>;
}) {
  const router = useRouter();
  const firstGroup = (d: string) => groups[d]?.[0] ?? "All";
  const [dept, setDeptRaw] = useState<string>(departments[0] ?? "");
  const [group, setGroup] = useState<string>(firstGroup(departments[0] ?? ""));
  const setDept = (d: string) => { setDeptRaw(d); setGroup(firstGroup(d)); };
  const [photo, setPhoto] = useState<{ blob: Blob; url: string } | null>(null);
  const [cam, setCam] = useState(false);
  const [pending, setPending] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const formRef = useRef<HTMLFormElement>(null);

  // Controlled so the pieces formula can preview live.
  const [size, setSize] = useState("");
  const [uom, setUom] = useState("");
  const [inv, setInv] = useState("");

  const on = Boolean(dept); // fields enable once a department is chosen
  const meter = isMeter(uom);
  const pcsPreview = meter ? computePcs(uom, inv ? Number(inv.replace(/,/g, "")) : null, size) : null;

  const onCaptured = async (raw: Blob) => {
    setCam(false);
    try {
      const blob = await downscale(raw);
      setPhoto((p) => { if (p) URL.revokeObjectURL(p.url); return { blob, url: URL.createObjectURL(blob) }; });
    } catch { setMsg({ ok: false, text: "Couldn’t process that image." }); }
  };
  const clearPhoto = () => setPhoto((p) => { if (p) URL.revokeObjectURL(p.url); return null; });

  const onSubmit = async (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (!on) return;
    const form = formRef.current!;
    const fd = new FormData(form);
    setPending(true); setMsg(null);
    try {
      const res = await addItem(fd);
      if (!res.ok) { setMsg({ ok: false, text: res.error ?? "Couldn’t add the item." }); setPending(false); return; }

      if (photo) {
        const sr = String(res.sr ?? fd.get("sr") ?? "").trim();
        const thaily = String(fd.get("thaily") ?? "").trim() || "All";
        const pf = new FormData();
        pf.append("department", dept);
        pf.append("thaily", thaily);
        pf.append("sr", sr);
        pf.append("photo", new File([photo.blob], "photo.jpg", { type: "image/jpeg" }));
        const up = await uploadPhoto(pf);
        setMsg(up.ok
          ? { ok: true, text: `Item and photo added as SR ${res.sr}.` }
          : { ok: true, text: `Item added as SR ${res.sr}, but the photo didn’t upload: ${up.error}` });
      } else {
        setMsg({ ok: true, text: `Item added as SR ${res.sr}.` });
      }
      form.reset();
      setSize(""); setUom(""); setInv("");
      clearPhoto();
      router.refresh();
    } catch {
      setMsg({ ok: false, text: "Something went wrong. Try again." });
    } finally {
      setPending(false);
    }
  };

  return (
    <>
      <form ref={formRef} onSubmit={onSubmit} className="panel">
        <h2>Add a single item</h2>
        <p className="sub">Pick a department first — the fields enable once it’s set.</p>

        <div className="form-grid">
          <DepartmentField departments={departments} value={dept} onChange={setDept} id="add-dept" />
          <input type="hidden" name="department" value={dept} />

          {on && (
            <GroupField key={dept} groups={groups[dept] ?? []} value={group} onChange={setGroup} id="add-group" />
          )}
          <input type="hidden" name="thaily" value={group || "All"} />
          <div className="fld"><label>Serial no (auto)</label>
            <input name="sr" type="number" min={0} disabled={!on}
              placeholder={on ? `Next: ${(maxSr[groupKey(dept, group || "All")] ?? 0) + 1} (leave blank)` : "Auto"} /></div>

          <div className="fld full"><label>Item name</label>
            <input name="name" placeholder="e.g. SL 8 SATIN RVS" disabled={!on} /></div>

          <div className="fld"><label>Colour code</label>
            <input name="colour" placeholder="e.g. NBL" disabled={!on} /></div>
          <div className="fld"><label>Colour name</label>
            <input name="colour_name" placeholder="e.g. Navy Blue" disabled={!on} /></div>

          <div className="fld"><label>Size</label>
            <input name="size" placeholder="e.g. 15*12" disabled={!on} value={size} onChange={(e) => setSize(e.target.value)} /></div>
          <div className="fld"><label>Design / character</label>
            <input name="character" placeholder="e.g. AVENGERS" disabled={!on} /></div>

          <div className="fld"><label>Stock / inventory</label>
            <input name="inventory" type="text" inputMode="numeric" placeholder="e.g. 22000" disabled={!on} value={inv} onChange={(e) => setInv(e.target.value)} /></div>
          <div className="fld"><label>UOM</label>
            <input name="uom" placeholder="Pcs / Mtr" disabled={!on} value={uom} onChange={(e) => setUom(e.target.value)} /></div>

          {meter && (
            <div className="fld full">
              <div className="pcs-preview">
                {pcsPreview != null
                  ? <>≈ <b>{pcsPreview.toLocaleString()} Pcs</b> &nbsp;·&nbsp; {inv || "metres"} × 2145 ÷ {sizeProduct(size) ?? "size"}</>
                  : "Enter size and metres to convert to pieces (metres × 2145 ÷ size)."}
              </div>
            </div>
          )}

          <div className="fld full"><label>INV code</label>
            <input name="inv" placeholder="e.g. INV22369" disabled={!on} /></div>

          <div className="fld full">
            <label>Photo</label>
            <div className="add-photo">
              {photo ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={photo.url} alt="Item preview" />
              ) : (
                <span>No photo yet — take a live photo or upload one.</span>
              )}
              <div className="add-photo-btns">
                <button type="button" className="btn" disabled={!on} onClick={() => setCam(true)}>
                  {photo ? "Retake / change" : "Take or upload"}
                </button>
                {photo && <button type="button" className="btn danger" onClick={clearPhoto}>Remove</button>}
              </div>
            </div>
          </div>
        </div>

        {msg && <div className={`msg ${msg.ok ? "ok" : "err"}`}>{msg.text}</div>}

        <button className="btn primary block" type="submit" disabled={!on || pending}>
          {pending ? "Saving…" : "Add item"}
        </button>
        {!on && <p className="hint-note">Select or name a department to enable the fields.</p>}
      </form>

      {cam && (
        <CameraModal
          title={dept || "New item"}
          subtitle="New item photo"
          onCapture={onCaptured}
          onClose={() => setCam(false)}
        />
      )}
    </>
  );
}
