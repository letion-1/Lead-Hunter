// Websites service: your own hero videos for demo websites of one industry (real estate for now).
// You upload a video once; the worker makes a small, silent, fast-starting copy and a still
// from it. Every real estate demo then plays one of these behind its headline (on laptops and
// desktops; phones, slow connections and reduced motion get the still), so those demos need no
// AI picture. With several videos, neighbours in one city usually get different ones.
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { copyFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { diskPath, mediaExists, mediaToDisk, readStored, removeMedia, signedUploadUrl, uploadMedia, writeStored } from "./files";
import { ffmpegPath, ffprobePath } from "./video-edit";
import { readJob, startJob } from "./jobs";

export type Industry = "real_estate" | "architecture";
/** also: when an industry has no video of its own, it uses the videos of this one (one upload serves both). */
export const INDUSTRIES: Record<Industry, { label: string; match: RegExp; also?: Industry }> = {
  real_estate: { label: "Real estate (agents, brokers, property managers)",
    match: /immobil|makler|hausverwalt|real ?estate|realt(or|y)|estate agen|propert(y|ies)|broker|letting|lettings/i },
  architecture: { label: "Architects and home builders (uses your real estate video until you add one)",
    match: /architekt|architect|innenarchitekt|interior design|home ?builder|custom homes?|house builder|bauunternehm|hausbau|fertighaus/i, also: "real_estate" },
};
export const industryOf = (category: string): Industry | null =>
  (Object.keys(INDUSTRIES) as Industry[]).find(key => INDUSTRIES[key].match.test(category || "")) || null;

export type HeroVideo = {
  id: string; industry: Industry; name: string;
  status: "processing" | "ready" | "failed"; error: string;
  width: number; height: number; seconds: number; bytes: number;
  job?: number;     // the worker job making the web copy (hosted)
  hidden?: boolean; // deleted while demos still use it: kept for them, not used for new demos
  added_at: string;
  cut_end?: number;   // seconds of a logo, end card or fade cut off the end
  full?: boolean;     // you asked to keep the whole video (nothing cut off)
  checked?: number;   // which version of the processing made the web copy
  version?: number;   // when the web copy was last made (keeps browsers from showing an old copy)
  queued_at?: string; // when the web copy was last asked for
  remade?: number;    // an older copy was sent to be made again with this processing version
};
/** Version 2 of the processing: cuts an end card or fade off. Older copies are made again. */
const CHECKED = 2;

const LIBRARY = "demos/hero-videos.json";
const DIR = "demos/_videos";
export const MAX_UPLOAD = 50 * 1024 * 1024; // the storage service takes up to 50 MB per file
const MAX_SECONDS = 20;
const TARGET_BYTES = 6 * 1024 * 1024;
const ID = /^v[a-f0-9]{10}$/;
export const originalRel = (id: string) => `${DIR}/${id}-original.mp4`;
export const videoRel = (id: string) => `${DIR}/${id}.mp4`;
export const posterRel = (id: string) => `${DIR}/${id}.jpg`;

export async function heroVideos(): Promise<HeroVideo[]> {
  try { return JSON.parse(await readStored(LIBRARY) || "[]") as HeroVideo[]; } catch { return []; }
}
async function changeVideos(edit: (list: HeroVideo[]) => HeroVideo[] | void): Promise<HeroVideo[]> {
  const list = await heroVideos();
  const next = edit(list) || list;
  await writeStored(LIBRARY, JSON.stringify(next, null, 1));
  return next;
}
export const findVideo = async (id: string) => ID.test(id) ? (await heroVideos()).find(v => v.id === id) || null : null;

/**
 * Videos still being made smaller: when their worker job failed (an old worker that does not know
 * the job yet, ffmpeg missing) or nothing happened for 20 minutes, they are marked failed with why.
 */
export async function refreshVideos(): Promise<HeroVideo[]> {
  const list = await heroVideos();
  const stuck: Record<string, string> = {};
  for (const v of list.filter(x => x.status === "processing")) {
    const job = v.job ? await readJob(v.job).catch(() => null) : null;
    const age = Date.now() - Date.parse(v.queued_at || v.added_at || "");
    if (job?.status === "failed") stuck[v.id] = /unknown job kind/i.test(job.result || "")
      ? "Your PC worker is out of date. Restart it (git pull, then npm.cmd run worker) and add the video again."
      : `The worker could not make the web copy: ${String(job.result || "").slice(0, 200)}`;
    else if ((!job || job.status === "queued") && age > 20 * 60_000) stuck[v.id] = "The PC worker has not picked this video up. Start or restart the worker, then add the video again.";
  }
  if (!Object.keys(stuck).length) return list;
  return changeVideos(next => {
    for (const v of next) if (stuck[v.id] && v.status === "processing") {
      // Being made again: the copy it had still plays, so it stays ready.
      if (v.bytes > 0) Object.assign(v, { status: "ready", error: `Could not check the end of this video again. ${stuck[v.id]}` });
      else Object.assign(v, { status: "failed", error: stuck[v.id] });
    }
  });
}

/** Make the web copy again: `full` keeps the whole video, otherwise a logo or fade at the end is cut off. */
export async function remakeVideo(id: string, full: boolean): Promise<HeroVideo | null> {
  const video = await findVideo(id);
  if (!video || !(video.bytes > 0 || video.status === "failed")) return video;
  const job = await startJob("demo_video", { id, full });
  return (await changeVideos(list => {
    const v = list.find(x => x.id === id);
    if (v) Object.assign(v, { status: "processing", error: "", full, job: job || undefined, queued_at: new Date().toISOString(), remade: CHECKED });
  })).find(v => v.id === id) || null;
}

/** Copies made before the end check are made again once, so a logo at their end goes away by itself. */
export async function remakeOldVideos(): Promise<void> {
  for (const v of await heroVideos()) {
    if (v.status === "ready" && v.bytes > 0 && !v.full && (v.checked || 0) < CHECKED && (v.remade || 0) < CHECKED) await remakeVideo(v.id, false);
  }
}

/** Why a demo of this industry has to wait for its video (one is being made), or "" when none is coming. */
export async function videoComing(industry: Industry): Promise<string> {
  const also = INDUSTRIES[industry]?.also;
  const mine = (await refreshVideos()).filter(v => (v.industry === industry || v.industry === also) && !v.hidden);
  if (mine.some(v => v.status === "processing" && !v.bytes)) return "Your hero video is still being made smaller on your PC worker. Rebuild this demo in a minute or two to use it (no AI picture was paid for).";
  return "";
}

/** A web copy of this video exists (it may be being made again), so a demo can play it. */
export const playable = (v: HeroVideo | null | undefined): v is HeroVideo => !!v && v.bytes > 0 && (v.status === "ready" || v.status === "processing");

/** The video a new demo of this industry gets: the same one for the same business, spread over the ready ones. */
export async function pickVideo(industry: Industry, slug: string, list?: HeroVideo[]): Promise<HeroVideo | null> {
  const all = list || await heroVideos();
  const of = (kind: Industry) => all.filter(v => v.industry === kind && playable(v) && !v.hidden);
  const also = INDUSTRIES[industry]?.also;
  const ready = of(industry).length ? of(industry) : also ? of(also) : [];
  if (!ready.length) return null;
  const n = parseInt(createHash("sha256").update(slug).digest("hex").slice(0, 8), 16);
  return ready[n % ready.length];
}

/** Step 1 of an upload: an id and, when hosted, a link the browser sends the file to (null locally). */
export async function videoUploadLink(size: number): Promise<{ id: string; url: string | null }> {
  if (!size || size > MAX_UPLOAD) throw new Error("The video is larger than 50 MB. Export a shorter or smaller copy first (10 to 20 seconds is plenty).");
  const id = `v${randomBytes(5).toString("hex")}`;
  return { id, url: await signedUploadUrl(originalRel(id)) };
}

/** Step 2: the file is there (or `data` holds it, locally); the worker makes the web copy. */
export async function addVideo(id: string, industry: string, name: string, data?: Buffer): Promise<HeroVideo> {
  if (!ID.test(id)) throw new Error("Upload the video again.");
  if (!(industry in INDUSTRIES)) throw new Error("Pick the industry for this video.");
  if (data) {
    const { writeFile } = await import("node:fs/promises");
    await mkdir(path.dirname(diskPath(originalRel(id))), { recursive: true });
    await writeFile(diskPath(originalRel(id)), data);
    await uploadMedia(originalRel(id));
  } else if (!await mediaExists(originalRel(id))) throw new Error("The video did not arrive. Upload it again.");
  const video: HeroVideo = { id, industry: industry as Industry, name: name.replace(/\s+/g, " ").trim().slice(0, 80) || "Hero video",
    status: "processing", error: "", width: 0, height: 0, seconds: 0, bytes: 0, added_at: new Date().toISOString() };
  await changeVideos(list => { list.push(video); });
  const job = await startJob("demo_video", { id });
  if (job) await changeVideos(list => { const v = list.find(x => x.id === id); if (v) Object.assign(v, { job, queued_at: new Date().toISOString() }); });
  return { ...video, job: job || undefined };
}

/** Remove a video. Demos that already use it keep it; new demos stop getting it. */
export async function removeVideo(id: string, usedBy: number): Promise<void> {
  if (!ID.test(id)) return;
  if (usedBy > 0) { await changeVideos(list => { const v = list.find(x => x.id === id); if (v) v.hidden = true; }); return; }
  await changeVideos(list => list.filter(v => v.id !== id));
  await Promise.all([originalRel(id), videoRel(id), posterRel(id)].map(rel => removeMedia(rel).catch(() => undefined)));
}

// ------------------------------------------------------------------ the web copy (worker, ffmpeg)

function run(command: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { windowsHide: true, maxBuffer: 16 * 1024 * 1024, timeout: 20 * 60_000 }, (error, stdout, stderr) => {
      if (!error) return resolve(String(stdout));
      const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
      reject(new Error(missing ? "ffmpeg was not found on the worker. Install it (winget install Gyan.FFmpeg) and restart the worker."
        : `ffmpeg could not read this video: ${String(stderr || error.message).trim().slice(-300)}`));
    });
  });
}

