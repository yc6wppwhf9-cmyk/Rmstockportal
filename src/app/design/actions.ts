"use server";

import { readClient } from "@/lib/supabase";
import { isUnlocked } from "@/lib/manage";
import { fetchAllItems } from "@/lib/fetch-items";
import { photoUrl } from "@/lib/cloudinary";
import { DESIGN_CATEGORIES, designFromPhoto, type DesignCategory, type Box } from "@/lib/designer";

export type DesignItem = {
  id: number;
  department: string;
  thaily: string;
  sr: number;
  name: string | null;
  design: string | null;
  size: string | null;
  inventory: number | null;
  inv: string | null;
  photoUrl: string | null;
  reason: string;
  box: Box;
};

export type DesignState =
  | { ok: true; bag: string; summary: string; picks: Record<DesignCategory, DesignItem[]> }
  | { ok: false; error: string };

const TYPES = new Set(["image/jpeg", "image/png", "image/webp"]);

export async function suggestDesign(formData: FormData): Promise<DesignState> {
  if (!(await isUnlocked())) return { ok: false, error: "Enter the passcode on the Manage page first." };

  const file = formData.get("photo");
  const note = String(formData.get("note") ?? "").trim().slice(0, 500);
  if (!(file instanceof File) || file.size === 0) return { ok: false, error: "Choose a photo of the bag." };
  if (!TYPES.has(file.type)) return { ok: false, error: "Use a JPEG, PNG or WebP photo." };
  if (file.size > 5 * 1024 * 1024) return { ok: false, error: "Photo is larger than 5 MB." };

  try {
    const all = await fetchAllItems(readClient());
    const items = all.filter((it) => (DESIGN_CATEGORIES as readonly string[]).includes(it.department));
    const base64 = Buffer.from(await file.arrayBuffer()).toString("base64");
    const res = await designFromPhoto(
      { base64, mediaType: file.type as "image/jpeg" | "image/png" | "image/webp" },
      items,
      note
    );

    const byId = new Map(items.map((it) => [it.id, it]));
    const picks = {} as Record<DesignCategory, DesignItem[]>;
    for (const cat of DESIGN_CATEGORIES) {
      picks[cat] = res.picks[cat].map((p) => {
        const it = byId.get(p.id)!;
        const extra = it.extra ?? {};
        return {
          id: it.id,
          department: it.department,
          thaily: it.thaily,
          sr: it.sr,
          name: it.name,
          design: it.character,
          size: it.size,
          inventory: it.inventory,
          inv: extra["INV"] || null,
          photoUrl: photoUrl(it.photo_path),
          reason: p.reason,
          box: p.box,
        };
      });
    }
    return { ok: true, bag: res.bag, summary: res.summary, picks };
  } catch (e) {
    console.error("suggestDesign failed:", e);
    return { ok: false, error: e instanceof Error ? e.message : "Design suggestion failed." };
  }
}
