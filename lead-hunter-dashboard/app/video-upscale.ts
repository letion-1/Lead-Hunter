// Upscaling a finished video 2x: the one the studio made, or one of your own ("Use my own"),
// for example a video that was edited somewhere else. The state lives in project.finish.up.
//
// The price comes from the length and size in the file itself. The job id is saved as soon as
// the service accepts it, so a paid upscale is picked up after a lost connection. The result
// keeps the sound of the original file, copied as it is.
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { diskPath, mediaToDisk, readMedia, removeMedia, signedMediaUrl, signedUploadUrl, uploadMedia } from "./lib/files";
import { videoInfo, type VideoInfo } from "./lib/mp4";
import { patiently } from "./lib/retry";
import { setting } from "./lib/settings";
import { checkVideo, dataUrl, maxSpend, submitVideo, UPSCALE_FACTOR, UPSCALE_MODEL, upscaleCost, videoModels, waitForVideo } from "./lib/video-ai";
import { shrinkTo, withSoundOf } from "./lib/video-edit";
import { recordGeneration, releaseFiles } from "./video-gallery";
import { busy, change, event, readProject, studioEnabled, validVideoFile, type AssetState, type Project, type Quote } from "./video-store";

type Fetch = typeof fetch;
export type Source = "final" | "own";
export type OwnVideo = VideoInfo & { file: string; name: string };
export type Upscale = {
  state: AssetState; error: string; started: string; file: string; note: string; cost: number; seconds: number; width: number; height: number; from: Source;
  own: OwnVideo | null;
  /** Asked (and paid) for but not saved here yet, so trying again picks it up. */
  job?: { id: string; key: string; at: string };
};
export const BLANK_UPSCALE: Upscale = { state: "none", error: "", started: "", file: "", note: "", cost: 0, seconds: 0, width: 0, height: 0, from: "final", own: null };
export const upscaleOf = (project: Project): Upscale => ({ ...BLANK_UPSCALE, ...project.finish.up });
export const upscaleFiles = (project: Project) => [upscaleOf(project).file, upscaleOf(project).own?.file || ""].filter(validVideoFile);

/** What the upscaler takes: https://openrouter.ai/black-forest-labs/flux-video-upscale */
const MAX_SECONDS = 60;
export const MAX_BYTES = 50 * 1000 * 1000;
const MAX_LONG = 2560, MAX_SHORT = 1440;
/** Supabase takes files up to 50 MB unless the limit was raised, so a larger result gets a smaller online copy. */
const ONLINE_BYTES = 45 * 1000 * 1000;

type Result = { code: 200; note: string } | { code: number; error: string };
const fail = (code: number, error: string): Result => ({ code, error });

function tooMuch(info: VideoInfo): string {
  // Many "60 s" videos run a few frames over in the header.
  if (info.seconds > MAX_SECONDS + 0.05) return `This video lasts ${Math.round(info.seconds)} s. The upscaler takes up to ${MAX_SECONDS} s, so cut it into parts first.`;
  if (Math.max(info.width, info.height) > MAX_LONG || Math.min(info.width, info.height) > MAX_SHORT) return `This video is already ${info.width}x${info.height}. The upscaler takes up to ${MAX_SHORT}x${MAX_LONG}.`;
  return "";
}

// ------------------------------------------------------------------ your own video
const ownFile = (project: Project) => `video/${project.batch}/own-${Date.now().toString(36)}.mp4`;

/**
 * Where the browser sends the file. Hosted: straight to storage, since the dashboard itself
 * takes only a few MB per request. `url` is null in local mode: send the file to the route.
 */
export async function ownVideoLink(id: number, size: number): Promise<{ code: 200; url: string | null; file: string } | { code: number; error: string }> {
  const project = await readProject(id);
  if (!project) return { code: 404, error: "Video not found." };
  if (busy(project)) return { code: 409, error: "Wait until the current step is finished." };
  if (size > MAX_BYTES) return { code: 413, error: "The video is larger than 50 MB. Export it a little smaller first." };
  const file = ownFile(project);
  return { code: 200, url: await signedUploadUrl(file), file };
}

