import { cookies, headers } from "next/headers";

/** Cookie holding the name the user typed in the portal ("Your name"). */
export const USER_COOKIE = "hs_user";

// Header values must be plain ASCII.
const ascii = (s: string, max = 80) => s.replace(/[^\x20-\x7E]/g, "").trim().slice(0, max);

/** "Android / Chrome", "Windows / Edge", "iPhone / Safari"… from a User-Agent. */
export function describeDevice(ua: string): string {
  const os =
    /iPhone/.test(ua) ? "iPhone" :
    /iPad/.test(ua) ? "iPad" :
    /Android/.test(ua) ? "Android" :
    /Windows/.test(ua) ? "Windows" :
    /Mac OS X|Macintosh/.test(ua) ? "Mac" :
    /Linux/.test(ua) ? "Linux" : "Other";
  const browser =
    /Edg\//.test(ua) ? "Edge" :
    /SamsungBrowser/.test(ua) ? "Samsung Internet" :
    /OPR\/|Opera/.test(ua) ? "Opera" :
    /Firefox|FxiOS/.test(ua) ? "Firefox" :
    /Chrome|CriOS/.test(ua) ? "Chrome" :
    /Safari/.test(ua) ? "Safari" : "Browser";
  return `${os} / ${browser}`;
}

/**
 * Who is making this request: the user's name, device and IP, as headers for
 * the write client. Database triggers copy them into rm_stock_history.
 */
export async function auditHeaders(): Promise<Record<string, string>> {
  try {
    const [c, h] = await Promise.all([cookies(), headers()]);
    let name = "";
    try { name = decodeURIComponent(c.get(USER_COOKIE)?.value ?? ""); } catch { /* bad cookie */ }
    const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "";
    const out: Record<string, string> = { "x-device": ascii(describeDevice(h.get("user-agent") ?? "")) };
    if (ascii(name)) out["x-changed-by"] = ascii(name);
    if (ascii(ip, 64)) out["x-client-ip"] = ascii(ip, 64);
    return out;
  } catch {
    return {};
  }
}