function frames(input: string, fps: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    execFile(ffmpegPath(), ["-v", "error", "-i", input, "-t", String(MAX_SECONDS), "-an", "-vf", `fps=${fps},scale=${FRAME_W}:${FRAME_H},format=gray`, "-f", "rawvideo", "-"],
      { windowsHide: true, encoding: "buffer", maxBuffer: 64 * 1024 * 1024, timeout: 10 * 60_000 }, (error, stdout) => error ? reject(error) : resolve(stdout as Buffer));
  });
}
const FRAME_W = 64, FRAME_H = 36, FPS = 10;
const median = (values: number[]) => { const s = [...values].sort((a, b) => a - b); return s.length ? s[Math.floor(s.length / 2)] : 0; };

/** How different each small grey frame is from the last one, and how bright it is. */
export function frameStats(raw: Buffer): { d: number; mean: number }[] {
  const size = FRAME_W * FRAME_H;
  const count = Math.floor(raw.length / size);
  if (count < 2) return [];
  const last = raw.subarray((count - 1) * size, count * size);
  const out: { d: number; mean: number }[] = [];
  for (let f = 0; f < count; f++) {
    let d = 0, sum = 0;
    for (let i = 0; i < size; i++) { const x = raw[f * size + i]; d += Math.abs(x - last[i]); sum += x; }
    out.push({ d: d / size, mean: sum / size });
  }
  return out;
}

