// fal.ai, for the one thing OpenRouter has no model for: new lips on an existing video.
//
//   sync-3 by sync.so on fal.ai: https://fal.ai/models/fal-ai/sync-lipsync/v3
//   POST https://queue.fal.run/<model> -> status_url, response_url -> the video's address
//
// It only changes the mouth: the person, the background and the camera stay as they are. It
// also copes with sunglasses, a microphone and faces from the side. The key is FAL_KEY.
import { setting } from "./settings";

type Fetch = typeof fetch;
const QUEUE = "https://queue.fal.run/";
const MODEL = "fal-ai/sync-lipsync/v3";
/** fal.ai's list price, $8 per minute of video (read December 2026). */
export const LIPS_USD_PER_SECOND = 8 / 60;
/** How long fal.ai keeps the result: longer than a paid fix can wait here to be picked up. */
const KEEP_SECONDS = 25 * 3600;

export type LipsJob = { id: string; status_url: string; response_url: string };
/** The service answered and will not deliver this job, so trying again needs a new one. */
export class LipsRefused extends Error {}

function auth(url: string): { Authorization: string } {
  const key = setting("FAL_KEY");
  if (!key) throw new Error("Add the fal.ai key in Settings > AI.");
  // The addresses to ask at come from the service itself; the key only ever goes to fal.ai.
  if (!url.startsWith(QUEUE)) throw new Error("The lip-sync service gave an unexpected address.");
  return { Authorization: `Key ${key}` };
}

function reason(body: unknown): string {
  const b = (body && typeof body === "object" ? body : {}) as { detail?: unknown; error?: unknown };
  const detail = Array.isArray(b.detail) ? b.detail.map(d => (d as { msg?: string })?.msg || "").filter(Boolean).join("; ") : b.detail;
  return String(detail || (typeof b.error === "string" ? b.error : "") || "").slice(0, 240);
}
function refused(status: number, body: unknown): LipsRefused {
  const said = reason(body);
  if (status === 401) return new LipsRefused("fal.ai did not accept the key. Check it in Settings > AI.");
  if (/balance|locked|billing/i.test(said)) return new LipsRefused("Your fal.ai account has no credit left. Add some at fal.ai/dashboard/billing, then try again.");
  return new LipsRefused(`The lip-sync service answered ${status}${said ? `: ${said}` : ""}.`);
}

/** Ask for new lips on `video` that say `audio` (both https links). Answers at once; the video takes minutes. */
export async function submitLips(video: string, audio: string, http: Fetch = fetch): Promise<LipsJob> {
  const response = await http(QUEUE + MODEL, {
    method: "POST", signal: AbortSignal.timeout(60000),
    headers: { ...auth(QUEUE), "Content-Type": "application/json", "X-Fal-Object-Lifecycle-Preference": JSON.stringify({ expiration_duration_seconds: KEEP_SECONDS }) },
    body: JSON.stringify({ video_url: video, audio_url: audio, sync_mode: "cut_off" }),
  });
  const json = await response.json().catch(() => ({})) as { request_id?: string; status_url?: string; response_url?: string };
  if (!response.ok || !json.request_id || !json.status_url || !json.response_url) throw refused(response.status, json);
  return { id: json.request_id, status_url: json.status_url, response_url: json.response_url };
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Wait for the new video (up to 25 minutes) and download it. Only LipsRefused is final. */
export async function waitForLips(job: LipsJob, http: Fetch = fetch, opts: { every?: number; timeout?: number } = {}): Promise<Buffer> {
  const until = Date.now() + (opts.timeout ?? 25 * 60_000);
  while (Date.now() < until) {
    try {
      const response = await http(job.status_url, { headers: auth(job.status_url), signal: AbortSignal.timeout(30000) });
      const now = await response.json().catch(() => ({})) as { status?: string; error?: string };
      if ([401, 403, 404, 410].includes(response.status)) throw refused(response.status, now);
      if (now.error) throw new LipsRefused(`The lip-sync service could not do this part: ${reason(now)}`);
      if (now.status === "COMPLETED") return await result(job, http);
    } catch (error) {
      if (error instanceof LipsRefused) throw error; // anything else is the connection: the job goes on without us
    }
    await sleep(opts.every ?? 5000);
  }
  throw new Error("The lip sync took longer than 25 minutes. Press the button again to pick it up; it is not charged twice.");
}

async function result(job: LipsJob, http: Fetch): Promise<Buffer> {
  const response = await http(job.response_url, { headers: auth(job.response_url), signal: AbortSignal.timeout(60000) });
  const json = await response.json().catch(() => ({})) as { video?: { url?: string } };
  if (response.status >= 400 && response.status < 500 && response.status !== 429) throw refused(response.status, json);
  if (!response.ok) throw new Error(`The lip-sync service answered ${response.status}.`);
  const url = json.video?.url || "";
  if (!url.startsWith("https://")) throw new LipsRefused("The lip-sync service did not return a video.");
  const file = await http(url, { signal: AbortSignal.timeout(300000) });
  if ([403, 404, 410].includes(file.status)) throw new LipsRefused(`The new lips could not be downloaded (${file.status}).`);
  if (!file.ok) throw new Error(`Download failed (${file.status}).`);
  const data = Buffer.from(await file.arrayBuffer());
  if (data.length < 1000 || data.toString("latin1", 4, 8) !== "ftyp") throw new LipsRefused("The lip-sync service did not return an MP4 video.");
  return data;
}
