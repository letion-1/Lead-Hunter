// OpenRouter for the Video studio: still pictures, video clips, upscaling and their prices.
//
//   Stills:   POST /api/v1/images (VIDEO_IMAGE_MODEL, default Nano Banana = Gemini 2.5 Flash Image)
//   Clips:    POST /api/v1/videos -> poll /api/v1/videos/{id} -> GET /api/v1/videos/{id}/content
//             (VIDEO_MODEL, default ByteDance Seedance 2.5; the still is the first frame)
//             A lip-synced clip sends the still, photos of the artist and the shot's piece of
//             the song as input_references instead, without a first frame: OpenRouter ignores
//             every reference (the song too) when frame_images is set.
//   Upscale:  the same video API with black-forest-labs/flux-video-upscale
//   Prices:   GET /api/v1/videos/models (pricing_skus), read live and kept for an hour,
//             with the prices from December 2026 as a fallback. Every price shown before a
//             generation comes from here; what OpenRouter really charged (usage.cost) is
//             recorded after.
import { imageKind } from "./ads-ai";
import { MAX_PHOTOS, type Aspect } from "./video-presets";
import { setting } from "./settings";

type Fetch = typeof fetch;
export type Resolution = "480p" | "720p" | "1080p";
export type Pricing = Record<string, number>;
export type VideoModel = { id: string; label: string; resolutions: Resolution[]; min: number; max: number; audio: boolean; frames: boolean; pricing: Pricing };

const API = "https://openrouter.ai/api/v1";
export const UPSCALE_MODEL = "black-forest-labs/flux-video-upscale";
export const UPSCALE_FACTOR = 2;

// Known good choices, with their prices per "video token" (Seedance) or per second (Veo).
export const FALLBACK_MODELS: VideoModel[] = [
  { id: "bytedance/seedance-2.5", label: "Seedance 2.5 (best, up to 1080p, 30 s)", resolutions: ["480p", "720p", "1080p"], min: 4, max: 30, audio: true, frames: true,
    pricing: { video_tokens: 0.0000107, video_tokens_1080p: 0.0000117, video_tokens_without_audio: 0.0000107, video_tokens_with_video_input: 0.0000064 } },
  { id: "bytedance/seedance-2.5-flash", label: "Seedance 2.5 Flash (cheaper drafts, 720p)", resolutions: ["480p", "720p"], min: 4, max: 30, audio: true, frames: true,
    pricing: { video_tokens: 0.000007, video_tokens_with_video_input: 0.0000043 } },
  { id: "bytedance/seedance-2.0", label: "Seedance 2.0 (up to 1080p, 15 s)", resolutions: ["480p", "720p", "1080p"], min: 4, max: 15, audio: true, frames: true,
    pricing: { video_tokens: 0.000007, video_tokens_1080p: 0.0000077, video_tokens_without_audio: 0.000007 } },
  { id: "alibaba/happywan", label: "HappyWan (takes photos of real people, up to 45 s)", resolutions: ["480p", "720p", "1080p"], min: 2, max: 45, audio: true, frames: true,
    pricing: { duration_seconds_480p: 0.05, duration_seconds_720p: 0.10, duration_seconds_1080p: 0.20 } },
  { id: "google/veo-3.1-fast", label: "Veo 3.1 Fast (Google)", resolutions: ["720p", "1080p"], min: 4, max: 8, audio: true, frames: true,
    pricing: { duration_seconds_with_audio: 0.12, duration_seconds_without_audio: 0.10, duration_seconds_with_audio_720p: 0.10, duration_seconds_without_audio_720p: 0.08 } },
];
const UPSCALE_FALLBACK: Pricing = { cents_per_megapixel_second_precise: 3.5, cents_per_megapixel_second_creative: 5 };

