import { createHash, timingSafeEqual } from "crypto";
import { cookies } from "next/headers";

/**
 * Single admin login for the audit page (/admin) and for deleting products.
 * Set ADMIN_PASSCODE in the environment; with it unset nobody is admin.
 * The cookie holds a hash of the passcode, never the passcode itself.
 */
export const ADMIN_COOKIE = "rmsp_admin";

export function adminConfigured(): boolean {
  return (process.env.ADMIN_PASSCODE ?? "").length > 0;
}

function token(): string {
  return createHash("sha256").update(`rmsp-admin:${process.env.ADMIN_PASSCODE ?? ""}`).digest("hex");
}

export function passcodeMatches(code: string): boolean {
  const want = Buffer.from(process.env.ADMIN_PASSCODE ?? "");
  const got = Buffer.from(code);
  return want.length > 0 && want.length === got.length && timingSafeEqual(want, got);
}

export async function isAdmin(): Promise<boolean> {
  if (!adminConfigured()) return false;
  return (await cookies()).get(ADMIN_COOKIE)?.value === token();
}

export async function setAdminCookie(): Promise<void> {
  (await cookies()).set(ADMIN_COOKIE, token(), {
    httpOnly: true, sameSite: "lax", secure: true, path: "/", maxAge: 60 * 60 * 24 * 30,
  });
}

export async function clearAdminCookie(): Promise<void> {
  (await cookies()).delete(ADMIN_COOKIE);
}
