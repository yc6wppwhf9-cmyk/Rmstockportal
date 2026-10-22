import Anthropic from "@anthropic-ai/sdk";
import type { RmItem } from "@/lib/types";
import { photoUrl } from "@/lib/cloudinary";

/**
 * Bag designer: given a photo of a bag, pick matching Digital Print, Labels
 * and Runner items from the catalogue and say where each would sit on the bag.
 *
 * Two calls keep it accurate without sending ~1,500 images:
 *   1. Shortlist from the text catalogue (name, design, size, colour).
 *   2. Re-rank the shortlist by looking at each candidate's real photo, and
 *      return the top picks with a placement box on the bag photo.
 */

const MODEL = "claude-opus-5-5";
export const DESIGN_CATEGORIES = ["Digital Print", "Labels", "Runner"] as const;
export type DesignCategory = (typeof DESIGN_CATEGORIES)[number];

const SHORTLIST_PER_CATEGORY = 8;
export const PICKS_PER_CATEGORY = 3;

export type Box = { x: number; y: number; w: number; h: number };
export type DesignPick = { id: number; reason: string; box: Box };
export type DesignResult = {
  bag: string;
  summary: string;
  picks: Record<DesignCategory, DesignPick[]>;
};

const KEY: Record<DesignCategory, "digital_print" | "labels" | "runner"> = {
  "Digital Print": "digital_print",
  Labels: "labels",
  Runner: "runner",
};

function clean(s: string | null | undefined): string {
  return (s ?? "").replace(/\s+/g, " ").trim();
}

/** One catalogue line per item: id, group, SR and every descriptive field. */
function catalogueLine(it: RmItem): string {
  const extra = it.extra ?? {};
  const bits = [
    clean(it.name),
    clean(it.character) && `design: ${clean(it.character)}`,
    clean(it.size) && `size: ${clean(it.size)}`,
    clean(it.colour) && `colour: ${clean(it.colour)}`,
    clean(extra["Colour"]) && `colour name: ${clean(extra["Colour"])}`,
    clean(extra["Brand"]) && `brand: ${clean(extra["Brand"])}`,
  ].filter(Boolean);
  return `${it.id} | ${it.thaily} #${it.sr} | ${bits.join(" | ") || "(no description)"}`;
}

const listSchema = { type: "array", items: { type: "integer" } } as const;

const SHORTLIST_SCHEMA = {
  type: "object",
  properties: {
    bag: { type: "string", description: "Short description of the bag: type, colours, theme, characters." },
    digital_print: listSchema,
    labels: listSchema,
    runner: listSchema,
  },
  required: ["bag", "digital_print", "labels", "runner"],
  additionalProperties: false,
} as const;

const pickSchema = {
  type: "array",
  items: {
    type: "object",
    properties: {
      id: { type: "integer" },
      reason: { type: "string" },
      box: {
        type: "object",
        description: "Where this part sits on the bag photo, as fractions (0-1) of the photo's width/height from the top-left.",
        properties: {
          x: { type: "number" },
          y: { type: "number" },
          w: { type: "number" },
          h: { type: "number" },
        },
        required: ["x", "y", "w", "h"],
        additionalProperties: false,
      },
    },
    required: ["id", "reason", "box"],
    additionalProperties: false,
  },
} as const;

const PICK_SCHEMA = {
  type: "object",
  properties: {
    summary: { type: "string", description: "Two or three sentences describing the proposed design." },
    digital_print: pickSchema,
    labels: pickSchema,
    runner: pickSchema,
  },
  required: ["summary", "digital_print", "labels", "runner"],
  additionalProperties: false,
} as const;

const SYSTEM = `You help a bag manufacturer design new bags from raw materials already in stock.
Departments:
- Digital Print: the printed fabric panel on the front of the bag (artwork, characters, themes).
- Labels: rubber/metal labels, patches and keychains attached to the bag (usually small, on the front panel or pocket).
- Runner: zip sliders and pullers (sit on the zip line, usually along the top or the pocket zip).
Match on look: colours, theme, characters/licences (Marvel, Disney…), audience (kids, girls, boys, unisex) and style. Stock levels don't matter.
Only use item ids that appear in the catalogue or candidate list you are given.`;

function client(): Anthropic {
  if (!process.env.ANTHROPIC_API_KEY) {
    throw new Error("ANTHROPIC_API_KEY is not set on the server.");
  }
  return new Anthropic();
}