/**
 * Seconds to keep, when the video ends on a logo, an end card or a fade (a quick change to a
 * picture unlike the rest, that then holds or is much darker or brighter). 0 = keep it all.
 * A camera that slowly comes to rest is a slow change, so nothing is cut there.
 */
export function endCut(stats: { d: number; mean: number }[], fps = FPS): number {
  const n = stats.length;
  const seconds = n / fps;
  if (seconds < 5) return 0;
  const body = stats.slice(0, Math.max(1, n - 2 * fps));
  const D = median(body.map(s => s.d));
  if (D < 15) return 0; // the video looks much the same all the way through
  let a = -1;
  for (let i = n - 1; i >= 0; i--) if (stats[i].d >= 0.85 * D) { a = i; break; }
  if (a < 0) return 0;
  let b = -1;
  for (let i = a + 1; i < n; i++) if (stats[i].d <= 0.15 * D) { b = i; break; }
  if (b < 0 || (b - a) / fps > 1.5) return 0;
  const hold = (n - 1 - b) / fps;
  const before = median(stats.slice(Math.max(0, a - 2 * fps), a + 1).map(s => s.mean));
  if (hold < 0.5 && Math.abs(stats[n - 1].mean - before) < 40) return 0;
  const keep = a / fps;
  if (keep < 4 || seconds - keep > seconds * 0.45) return 0;
  return Math.round(keep * 10) / 10;
}