export const videoModelId = () => setting("VIDEO_MODEL") || "bytedance/seedance-2.5";
export const stillModelId = () => setting("VIDEO_IMAGE_MODEL") || "google/gemini-2.5-flash-image";
/** A Nano Banana picture costs about 4 cents; set VIDEO_STILL_COST_USD if your image model costs more. */
export const stillCost = () => Math.max(0, Number(setting("VIDEO_STILL_COST_USD")) || 0.04);
/** The most one click may spend (USD). */
export const maxSpend = () => Math.max(0.5, Number(setting("VIDEO_MAX_SPEND_USD")) || 15);

function key(): string {
  const value = setting("OPENROUTER_API_KEY");
  if (!value) throw new Error("The Video studio needs the OpenRouter key. Add OPENROUTER_API_KEY in Settings > AI.");
  return value;
}
const auth = () => ({ Authorization: `Bearer ${key()}` });

// ------------------------------------------------------------------ models and prices
const numbers = (value: unknown): Pricing => {
  const out: Pricing = {};
  for (const [k, v] of Object.entries(value && typeof value === "object" ? value as Record<string, unknown> : {})) {
    const n = Number(v);
    if (Number.isFinite(n) && n >= 0) out[k] = n;
  }
  return out;
};

type Cache = { at: number; models: VideoModel[]; upscale: Pricing };
const cache = (globalThis as { __videoModels?: Cache }).__videoModels ??= { at: 0, models: [], upscale: {} };

/** Video models with their prices: live from OpenRouter when it answers, else the fallback list. */
export async function videoModels(http: Fetch = fetch): Promise<{ models: VideoModel[]; upscale: Pricing; live: boolean }> {
  if (cache.models.length && Date.now() - cache.at < 3600_000) return { models: cache.models, upscale: cache.upscale, live: true };
  try {
    const response = await http(`${API}/videos/models`, { headers: auth(), signal: AbortSignal.timeout(15000) });
    if (!response.ok) throw new Error(String(response.status));
    const rows = ((await response.json()) as { data?: Record<string, unknown>[] }).data || [];
    const known = new Map(FALLBACK_MODELS.map(m => [m.id, m]));
    const models: VideoModel[] = [];
    let upscale: Pricing = {};
    for (const row of rows) {
      const id = String(row.id || "");
      if (id === UPSCALE_MODEL) { upscale = numbers(row.pricing_skus); continue; }
      const fallback = known.get(id);
      const frames = Array.isArray(row.supported_frame_images) && row.supported_frame_images.includes("first_frame");
      if (!fallback && !frames) continue; // the studio animates stills, so only models that take a first frame
      const resolutions = (Array.isArray(row.supported_resolutions) ? row.supported_resolutions : []).filter((r): r is Resolution => ["480p", "720p", "1080p"].includes(String(r)));
      const durations = (Array.isArray(row.supported_durations) ? row.supported_durations : []).map(Number).filter(n => n > 0);
      const pricing = numbers(row.pricing_skus);
      if (!Object.keys(pricing).length) continue;
      models.push({
        id, label: fallback?.label || String(row.name || id), resolutions: resolutions.length ? resolutions : fallback?.resolutions || ["720p"],
        min: durations.length ? Math.min(...durations) : fallback?.min || 4, max: durations.length ? Math.max(...durations) : fallback?.max || 10,
        audio: row.generate_audio === undefined ? Boolean(fallback?.audio) : Boolean(row.generate_audio), frames: frames || Boolean(fallback?.frames), pricing,
      });
    }
    // Our recommended models first, in our order, then the rest by name.
    const order = [...known.keys()];
    const rank = (id: string) => known.has(id) ? order.indexOf(id) : order.length;
    models.sort((a, b) => rank(a.id) - rank(b.id) || a.label.localeCompare(b.label));
    if (!models.length) throw new Error("no models");
    Object.assign(cache, { at: Date.now(), models, upscale: Object.keys(upscale).length ? upscale : UPSCALE_FALLBACK });
    return { models, upscale: cache.upscale, live: true };
  } catch {
    return { models: FALLBACK_MODELS, upscale: UPSCALE_FALLBACK, live: false };
  }
}