/** Check the uploaded video and keep it as the project's own video. `data`: local mode, the file itself. */
export async function saveOwnVideo(id: number, name: string, uploaded: string, data?: Buffer): Promise<Result> {
  const project = await readProject(id);
  if (!project) return fail(404, "Video not found.");
  if (busy(project)) return fail(409, "Wait until the current step is finished.");
  const file = data ? ownFile(project) : uploaded;
  if (!validVideoFile(file) || !file.startsWith(`video/${project.batch}/own-`)) return fail(400, "Upload the video again.");
  const bytes = data || await readMedia(file);
  if (!bytes) return fail(404, "The video did not arrive. Upload it again.");
  const info = videoInfo(bytes);
  const problem = !info ? "That is not an MP4 or MOV video." : bytes.length > MAX_BYTES ? "The video is larger than 50 MB. Export it a little smaller first." : tooMuch(info);
  if (!info || problem) {
    if (!data) await removeMedia(file);
    return fail(400, problem);
  }
  if (data) {
    await mkdir(path.dirname(diskPath(file)), { recursive: true });
    await writeFile(diskPath(file), data);
    await uploadMedia(file);
  }
  const old = upscaleOf(project).own?.file || "";
  const own: OwnVideo = { file, name: name.replace(/\s+/g, " ").trim().slice(0, 100) || "My video", ...info, seconds: Math.round(info.seconds * 100) / 100 };
  await change(id, p => { p.finish.up = { ...upscaleOf(p), own }; });
  await releaseFiles([old]);
  return { code: 200, note: `"${own.name}" is ready to upscale.` };
}

// ------------------------------------------------------------------ price
export async function upscaleQuote(project: Project, wanted: string, http: Fetch = fetch): Promise<Quote> {
  const source: Source = wanted === "own" ? "own" : "final";
  const up = upscaleOf(project);
  let blocker: string | null = null;
  let info: VideoInfo | null = null;
  const file = source === "own" ? up.own?.file || "" : project.finish.file;
  if (!studioEnabled()) blocker = "The Video studio is switched off. Turn it on in Settings > Video studio (clear 'Video studio on' or set it to 1).";
  else if (!setting("OPENROUTER_API_KEY")) blocker = "Add the OpenRouter key in Settings > AI.";
  else if (busy(project)) blocker = "Wait until the current step is finished.";
  else if (!validVideoFile(file)) blocker = source === "own" ? "Add your own video first." : "Finish the video first, or use your own.";
  else if (source === "final" && project.finish.upscaled) blocker = "This video was already upscaled when it was finished.";
  else if (source === "own") info = up.own;
  else {
    const bytes = await readMedia(file);
    info = bytes && videoInfo(bytes);
    if (!info) blocker = "The finished video is missing. Finish it again.";
    else if (bytes && bytes.length > MAX_BYTES) blocker = "The finished video is larger than 50 MB, which is more than the upscaler takes.";
  }
  if (info) blocker ||= tooMuch(info) || null;
  const usd = info ? upscaleCost((await videoModels(http)).upscale, info.width, info.height, info.seconds) : 0;
  if (usd === null) blocker ||= "The upscaling price is not known, so nothing is made.";
  const lines = info ? [{ label: `Upscale ${source === "own" ? `"${up.own?.name}"` : "the finished video"} from ${info.width}x${info.height} to ${info.width * UPSCALE_FACTOR}x${info.height * UPSCALE_FACTOR} (${Math.round(info.seconds * 10) / 10} s)`, usd: usd ?? 0 }] : [];
  const total = usd ?? 0;
  if (total > maxSpend()) blocker ||= `This costs $${total.toFixed(2)}, more than your limit of $${maxSpend().toFixed(2)} per click (Settings > Video studio).`;
  const hash = createHash("sha256").update(JSON.stringify(["upscale-v1", project.id, source, file, lines, total])).digest("hex");
  return { action: "upscale", shots: [source], lines, total_usd: total, hash, blocker,
    note: "It keeps faces, logos and your sound as they are. It takes a few minutes and runs on your PC worker. Words on screen are upscaled too, so for the sharpest lyrics upscale the version without them." };
}

// ------------------------------------------------------------------ the job (on the worker)
/** An upscale of this same file that was paid for but never saved, or "" when a new one is needed. */
async function paidJob(up: Upscale, key: string, http: Fetch): Promise<string> {
  if (!up.job || up.job.key !== key || Date.now() - new Date(up.job.at).getTime() > 24 * 3600_000) return "";
  try {
    return ["failed", "cancelled", "expired"].includes((await checkVideo(up.job.id, http)).status) ? "" : up.job.id;
  } catch (error) {
    if (error instanceof Error && /answered (404|410)/.test(error.message)) return "";
    throw new Error("The video service could not be reached to pick up the upscale that was already paid for. Nothing new was charged. Try again in a minute.");
  }
}

