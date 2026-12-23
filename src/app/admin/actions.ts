"use server";

import { revalidatePath } from "next/cache";
import { writeClient } from "@/lib/supabase";
import { auditHeaders } from "@/lib/audit";
import { adminConfigured, passcodeMatches, setAdminCookie, clearAdminCookie, isAdmin } from "@/lib/admin";
import { HISTORY_TABLE, ITEM_TABLE } from "@/lib/tables";

export type AdminLoginState = { ok: boolean; error?: string } | null;

export async function adminLogin(_prev: AdminLoginState, formData: FormData): Promise<AdminLoginState> {
  if (!adminConfigured()) return { ok: false, error: "Admin login isn't set up. Add ADMIN_PASSCODE in Vercel." };
  const code = String(formData.get("passcode") ?? "");
  // A small delay makes guessing the passcode slow.
  await new Promise((r) => setTimeout(r, 600));
  if (!passcodeMatches(code)) return { ok: false, error: "Wrong admin password." };
  await setAdminCookie();
  revalidatePath("/admin");
  return { ok: true };
}

export async function adminLogout(): Promise<void> {
  await clearAdminCookie();
  revalidatePath("/admin");
}

export type RestoreResult = { ok: true; sr: number } | { ok: false; error: string };

/** Put a deleted item back from the copy kept in its "deleted" history row. */
export async function restoreDeleted(historyId: number): Promise<RestoreResult> {
  if (!(await isAdmin())) return { ok: false, error: "Admin login required." };
  let sb;
  try {
    sb = writeClient(await auditHeaders({ via: "admin restore" }));
  } catch {
    return { ok: false, error: "Server isn't configured for writes." };
  }
  const { data: h, error } = await sb.from(HISTORY_TABLE).select("action, snapshot").eq("id", historyId).single();
  if (error || !h) return { ok: false, error: "History entry not found." };
  if (h.action !== "deleted" || !h.snapshot) return { ok: false, error: "No saved copy to restore for this entry." };
  // The item gets a new id; everything else comes back as it was when deleted.
  const { id: _oldId, ...row } = h.snapshot as Record<string, unknown>;
  void _oldId;
  const { data: taken } = await sb
    .from(ITEM_TABLE).select("id")
    .eq("department", row.department as string).eq("thaily", row.thaily as string).eq("sr", row.sr as number)
    .maybeSingle();
  if (taken) return { ok: false, error: `SR ${row.sr} is already used by another item in that group.` };
  const { error: insErr } = await sb.from(ITEM_TABLE).insert(row);
  if (insErr) return { ok: false, error: insErr.message };
  revalidatePath("/");
  revalidatePath("/admin");
  return { ok: true, sr: row.sr as number };
}