/** Pixel size of a clip, the way the video models count it. */
/** Picture models on OpenRouter (output: image), for the quick create panel. Falls back to the default model. */
export async function imageModels(http: Fetch = fetch): Promise<{ id: string; label: string }[]> {
  const fallback = [{ id: stillModelId(), label: "Nano Banana (Gemini 2.5 Flash Image)" }];
  try {
    const response = await http(`${API}/models?output_modalities=image`, { headers: auth(), signal: AbortSignal.timeout(15000) });
    const json = await response.json() as { data?: { id?: string; name?: string; architecture?: { output_modalities?: string[] } }[] };
    const models = (json.data || []).filter(m => m.id && (m.architecture?.output_modalities || ["image"]).includes("image"))
      .map(m => ({ id: String(m.id), label: String(m.name || m.id).replace(/^[^:]+:\s*/, "") }));
    if (!response.ok || !models.length) return fallback;
    return [...models.filter(m => m.id === stillModelId()), ...models.filter(m => m.id !== stillModelId())].slice(0, 40);
  } catch {
    return fallback;
  }
}

export function dimensions(resolution: Resolution, aspect: Aspect): { width: number; height: number } {
  const short = resolution === "1080p" ? 1080 : resolution === "480p" ? 480 : 720;
  const [a, b] = aspect.split(":").map(Number);
  const even = (n: number) => Math.round(n / 2) * 2;
  return a >= b ? { width: even(short * a / b), height: short } : { width: short, height: even(short * b / a) };
}

const pick = (pricing: Pricing, keys: string[]) => keys.find(k => pricing[k] !== undefined);

/**
 * What one clip will cost in USD, or null when the model's price list is not understood
 * (then the studio refuses to generate rather than guess).
 * Seedance charges per "video token": width x height x 24 frames x seconds / 1024.
 */
export function clipCost(model: VideoModel, opts: { seconds: number; resolution: Resolution; aspect: Aspect; audio: boolean }): number | null {
  const p = model.pricing;
  const res = opts.resolution === "1080p" ? "_1080p" : "";
  const audio = opts.audio ? "" : "_without_audio";
  const tokenKey = pick(p, [`video_tokens${res}${audio}`, `video_tokens${res}`, `video_tokens${audio}`, "video_tokens"]);
  if (tokenKey) {
    const { width, height } = dimensions(opts.resolution, opts.aspect);
    return round(width * height * 24 * opts.seconds / 1024 * p[tokenKey]);
  }
  const withAudio = opts.audio ? "with_audio" : "without_audio";
  const secondKey = pick(p, [`duration_seconds_${withAudio}${opts.resolution === "720p" ? "_720p" : ""}`, `duration_seconds_${withAudio}`,
    `duration_seconds_${opts.resolution}`, "duration_seconds"]);
  if (secondKey) return round(p[secondKey] * opts.seconds);
  return null;
}

/** Upscaling a video of this size and length by UPSCALE_FACTOR (precise mode, which keeps details as they are). */
export function upscaleCost(pricing: Pricing, width: number, height: number, seconds: number): number | null {
  const cents = pricing.cents_per_megapixel_second_precise ?? pricing.cents_per_megapixel_second_creative;
  if (cents === undefined) return null;
  return round((width * UPSCALE_FACTOR) * (height * UPSCALE_FACTOR) / 1e6 * seconds * cents / 100);
}

export const round = (usd: number) => Math.ceil(Number((usd * 100).toFixed(6))) / 100;

// ------------------------------------------------------------------ stills
const fromDataUrl = (value: string) => {
  const match = /^data:image\/[a-z+]+;base64,(.+)$/i.exec(value);
  return match ? Buffer.from(match[1], "base64") : null;
};

/**
 * One still picture for a shot, in the video's aspect ratio. With reference photos (a
 * person's face for a music video), the picture is made through chat completions, where
 * Nano Banana sees the photos and keeps that person's face.
 */
