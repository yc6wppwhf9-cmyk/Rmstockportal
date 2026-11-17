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

/** The name saved by the "Your name" box, or "" if none. */
export async function userName(): Promise<string> {
  try {
    return ascii(decodeURIComponent((await cookies()).get(USER_COOKIE)?.value ?? ""));
  } catch {
    return "";
  }
}

/** Error message when no name is set (every change must say who made it), else null. */
export async function nameRequired(): Promise<string | null> {
  return (await userName()) ? null : "Enter your name first: tap “Your name” at the top of the page, then try again.";
}

/**
 * Who is making this request: the user's name, device and IP, as headers for
 * the write client. Database triggers copy them into rm_stock_history.
 */
export async function auditHeaders(opts: { via?: string } = {}): Promise<Record<string, string>> {
  try {
    const [name, h] = await Promise.all([userName(), headers()]);
    const ip = (h.get("x-forwarded-for") ?? "").split(",")[0].trim() || h.get("x-real-ip") || "";
    const out: Record<string, string> = { "x-device": ascii(describeDevice(h.get("user-agent") ?? "")) };
    // e.g. "Aniket (Excel update)", so stock-count uploads can be told apart from hand edits.
    if (name) out["x-changed-by"] = opts.via ? `${name} (${opts.via})` : name;
    if (ascii(ip, 64)) out["x-client-ip"] = ascii(ip, 64);
    return out;
  } catch {
    return {};
  }
}