/** Run one structured-output request and return the parsed JSON. */
async function ask<T>(
  sb: Anthropic,
  content: Anthropic.Beta.BetaContentBlockParam[],
  schema: Record<string, unknown>,
  effort: "low" | "medium",
  catalogue?: string
): Promise<T> {
  const system: Anthropic.Beta.BetaTextBlockParam[] = [{ type: "text", text: SYSTEM }];
  // The catalogue only changes when stock is edited, so cache it.
  if (catalogue) system.push({ type: "text", text: catalogue, cache_control: { type: "ephemeral" } });

  let res: Anthropic.Beta.BetaMessage;
  try {
    res = await sb.beta.messages.create({
    model: MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort, format: { type: "json_schema", schema } },
    system,
    messages: [{ role: "user", content }],
    });
  } catch (e) {
    if (e instanceof Anthropic.AuthenticationError) throw new Error("The AI key on the server (ANTHROPIC_API_KEY) is not valid.");
    if (e instanceof Anthropic.PermissionDeniedError) throw new Error("The AI key doesn't have access to this model.");
    if (e instanceof Anthropic.RateLimitError) throw new Error("Too many AI requests at once. Wait a minute and retry.");
    if (e instanceof Anthropic.BadRequestError && /credit|billing/i.test(e.message)) throw new Error("The Anthropic account is out of credit.");
    if (e instanceof Anthropic.APIError) throw new Error(`AI request failed (${e.status ?? "network"}). Try again.`);
    throw e;
  }

  if (res.stop_reason === "refusal") throw new Error("The AI declined this photo. Try a different photo.");
  if (res.stop_reason === "max_tokens") throw new Error("The AI reply was cut off. Try again.");
  const text = res.content.find((b): b is Anthropic.Beta.BetaTextBlock => b.type === "text")?.text;
  if (!text) throw new Error("The AI returned no answer. Try again.");
  return JSON.parse(text) as T;
}

/** Thumbnail URL Claude can fetch (smaller than the full photo). */
function thumb(publicId: string): string | null {
  const url = photoUrl(publicId);
  return url ? url.replace("/upload/f_auto,q_auto/", "/upload/f_jpg,q_auto,w_400,h_400,c_limit/") : null;
}

export async function designFromPhoto(
  photo: { base64: string; mediaType: "image/jpeg" | "image/png" | "image/webp" },
  items: RmItem[],
  note: string
): Promise<DesignResult> {
  const sb = client();
  const byId = new Map(items.map((it) => [it.id, it]));
  const bagImage: Anthropic.Beta.BetaImageBlockParam = {
    type: "image",
    source: { type: "base64", media_type: photo.mediaType, data: photo.base64 },
  };
  const noteText = note ? `\nExtra instructions from the user: ${note}` : "";

  // 1. Shortlist from the text catalogue.
  const catalogue = DESIGN_CATEGORIES.map((cat) => {
    const lines = items.filter((it) => it.department === cat).map(catalogueLine);
    return `## ${cat} (${lines.length} items) — id | group #SR | description\n${lines.join("\n")}`;
  }).join("\n\n");

  const short = await ask<{ bag: string } & Record<"digital_print" | "labels" | "runner", number[]>>(
    sb,
    [
      bagImage,
      {
        type: "text",
        text: `Describe this bag, then shortlist up to ${SHORTLIST_PER_CATEGORY} catalogue items per department that would suit it, best first. Prefer items with photos; descriptions can be sparse, so include plausible matches.${noteText}`,
      },
    ],
    SHORTLIST_SCHEMA,
    "low",
    `# Catalogue\n${catalogue}`
  );

  // 2. Re-rank by looking at the candidates' photos and place the winners.
  const content: Anthropic.Beta.BetaContentBlockParam[] = [
    { type: "text", text: "This is the bag:" },
    bagImage,
  ];
  for (const cat of DESIGN_CATEGORIES) {
    const ids = (short[KEY[cat]] ?? []).filter((id) => byId.get(id)?.department === cat).slice(0, SHORTLIST_PER_CATEGORY);
    content.push({ type: "text", text: `\n## ${cat} candidates` });
    for (const id of ids) {
      const it = byId.get(id)!;
      content.push({ type: "text", text: `Candidate id ${id}: ${catalogueLine(it)}` });
      const url = it.photo_path ? thumb(it.photo_path) : null;
      if (url) content.push({ type: "image", source: { type: "url", url } });
    }
  }
  content.push({
    type: "text",
    text: `Pick the best ${PICKS_PER_CATEGORY} candidates per department for a new design of this bag (fewer if fewer suit it), best first, using the candidate photos. For each, give a one-line reason and the box on the bag photo where that part would go (Digital Print: the main panel; Labels: where the label/patch sits; Runner: on the zip). Then summarise the proposed design.${noteText}`,
  });

  const picked = await ask<{ summary: string } & Record<"digital_print" | "labels" | "runner", DesignPick[]>>(
    sb,
    content,
    PICK_SCHEMA,
    "medium"
  );

  const clamp = (n: number) => Math.min(1, Math.max(0, Number.isFinite(n) ? n : 0));
  const picks = {} as Record<DesignCategory, DesignPick[]>;
  for (const cat of DESIGN_CATEGORIES) {
    picks[cat] = (picked[KEY[cat]] ?? [])
      .filter((p) => byId.get(p.id)?.department === cat)
      .slice(0, PICKS_PER_CATEGORY)
      .map((p) => ({
        id: p.id,
        reason: p.reason,
        box: { x: clamp(p.box.x), y: clamp(p.box.y), w: clamp(p.box.w), h: clamp(p.box.h) },
      }));
  }
  return { bag: short.bag, summary: picked.summary, picks };
}