export async function makeStill(prompt: string, aspect: Aspect, http: Fetch = fetch, references: string[] = [], model = ""): Promise<Buffer> {
  if (references.length || model) return makeStillWithReferences(prompt, aspect, references, http, model || stillModelId());
  const response = await http(`${API}/images`, {
    method: "POST", signal: AbortSignal.timeout(180000), headers: { ...auth(), "Content-Type": "application/json" },
    body: JSON.stringify({ model: stillModelId(), prompt: prompt.slice(0, 3000), aspect_ratio: aspect, n: 1 }),
  });
  const json = await response.json().catch(() => ({})) as { data?: { b64_json?: string; url?: string }[]; error?: { message?: string } };
  if (!response.ok) throw new Error(`The picture service answered ${response.status}${json.error?.message ? `: ${String(json.error.message).slice(0, 200)}` : ""}.`);
  const item = json.data?.[0];
  let data: Buffer | null = null;
  if (item?.b64_json) data = fromDataUrl(item.b64_json) || Buffer.from(item.b64_json, "base64");
  else if (item?.url) {
    data = fromDataUrl(item.url);
    if (!data && /^https:\/\//.test(item.url)) {
      const file = await http(item.url, { signal: AbortSignal.timeout(60000) });
      if (file.ok) data = Buffer.from(await file.arrayBuffer());
    }
  }
  if (!data || !imageKind(data)) throw new Error("The picture service did not return a picture.");
  return data;
}

async function makeStillWithReferences(prompt: string, aspect: Aspect, references: string[], http: Fetch, model = stillModelId()): Promise<Buffer> {
  const content = [
    { type: "text", text: references.length ? `${prompt.slice(0, 3000)} Use the reference photos: any person in them keeps their exact face, ` +
      "skin tone, hairline and features." : prompt.slice(0, 3000) },
    ...references.slice(0, MAX_PHOTOS).map(url => ({ type: "image_url", image_url: { url } })),
  ];
  const response = await http(`${API}/chat/completions`, {
    method: "POST", signal: AbortSignal.timeout(180000), headers: { ...auth(), "Content-Type": "application/json" },
    body: JSON.stringify({ model, modalities: ["image", "text"], image_config: { aspect_ratio: aspect }, messages: [{ role: "user", content }] }),
  });
  const json = await response.json().catch(() => ({})) as {
    choices?: { message?: { images?: { image_url?: { url?: string } }[] } }[]; error?: { message?: string };
  };
  if (!response.ok) throw new Error(`The picture service answered ${response.status}${json.error?.message ? `: ${String(json.error.message).slice(0, 200)}` : ""}.`);
  const url = json.choices?.[0]?.message?.images?.[0]?.image_url?.url || "";
  let data = fromDataUrl(url);
  if (!data && /^https:\/\//.test(url)) {
    const file = await http(url, { signal: AbortSignal.timeout(60000) });
    if (file.ok) data = Buffer.from(await file.arrayBuffer());
  }
  if (!data || !imageKind(data)) throw new Error("The picture service did not return a picture.");
  return data;
}

export const dataUrl = (data: Buffer, type: string) => `data:${type};base64,${data.toString("base64")}`;

// ------------------------------------------------------------------ video jobs
export type VideoRequest = {
  model: string; prompt?: string; seconds?: number; resolution?: Resolution; aspect?: Aspect; audio?: boolean; seed?: number;
  firstFrame?: string; video?: string; upscale?: number;
  /** Reference photos (data URLs) for a face or a look, and an https link to a piece of a song to lip-sync to. */
  images?: string[]; song?: string;
};
export type VideoJob = { id: string; status: "pending" | "in_progress" | "completed" | "failed" | "cancelled" | "expired"; cost: number | null; error: string };

/** Models that take a piece of audio as a reference, which lip sync needs. */
export const takesAudioReference = (model: string) => /^(bytedance\/seedance-2|alibaba\/(happywan|wan-3\.0|wan-2\.6))/.test(model);