/** ffmpeg arguments for a silent, fast-starting H.264 copy that loops cleanly. */
export function encodeArgs(input: string, output: string, width: number, crf: number, keep = 0): string[] {
  return ["-y", "-i", input, "-t", String(keep > 0 ? Math.min(keep, MAX_SECONDS) : MAX_SECONDS), "-an", "-vf", `scale='min(${width},iw)':-2:flags=lanczos,fps=30,format=yuv420p`,
    "-c:v", "libx264", "-preset", "slow", "-crf", String(crf), "-profile:v", "high", "-movflags", "+faststart", output];
}

/** Where the still is taken: most of the way through, clear of a fade at the very end. */
export const posterAt = (seconds: number) => seconds > 1.5 ? Math.max(0, Math.min(seconds * 0.87, seconds - 0.6)) : 0;

/** Worker job: make the web copy and the still, upload both, mark the video ready (or say why not). */
export async function runDemoVideoJob(payload: Record<string, unknown>): Promise<{ id: string; status: string }> {
  const id = String(payload.id || "");
  const full = payload.full === true;
  const fail = async (error: string) => {
    await changeVideos(list => {
      const v = list.find(x => x.id === id);
      // A copy made before still plays: it stays ready, with why it could not be made again.
      if (v) Object.assign(v, v.bytes > 0 ? { status: "ready", error: `Could not make the video again: ${error}`, checked: CHECKED } : { status: "failed", error });
    });
    return { id, status: "failed" };
  };
  if (!ID.test(id) || !await findVideo(id)) return { id, status: "missing" };
  try {
    const input = diskPath(originalRel(id));
    const output = diskPath(videoRel(id));
    if (!await mediaToDisk(originalRel(id))) {
      // Made before the original was kept: the web copy it has is the whole video, so it becomes the original.
      if (!await mediaToDisk(videoRel(id))) return await fail("The upload did not arrive. Upload the video again.");
      await copyFile(output, input);
      await uploadMedia(originalRel(id));
    }
    await mkdir(path.dirname(output), { recursive: true });
    // A logo, end card or fade at the end does not belong behind a headline (and breaks the loop): cut it off.
    const stats = full ? [] : frameStats(await frames(input, FPS).catch(() => Buffer.alloc(0)));
    const keep = endCut(stats);
    // Full HD first; if that is still heavy, a smaller, lighter copy (every visit downloads it).
    for (const [width, crf] of [[1920, 26], [1600, 29], [1280, 31]] as const) {
      await run(ffmpegPath(), encodeArgs(input, output, width, crf, keep));
      if ((await stat(output)).size <= TARGET_BYTES) break;
    }
    const info = JSON.parse(await run(ffprobePath(), ["-v", "error", "-show_entries", "format=duration:stream=width,height", "-of", "json", output])) as
      { format?: { duration?: string }; streams?: { width?: number; height?: number }[] };
    // The still (phones, slow connections, before the video plays) comes from near the end, where a
    // video arrives at its finished picture: a built house, lights on. The first frames are often a sketch.
    const seconds = Number(info.format?.duration) || 0;
    await run(ffmpegPath(), ["-y", "-ss", posterAt(seconds).toFixed(2), "-i", output, "-frames:v", "1", "-q:v", "2", diskPath(posterRel(id))]).catch(() =>
      run(ffmpegPath(), ["-y", "-i", output, "-frames:v", "1", "-q:v", "2", diskPath(posterRel(id))]));
    const size = (await stat(output)).size;
    await uploadMedia(videoRel(id));
    await uploadMedia(posterRel(id));
    // The original stays in storage, so the whole video can be used again ("Keep the whole video").
    await changeVideos(list => {
      const v = list.find(x => x.id === id);
      if (v) Object.assign(v, { status: "ready", error: "", bytes: size, seconds: Math.round(seconds * 10) / 10,
        width: info.streams?.[0]?.width || 0, height: info.streams?.[0]?.height || 0, full, checked: CHECKED, version: Date.now(),
        cut_end: keep > 0 ? Math.max(0, Math.round((stats.length / FPS - keep) * 10) / 10) : 0 });
    });
    return { id, status: "ready" };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}
