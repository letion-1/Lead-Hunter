// Websites service: your own hero videos for demo websites of one industry (real estate for now).
// You upload a video once; the worker makes a small, silent, fast-starting copy and a still
// from it. Every real estate demo then plays one of these behind its headline (on laptops and
// desktops; phones, slow connections and reduced motion get the still), so those demos need no
// AI picture. With several videos, neighbours in one city usually get different ones.
import { createHash, randomBytes } from "node:crypto";
import { execFile } from "node:child_process";
import { mkdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { diskPath, mediaExists, mediaToDisk, readStored, removeMedia, signedUploadUrl, uploadMedia, writeStored } from "./files";
import { ffmpegPath, ffprobePath } from "./video-edit";
import { readJob, startJob } from "./jobs";

export type Industry = "real_estate";
export const INDUSTRIES: Record<Industry, { label: string; match: RegExp }> = {
  real_estate: { label: "Real estate (agents, brokers, property managers)",
    match: /immobil|makler|hausverwalt|real ?estate|realt(or|y)|estate agen|propert(y|ies)|broker|letting|lettings/i },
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
};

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
    const age = Date.now() - Date.parse(v.added_at || "");
    if (job?.status === "failed") stuck[v.id] = /unknown job kind/i.test(job.result || "")
      ? "Your PC worker is out of date. Restart it (git pull, then npm.cmd run worker) and add the video again."
      : `The worker could not make the web copy: ${String(job.result || "").slice(0, 200)}`;
    else if ((!job || job.status === "queued") && age > 20 * 60_000) stuck[v.id] = "The PC worker has not picked this video up. Start or restart the worker, then add the video again.";
  }
  if (!Object.keys(stuck).length) return list;
  return changeVideos(next => { for (const v of next) if (stuck[v.id] && v.status === "processing") { v.status = "failed"; v.error = stuck[v.id]; } });
}

/** Why a demo of this industry has to wait for its video (one is being made), or "" when none is coming. */
export async function videoComing(industry: Industry): Promise<string> {
  const mine = (await refreshVideos()).filter(v => v.industry === industry && !v.hidden);
  if (mine.some(v => v.status === "processing")) return "Your hero video is still being made smaller on your PC worker. Rebuild this demo in a minute or two to use it (no AI picture was paid for).";
  return "";
}

/** The video a new demo of this industry gets: the same one for the same business, spread over the ready ones. */
export async function pickVideo(industry: Industry, slug: string): Promise<HeroVideo | null> {
  const ready = (await heroVideos()).filter(v => v.industry === industry && v.status === "ready" && !v.hidden);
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
  if (job) await changeVideos(list => { const v = list.find(x => x.id === id); if (v) v.job = job; });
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

/** ffmpeg arguments for a silent, fast-starting H.264 copy that loops cleanly. */
export function encodeArgs(input: string, output: string, width: number, crf: number): string[] {
  return ["-y", "-i", input, "-t", String(MAX_SECONDS), "-an", "-vf", `scale='min(${width},iw)':-2:flags=lanczos,fps=30,format=yuv420p`,
    "-c:v", "libx264", "-preset", "slow", "-crf", String(crf), "-profile:v", "high", "-movflags", "+faststart", output];
}

/** Where the still is taken: most of the way through, clear of a fade at the very end. */
export const posterAt = (seconds: number) => seconds > 1.5 ? Math.max(0, Math.min(seconds * 0.87, seconds - 0.6)) : 0;

/** Worker job: make the web copy and the still, upload both, mark the video ready (or say why not). */
export async function runDemoVideoJob(payload: Record<string, unknown>): Promise<{ id: string; status: string }> {
  const id = String(payload.id || "");
  const fail = async (error: string) => {
    await changeVideos(list => { const v = list.find(x => x.id === id); if (v) { v.status = "failed"; v.error = error; } });
    return { id, status: "failed" };
  };
  if (!ID.test(id) || !await findVideo(id)) return { id, status: "missing" };
  try {
    if (!await mediaToDisk(originalRel(id))) return await fail("The upload did not arrive. Upload the video again.");
    const input = diskPath(originalRel(id));
    const output = diskPath(videoRel(id));
    await mkdir(path.dirname(output), { recursive: true });
    // Full HD first; if that is still heavy, a smaller, lighter copy (every visit downloads it).
    for (const [width, crf] of [[1920, 26], [1600, 29], [1280, 31]] as const) {
      await run(ffmpegPath(), encodeArgs(input, output, width, crf));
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
    await removeMedia(originalRel(id)).catch(() => undefined);
    await rm(input, { force: true }).catch(() => undefined);
    await changeVideos(list => {
      const v = list.find(x => x.id === id);
      if (v) Object.assign(v, { status: "ready", error: "", bytes: size, seconds: Math.round(seconds * 10) / 10,
        width: info.streams?.[0]?.width || 0, height: info.streams?.[0]?.height || 0 });
    });
    return { id, status: "ready" };
  } catch (error) {
    return fail(error instanceof Error ? error.message : String(error));
  }
}