/** Ask OpenRouter for a video. Returns its job id at once; the video takes minutes. */
export async function submitVideo(request: VideoRequest, http: Fetch = fetch): Promise<string> {
  const body: Record<string, unknown> = { model: request.model };
  if (request.prompt) body.prompt = request.prompt.slice(0, 4000);
  if (request.seconds) body.duration = request.seconds;
  if (request.resolution) body.resolution = request.resolution;
  if (request.aspect) body.aspect_ratio = request.aspect;
  if (request.audio !== undefined) body.generate_audio = request.audio;
  if (request.seed !== undefined) body.seed = request.seed;
  if (request.firstFrame) body.frame_images = [{ type: "image_url", image_url: { url: request.firstFrame }, frame_type: "first_frame" }];
  const references: Record<string, unknown>[] = [];
  if (request.video) references.push({ type: "video_url", video_url: { url: request.video } });
  for (const url of request.images || []) references.push({ type: "image_url", image_url: { url } });
  // OpenRouter takes pictures inside the request, but sound only from an https address.
  if (request.song && !request.song.startsWith("https://")) throw new Error("The song has to be sent to the video service as an https link.");
  if (request.song) references.push({ type: "audio_url", audio_url: { url: request.song } });
  // Sent together, the references would be dropped without an error and the clip still charged.
  if (references.length && request.firstFrame) throw new Error("A clip can start from an exact first frame or use references (photos, a song), not both.");
  if (references.length) body.input_references = references;
  if (request.upscale) { body.upscale_factor = request.upscale; body.creativity = 0; }
  const response = await http(`${API}/videos`, {
    method: "POST", signal: AbortSignal.timeout(120000), headers: { ...auth(), "Content-Type": "application/json" }, body: JSON.stringify(body),
  });
  const json = await response.json().catch(() => ({})) as { id?: string; error?: { message?: string } | string };
  if (!response.ok || !json.id) {
    const message = typeof json.error === "string" ? json.error : json.error?.message;
    throw new Error(`The video service answered ${response.status}${message ? `: ${String(message).slice(0, 240)}` : ""}.`);
  }
  return String(json.id);
}

export async function checkVideo(id: string, http: Fetch = fetch): Promise<VideoJob> {
  const response = await http(`${API}/videos/${encodeURIComponent(id)}`, { headers: auth(), signal: AbortSignal.timeout(30000) });
  const json = await response.json().catch(() => ({})) as { status?: VideoJob["status"]; usage?: { cost?: number | null }; error?: unknown };
  if (!response.ok) throw new Error(`The video service answered ${response.status} while checking.`);
  const error = typeof json.error === "string" ? json.error : json.error && typeof json.error === "object" ? String((json.error as { message?: string }).message || "") : "";
  return { id, status: json.status || "pending", cost: typeof json.usage?.cost === "number" ? json.usage.cost : null, error };
}

export async function downloadVideo(id: string, http: Fetch = fetch): Promise<Buffer> {
  const response = await http(`${API}/videos/${encodeURIComponent(id)}/content?index=0`, { headers: auth(), signal: AbortSignal.timeout(300000) });
  if (!response.ok) throw new Error(`The finished video could not be downloaded (${response.status}).`);
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length < 1000 || data.subarray(4, 8).toString("ascii") !== "ftyp") throw new Error("The video service did not return an MP4 video.");
  return data;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Wait until a video job ends (up to 25 minutes), then download it. */
export async function waitForVideo(id: string, http: Fetch = fetch, opts: { every?: number; timeout?: number } = {}): Promise<{ data: Buffer; cost: number | null }> {
  const until = Date.now() + (opts.timeout ?? 25 * 60_000);
  while (Date.now() < until) {
    const job = await checkVideo(id, http).catch(() => null);
    if (job?.status === "completed") {
      try { return { data: await downloadVideo(id, http), cost: job.cost }; } catch (error) {
        // The service answered: that is final. No answer (connection lost): the clip is paid for, so keep trying.
        if (error instanceof Error && /\(\d{3}\)|did not return/.test(error.message)) throw error;
      }
    }
    if (job && ["failed", "cancelled", "expired"].includes(job.status)) throw new Error(job.error || `The video service says: ${job.status}.`);
    await sleep(opts.every ?? 10_000);
  }
  throw new Error("The video took longer than 25 minutes. Try again, or use a shorter shot.");
}