/** Put the result online. When storage refuses its size, a smaller copy goes online and the full one stays on the worker. */
async function publish(file: string, seconds: number, full: Buffer): Promise<string> {
  let refused = false;
  await patiently(async () => {
    try { await uploadMedia(file); } catch (error) {
      if (full.length <= ONLINE_BYTES || !(error instanceof Error) || !/\((400|413)\)/.test(error.message)) throw error;
      refused = true;
    }
  });
  if (!refused) return "";
  const kept = diskPath(file.replace(/\.mp4$/, "-full.mp4"));
  await writeFile(kept, full);
  await shrinkTo(kept, diskPath(file), seconds, ONLINE_BYTES);
  await patiently(() => uploadMedia(file));
  return `The full quality file (${Math.round(full.length / 1e6)} MB) is too large for your online storage, so it is on the worker PC: ${kept}. The one here is a smaller copy at the same size in pixels.`;
}

export async function upscaleVideo(project: Project, source: Source, http: Fetch = fetch, every?: number): Promise<void> {
  const up = upscaleOf(project);
  const input = source === "own" ? up.own?.file || "" : project.finish.file;
  try {
    if (!validVideoFile(input) || !(await mediaToDisk(input))) throw new Error("The video is missing. Add it again.");
    const bytes = await readFile(diskPath(input));
    const info = videoInfo(bytes);
    if (!info) throw new Error("The video could not be read. Add it again.");
    const key = createHash("sha256").update(`${input}:${UPSCALE_FACTOR}`).digest("hex");
    let job = await paidJob(up, key, http);
    if (!job) {
      const link = await signedMediaUrl(input);
      const id = job = await submitVideo({ model: UPSCALE_MODEL, video: link || dataUrl(bytes, "video/mp4"), upscale: UPSCALE_FACTOR }, http);
      await patiently(() => change(project.id, p => { p.finish.up = { ...upscaleOf(p), job: { id, key, at: new Date().toISOString() } }; })).catch(() => undefined);
    }
    const { data, cost } = await waitForVideo(job, http, { every });
    const file = `video/${project.batch}/up-${Date.now().toString(36)}.mp4`;
    const raw = diskPath(file.replace(/\.mp4$/, "-raw.mp4"));
    await writeFile(raw, data);
    await withSoundOf(raw, diskPath(input), diskPath(file));
    await removeMedia(file.replace(/\.mp4$/, "-raw.mp4"));
    const note = await publish(file, info.seconds, await readFile(diskPath(file)));
    const spent = cost ?? upscaleCost((await videoModels(http)).upscale, info.width, info.height, info.seconds) ?? 0;
    // In the gallery too, so it outlives the project and the next upscale.
    await patiently(() => recordGeneration(project, null, "finish", { state: "ready", error: "", file, cost: spent, seconds: Math.round(info.seconds * 10) / 10, upscaled: true, started: "" }));
    await patiently(async () => {
      // Saved by an earlier try whose answer got lost: do not count its cost twice.
      const saved = await readProject(project.id);
      if (saved && upscaleOf(saved).file === file) return;
      await change(project.id, p => {
        p.finish.up = { ...upscaleOf(p), state: "ready", error: "", started: "", file, note, cost: spent, seconds: Math.round(info.seconds * 10) / 10,
          width: info.width * UPSCALE_FACTOR, height: info.height * UPSCALE_FACTOR, from: source, job: undefined };
      }, spent);
    });
    await releaseFiles([up.file]);
    await event(project.id, "DONE", `Upscaled ${source === "own" ? `"${up.own?.name}"` : "the finished video"} to ${info.width * UPSCALE_FACTOR}x${info.height * UPSCALE_FACTOR}`, spent);
  } catch (error) {
    const reason = (error instanceof Error ? error.message : "The video could not be upscaled.").slice(0, 400);
    // A finished upscale the service no longer hands out cannot be picked up again.
    const gone = /could not be downloaded \((404|410)\)|did not return an MP4/.test(reason);
    await patiently(() => change(project.id, p => { const now = upscaleOf(p); p.finish.up = { ...now, state: "failed", error: reason, job: gone ? undefined : now.job }; }));
    await event(project.id, "FAILED", `Upscale: ${reason}`, 0);
  }
}
