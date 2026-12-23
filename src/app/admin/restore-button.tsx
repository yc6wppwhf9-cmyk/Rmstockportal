"use client";

import { useState } from "react";
import { restoreDeleted } from "./actions";

export function RestoreButton({ historyId, label }: { historyId: number; label: string }) {
  const [state, setState] = useState<"idle" | "busy" | "done" | string>("idle");
  if (state === "done") return <span className="admin-ok">Restored</span>;
  return (
    <>
      <button
        type="button"
        className="btn sm"
        disabled={state === "busy"}
        onClick={async () => {
          if (!confirm(`Restore ${label}?`)) return;
          setState("busy");
          const r = await restoreDeleted(historyId).catch(() => ({ ok: false as const, error: "Request failed." }));
          setState(r.ok ? "done" : r.error);
        }}
      >
        {state === "busy" ? "Restoring…" : "Restore"}
      </button>
      {state !== "idle" && state !== "busy" && <span className="admin-err">{state}</span>}
    </>
  );
}
