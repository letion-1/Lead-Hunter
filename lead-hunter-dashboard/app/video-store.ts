// The Video studio: Higgsfield-style ads and social videos, made shot by shot.
//
//   1. A project is one video. It starts from a recipe (e.g. "Property tour, 4 shots"), an
//      AI storyboard from a short brief, an ad from the Ads page, or a blank shot.
//   2. Picture first: each shot gets a still (Nano Banana), so the look is right and on
//      brand before any video money is spent. A person can make it again until it fits.
//   3. Animate: the still becomes the first frame of a clip (Seedance 2.5), with the shot's
//      camera move and the project's style from the preset library.
//   4. Finish: the clips are joined in order, captions and music are added, and the video
//      is upscaled if wanted. The result is an MP4 for Ads and, later, social posting.
//
// Music videos: a project with a song (the artist's own track) and face photos. Shots run
// back to back through the song from song_start. Each still is made from the face photos,
// each clip gets its own piece of the song as an audio reference so the lips match the
// vocals (with the still as a reference picture, not an exact first frame), and the finished video plays the original song, not the clips' sound.
//
// Money: every step that calls a paid model first shows its price (quote()). The person
// confirms that exact price; startRun() recomputes it and refuses if anything changed, if
// it is above VIDEO_MAX_SPEND_USD, or if the studio was switched off (VIDEO_STUDIO_ENABLED = 0).
// What OpenRouter really charged is added to spent_usd and logged in video_events.
import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { readCampaign } from "./ads-store";
import { askJson, imageKind } from "./lib/ads-ai";
import { database, now, reviewerName } from "./lib/db";
import { cachedRows } from "./lib/row-cache";
import { diskPath, mediaExists, mediaToDisk, mediaType, readMedia, removeMedia, signedMediaUrl, uploadMedia } from "./lib/files";
import { openJobs, startJob, stopJob, usesWorker } from "./lib/jobs";
import { patiently } from "./lib/retry";
import { setting } from "./lib/settings";
import {
  checkVideo, clipCost, dataUrl, dimensions, makeStill, maxSpend, round, stillCost, stillModelId, submitVideo, takesAudioReference, UPSCALE_FACTOR, UPSCALE_MODEL, upscaleCost, videoModelId,
  videoModels, waitForVideo, type Resolution, type VideoModel,
} from "./lib/video-ai";
import { cleanCaption, shotCaption, timedCaptions } from "./lib/video-captions";
import { cutSong, finish as finishEdit, probe, stitch, type Sound } from "./lib/video-edit";
import { CAMERA, camera, isAspect, LIP_SYNC, MAX_PHOTOS, motionPrompt, openingFromReference, photoLimit, recipe, stillPrompt, STYLES, type Aspect } from "./lib/video-presets";
import { assetsOf, filesOf, forgetAssets, keepGenerations, readAsset, recordGeneration, releaseFiles } from "./video-gallery";
import { editFiles, editOf, editQuote, isEditStep, keepEdit, runEdit, type EditState, type EditStep } from "./video-editor";
import type { Speech } from "./video-voice";
import { upscaleFiles, upscaleOf, upscaleQuote, upscaleVideo, type Upscale } from "./video-upscale";

type Fetch = typeof fetch;
export type AssetState = "none" | "making" | "ready" | "failed";
export type Asset = { file: string; state: AssetState; error: string; cost: number; prompt: string; started: string;
  /** Music videos: where in the song this clip was lip-synced (seconds), or -1. */
  song_at?: number;
  /** A clip the video service was asked (and paid) for but that is not saved here yet, so trying again picks it up. */
  job?: { id: string; key: string; at: string } };
export type Shot = { id: string; beat: string; camera: string; seconds: number; caption: string; still_prompt: string; still: Asset; clip: Asset };
export type VideoSettings = {
  aspect: Aspect; resolution: Resolution; model: string; audio: boolean; style: string;
  sound: Sound; music: string; music_volume: number; captions: boolean; upscale: boolean;
  /** Music videos: the artist's song, its length, where the video starts in it and how much of it to use (0 = to the end). */
  song: string; song_name: string; song_seconds: number; song_start: number; song_length: number;
  /** Optional: the same song with only the voice in it. The lips follow it; the finished video plays the song. */
  vocals: string; vocals_name: string;
  /** A voice from the Voice tab (video-voice.ts), spoken over the finished video. */
  voice: string; voice_name: string; voice_seconds: number;
  /** Only on the voice's own row: what it was made from. */
  speech?: Speech;
  /** Up to MAX_PHOTOS photos (the artist's face, clothes, logos, a car), used for every still and clip. */
  faces: string[];
  /** Send each clip its piece of the song so the lips match the vocals. */
  lipsync: boolean;
  /** Quick create (one picture or one video, Higgsfield style): "image" or "video"; "" for shot-by-shot videos. */
  quick: "" | "image" | "video";
  /** Quick pictures: the picture model; quick videos: start from the first photo; the audio was already cut to length. */
  image_model: string; first_frame: boolean; song_cut: boolean;
};
export type Finish = { state: AssetState; error: string; file: string; cost: number; seconds: number; upscaled: boolean; started: string;
  /** The upscaled copy of this video, or of one of the person's own (video-upscale.ts). */
  up?: Upscale;
  /** The Editing studio (video-editor.ts): the versions of the video being edited. */
  edit?: EditState };
export type Project = {
  id: number; batch: string; title: string; brief: string; source: string; settings: VideoSettings; shots: Shot[]; finish: Finish;
  spent_usd: number; created_at: string; updated_at: string;
};
export type VideoEvent = { id: number; project_id: number; action: string; actor: string; detail: string; cost_usd: number; created_at: string };
export type Action = "stills" | "clips" | "finish" | "upscale" | EditStep;
export type Quote = { action: Action; shots: string[]; lines: { label: string; usd: number }[]; total_usd: number; hash: string; blocker: string | null; note: string };

export const MAX_SHOTS = 30;
const STUCK_MINUTES = 45;
/** A worker tells the queue it is alive every few minutes; after this long without a word it is gone. */
const WORKER_LOST_MINUTES = 12;
const FILE = /^video\/[a-z0-9]{12}\/[a-z0-9-]{1,48}\.(png|jpg|webp|mp4|mp3|m4a|wav)$/;
export const validVideoFile = (file: string) => FILE.test(file);
/** On unless switched off with VIDEO_STUDIO_ENABLED = 0. Every paid step still needs a confirmed price. */
export const studioEnabled = () => (setting("VIDEO_STUDIO_ENABLED") || "1").trim() !== "0";

const blankAsset = (): Asset => ({ file: "", state: "none", error: "", cost: 0, prompt: "", started: "" });
const DEFAULTS: VideoSettings = {
  aspect: "9:16", resolution: "720p", model: "", audio: true, style: "cinematic", sound: "clip", music: "", music_volume: 0.8, captions: true, upscale: false,
  song: "", song_name: "", song_seconds: 0, song_start: 0, song_length: 0, vocals: "", vocals_name: "", voice: "", voice_name: "", voice_seconds: 0, faces: [], lipsync: true,
  quick: "", image_model: "", first_frame: false, song_cut: false,
};
const parse = <T>(value: unknown, fallback: T): T => { try { return (JSON.parse(String(value)) as T) ?? fallback; } catch { return fallback; } };
const text = (value: unknown, max: number) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max);
const stamp = () => Date.now().toString(36);

/** A job that stopped (worker turned off) leaves "making"; after a while it counts as failed. */
function settle<T extends { state: AssetState; error: string; started: string }>(asset: T): T {
  if (asset.state !== "making") return asset;
  const since = new Date(asset.started || 0).getTime();
  return Date.now() - since > STUCK_MINUTES * 60_000 ? { ...asset, state: "failed", error: "The worker stopped before this was finished. Try again." } : asset;
}

function asProject(row: unknown): Project {
  const r = row as Record<string, unknown>;
  const settings = { ...DEFAULTS, ...parse<Partial<VideoSettings>>(r.settings, {}) };
  if (!Array.isArray(settings.faces)) settings.faces = [];
  const shots = parse<Shot[]>(r.shots, []).map(s => ({ ...s, still: settle({ ...blankAsset(), ...s.still }), clip: settle({ ...blankAsset(), ...s.clip }) }));
  const finish = settle({ state: "none", error: "", file: "", cost: 0, seconds: 0, upscaled: false, started: "", ...parse<Partial<Finish>>(r.finish, {}) } as Finish);
  if (finish.up) finish.up = settle(finish.up);
  if (finish.edit) finish.edit = settle(finish.edit);
  return { ...(r as unknown as Project), id: Number(r.id), spent_usd: Number(r.spent_usd) || 0, settings, shots, finish };
}

export async function readProject(id: number): Promise<Project | null> {
  const row = await database().get("SELECT * FROM video_projects WHERE id = ?", [id]);
  return row ? asProject(row) : null;
}
export async function listProjects(limit = 30): Promise<Project[]> {
  return (await database().all("SELECT * FROM video_projects WHERE source NOT LIKE 'voice:%' ORDER BY id DESC LIMIT ?", [limit])).map(asProject);
}
/** For the studio page: the newest videos and, separately, the newest quick items, so many quick ones never push a video off the page. Edits too. */
export async function studioProjects(limit = 30): Promise<Project[]> {
  const rows = await Promise.all(["source NOT LIKE 'quick:%' AND source NOT LIKE 'edit:%' AND source NOT LIKE 'voice:%'", "source LIKE 'quick:%'", "source LIKE 'edit:%'"].map(which =>
    cachedRows("video_projects", "id", { tail: `WHERE ${which} ORDER BY id DESC LIMIT ${Math.trunc(limit)}` })));
  return rows.flat().map(asProject).sort((a, b) => b.id - a.id);
}
/** The videos open in the Editing studio, newest first. */
export async function listEdits(limit = 200): Promise<Project[]> {
  return (await database().all("SELECT * FROM video_projects WHERE source LIKE 'edit:%' ORDER BY id DESC LIMIT ?", [limit])).map(asProject);
}
/** Every project, for filling the gallery. */
export async function allProjects(): Promise<Project[]> {
  return (await database().all("SELECT * FROM video_projects ORDER BY id")).map(asProject);
}
export async function events(id: number): Promise<VideoEvent[]> {
  return (await database().all("SELECT * FROM video_events WHERE project_id = ? ORDER BY id DESC LIMIT 20", [id]))
    .map(r => ({ ...(r as object), cost_usd: Number((r as { cost_usd: unknown }).cost_usd) || 0 }) as VideoEvent);
}
export async function event(id: number, action: "CONFIRMED" | "DONE" | "FAILED", detail: string, cost = 0): Promise<void> {
  await database().run("INSERT INTO video_events (project_id, action, actor, detail, cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [id, action, reviewerName(), detail.slice(0, 500), round(cost), now()]);
}

/** Change a project from fresh data, inside a transaction (jobs and people edit at the same time). */
export async function change(id: number, edit: (project: Project) => void, spent = 0): Promise<Project | null> {
  return database().tx(async db => {
    const row = await db.get(`SELECT * FROM video_projects WHERE id = ?${db.dialect === "postgres" ? " FOR UPDATE" : ""}`, [id]);
    if (!row) return null;
    const project = asProject(row);
    edit(project);
    await db.run("UPDATE video_projects SET title = ?, brief = ?, settings = ?, shots = ?, finish = ?, spent_usd = spent_usd + ?, updated_at = ? WHERE id = ?",
      [project.title, project.brief, JSON.stringify(project.settings), JSON.stringify(project.shots), JSON.stringify(project.finish), round(spent), now(), id]);
    return project;
  });
}

// ------------------------------------------------------------------ creating
function newShot(n: number, beat = "", cameraId = "push_in", seconds = 5, caption = ""): Shot {
  return { id: `s${n}${randomBytes(2).toString("hex")}`, beat: text(beat, 600), camera: camera(cameraId).id, seconds: clampSeconds(seconds), caption: text(caption, 120),
    still_prompt: "", still: blankAsset(), clip: blankAsset() };
}
const clampSeconds = (n: unknown) => Math.min(30, Math.max(3, Math.round(Number(n)) || 5));

export type CreateInput = { title?: string; brief?: string; recipe?: string; aspect?: string; style?: string };

export async function createProject(input: CreateInput, extra: { source?: string; shots?: Shot[] } = {}): Promise<Project> {
  const chosen = recipe(String(input.recipe || ""));
  const settings: VideoSettings = { ...DEFAULTS, faces: [], model: videoModelId(), aspect: isAspect(input.aspect) ? input.aspect : chosen?.aspect || DEFAULTS.aspect,
    style: STYLES.some(s => s.id === input.style) ? String(input.style) : DEFAULTS.style };
  if (chosen?.id === "music_promo") {
    // A music video: the song is the soundtrack, no captions, the party look unless another style was picked.
    Object.assign(settings, { sound: "song", captions: false, song_length: 30, style: input.style && input.style !== DEFAULTS.style ? settings.style : "house_party" });
  }
  const shots = extra.shots || (chosen ? chosen.shots.map((s, n) => newShot(n + 1, s.beat, s.camera, s.seconds, s.caption)) : [newShot(1)]);
  const at = now();
  const row = await database().get<{ id: number }>(`INSERT INTO video_projects (batch, title, brief, source, settings, shots, finish, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?) RETURNING id`,
  [randomBytes(6).toString("hex"), text(input.title, 100) || chosen?.label.replace(/ \(.*\)$/, "") || "New video", text(input.brief, 6000), extra.source || "",
    JSON.stringify(settings), JSON.stringify(shots), at, at]);
  return (await readProject(Number(row?.id))) as Project;
}

/** A video project from an ad on the Ads page: its chosen pictures become the shots' stills. */
export type QuickInput = { kind?: unknown; prompt?: unknown; aspect?: unknown; model?: unknown; image_model?: unknown;
  seconds?: unknown; resolution?: unknown; audio?: unknown; first_frame?: unknown };
/**
 * Quick create, like Higgsfield: one picture or one video from a prompt and up to 10 photos.
 * It is a project with one shot, so prices, the spending limit and the worker work as for
 * every other video. Photos and audio are uploaded to it next (face and song routes).
 */
export async function createQuick(input: QuickInput): Promise<Project> {
  const kind = input.kind === "video" ? "video" : "image";
  const prompt = text(input.prompt, 3000);
  const shot = newShot(1, prompt, "static", clampSeconds(Number(input.seconds) || 5));
  shot.still_prompt = prompt;
  shot.beat = prompt;
  const project = await createProject({ title: `${kind === "video" ? "Video" : "Picture"}: ${prompt.slice(0, 60) || "untitled"}`,
    aspect: isAspect(input.aspect) ? input.aspect : "9:16" }, { source: `quick:${kind}`, shots: [shot] });
  const resolution = (["480p", "720p", "1080p"] as const).find(r => r === input.resolution);
  return await change(project.id, p => {
    Object.assign(p.settings, { quick: kind, sound: "clip", captions: false, first_frame: input.first_frame === true,
      image_model: typeof input.image_model === "string" ? input.image_model.slice(0, 120) : "", audio: input.audio !== false });
    if (typeof input.model === "string" && input.model) p.settings.model = input.model.slice(0, 120);
    if (resolution) p.settings.resolution = resolution;
  }) as Project;
}

export async function fromAd(campaignId: number, adId: string): Promise<Project> {
  const campaign = await readCampaign(campaignId);
  const ad = campaign?.plan?.ads.find(a => a.id === adId);
  if (!campaign || !ad) throw new Error("Ad not found.");
  const pictures = ad.images.filter(i => i.state === "ready" && (i.selected || !ad.images.some(x => x.selected && x.state === "ready"))).slice(0, 4);
  const cameras = ["push_in", "orbit", "pull_out", "tracking"];
  const action = { CONTACT_US: "Get in touch", GET_QUOTE: "Get a quote", SIGN_UP: "Sign up", LEARN_MORE: "Learn more" }[ad.cta] || "Learn more";
  const shots = (pictures.length ? pictures : [null]).map((picture, n) => {
    const last = n > 0 && n === pictures.length - 1;
    const shot = newShot(n + 1, picture?.prompt || ad.angle || ad.headline, cameras[n % cameras.length], 5, last ? action : [ad.headline, ad.description][n] || "");
    if (picture) shot.still_prompt = picture.prompt;
    return shot;
  });
  const project = await createProject({ title: `Video: ${ad.headline || ad.angle}`.slice(0, 100), brief: ad.primary_text, aspect: "1:1" },
    { source: `ad:${campaign.id}:${ad.id}`, shots });
  // Copy the ad's pictures in, so the video keeps working if the campaign is deleted.
  for (const [n, picture] of pictures.entries()) {
    const data = await readMedia(picture.file);
    if (!data) continue;
    const kind = imageKind(data) || "png";
    const file = `video/${project.batch}/${shots[n].id}-still-${stamp()}.${kind}`;
    await saveMedia(file, data);
    await change(project.id, p => { const s = p.shots.find(x => x.id === shots[n].id); if (s) s.still = { ...blankAsset(), file, state: "ready", prompt: picture.prompt }; });
  }
  return (await readProject(project.id)) as Project;
}

export async function saveMedia(file: string, data: Buffer): Promise<void> {
  const disk = diskPath(file);
  await mkdir(path.dirname(disk), { recursive: true });
  await writeFile(disk, data);
  await uploadMedia(file);
}

/** The AI writes the shots (what happens, camera move, length, caption) from the brief. Costs a fraction of a cent. */
export async function storyboard(id: number, http: Fetch = fetch): Promise<Project> {
  const project = await readProject(id);
  if (!project) throw new Error("Video not found.");
  if (!project.brief.trim()) throw new Error("Write a short brief first: what the video is about and who it is for.");
  if (busy(project)) throw new Error("Wait until the current step is finished.");
  const music = Boolean(project.settings.song);
  const length = music ? songLength(project) : 0;
  const raw = music ? await askJson(
    "You are a music video director planning a lip-synced performance video made with AI: one still per shot from the artist's face photos, " +
    "then each still animated while the artist performs that exact part of the song. The brief has the song's lyrics and ideas. " +
    `Plan shots that run back to back and together last exactly ${length} seconds of the song. Each shot 5 to 10 seconds; start a new shot where a new line or section starts. ` +
    "Each shot: the artist performing, ONE setting and ONE framing (wide crowd shot, close-up, low-angle hero, walking shot...), described visually in one or two sentences " +
    "(where, light, what the crowd or the artist does). Vary framing and settings, two or three settings across the video. No text, no weapons. " +
    `Pick the camera move from this list of ids: ${CAMERA.map(c => `${c.id} (${c.label})`).join(", ")}. ` +
    'Captions stay empty. Return ONLY JSON: {"title": string, "shots": [{"beat": string, "camera": id, "seconds": 5-10, "caption": ""}]}',
    { brief: project.brief, song: project.settings.song_name, look: STYLES.find(s => s.id === project.settings.style)?.label, seconds: length,
      starts_at: project.settings.song_start }, http, 120000) : await askJson(
    "You are a commercial director planning a short ad or social video that will be made with an AI image model (one still per shot) " +
    "and an image-to-video model (each still animated into a clip). Plan 2 to 6 shots that tell one clear story: hook first, payoff last. " +
    "Each shot: ONE subject, ONE action, described visually in one or two sentences (what we see, where, light), no brand names, no text in the picture. " +
    `Pick the camera move from this list of ids: ${CAMERA.map(c => `${c.id} (${c.label})`).join(", ")}. ` +
    "Captions are short on-screen lines (max 6 words, may be empty), in the language of the brief. " +
    'Return ONLY JSON: {"title": string, "shots": [{"beat": string, "camera": id, "seconds": 4-10, "caption": string}]}',
    { brief: project.brief, look: STYLES.find(s => s.id === project.settings.style)?.label, format: project.settings.aspect }, http, 90000);
  const planned = (Array.isArray(raw.shots) ? raw.shots as Record<string, unknown>[] : []).slice(0, MAX_SHOTS)
    .map((s, n) => newShot(n + 1, text(s.beat, 600), String(s.camera || ""), Number(s.seconds) || 5, music ? "" : text(s.caption, 120))).filter(s => s.beat);
  if (!planned.length) throw new Error("The AI did not plan usable shots. Try again or write them yourself.");
  if (music) fitToSong(planned, length);
  await keepGenerations([project]);
  const updated = await change(id, p => {
    p.shots = planned;
    if (typeof raw.title === "string" && raw.title.trim() && (!p.title || p.title === "New video")) p.title = text(raw.title, 100);
  });
  await releaseFiles(project.shots.flatMap(s => [s.still.file, s.clip.file]));
  return updated as Project;
}

// ------------------------------------------------------------------ editing
export const busy = (project: Project) => project.finish.state === "making" || project.finish.up?.state === "making" || project.finish.edit?.state === "making" || project.shots.some(s => s.still.state === "making" || s.clip.state === "making");

const STOPPED = "The connection or the worker stopped before this was finished. Try again.";
const STOPPED_CLIP = `${STOPPED} If you change nothing in the shot or the photos, a clip that was already paid for is picked up, not charged again.`;
/**
 * Hosted mode: free a project whose step is no longer being worked on. A step counts as
 * running while its queue job is waiting or its worker is alive. When the job ended without
 * saving its result (connection lost) or the worker went quiet, the step is marked failed
 * at once instead of blocking every button until STUCK_MINUTES have passed.
 */
export async function releaseStopped(project: Project): Promise<Project> {
  if (!usesWorker() || !busy(project)) return project;
  const at = Date.now();
  const assets = [project.finish, ...(project.finish.up ? [project.finish.up] : []), ...(project.finish.edit ? [project.finish.edit] : []), ...project.shots.flatMap(s => [s.still, s.clip])].filter(a => a.state === "making");
  // The queue job is added just after the shots are marked, so a step that only just started is left alone.
  if (assets.some(a => at - new Date(a.started || 0).getTime() < 60_000)) return project;
  const jobs = (await openJobs("video_studio")).filter(job => Number(parse<{ id?: unknown }>(job.payload, {}).id) === project.id);
  const lost = jobs.filter(job => job.status === "running" && at - new Date(job.started_at || 0).getTime() > WORKER_LOST_MINUTES * 60_000);
  if (lost.length < jobs.length) return project;
  for (const job of lost) await stopJob(Number(job.id), "The worker stopped before finishing.");
  const seen = new Set(assets.map(a => a.started));
  const stopped = (a: { state: AssetState; started: string }) => a.state === "making" && seen.has(a.started);
  return (await change(project.id, p => {
    if (stopped(p.finish)) p.finish = { ...p.finish, state: "failed", error: STOPPED };
    if (p.finish.up && stopped(p.finish.up)) p.finish.up = { ...p.finish.up, state: "failed", error: `${STOPPED} An upscale that was already paid for is picked up, not charged again.` };
    if (p.finish.edit && stopped(p.finish.edit)) p.finish.edit = { ...p.finish.edit, state: "failed", error: `${STOPPED} A lip-sync fix that was already sent is picked up, not charged again.` };
    for (const shot of p.shots) {
      if (stopped(shot.still)) shot.still = { ...shot.still, state: "failed", error: STOPPED };
      if (stopped(shot.clip)) shot.clip = { ...shot.clip, state: "failed", error: STOPPED_CLIP };
    }
  })) || project;
}

/** Apply a person's edits: only known fields, within limits. Made pictures and clips stay. */
export function applyEdits(project: Project, edits: Record<string, unknown>): Project {
  const next: Project = structuredClone(project);
  if (typeof edits.title === "string") next.title = text(edits.title, 100) || project.title;
  if (typeof edits.brief === "string") next.brief = String(edits.brief).trim().slice(0, 6000);
  const s = (edits.settings && typeof edits.settings === "object" ? edits.settings : {}) as Record<string, unknown>;
  if (isAspect(s.aspect)) next.settings.aspect = s.aspect;
  if (["480p", "720p", "1080p"].includes(String(s.resolution))) next.settings.resolution = s.resolution as Resolution;
  if (typeof s.model === "string" && /^[a-z0-9._-]+\/[a-z0-9._:-]+$/i.test(s.model)) next.settings.model = s.model;
  if (typeof s.audio === "boolean") next.settings.audio = s.audio;
  if (STYLES.some(x => x.id === s.style)) next.settings.style = String(s.style);
  if (["clip", "music", "both", "none"].includes(String(s.sound))) next.settings.sound = s.sound as Sound;
  if (s.music_volume !== undefined) next.settings.music_volume = Math.min(1, Math.max(0.05, Number(s.music_volume) || 0.8));
  if (typeof s.captions === "boolean") next.settings.captions = s.captions;
  if (typeof s.upscale === "boolean") next.settings.upscale = s.upscale;
  if (s.music === "") next.settings.music = "";
  if (s.voice === "") Object.assign(next.settings, { voice: "", voice_name: "", voice_seconds: 0 });
  if (s.sound === "song") next.settings.sound = "song";
  if (typeof s.lipsync === "boolean") next.settings.lipsync = s.lipsync;
  const maxStart = Math.max(0, next.settings.song_seconds - 4);
  if (s.song_start !== undefined) next.settings.song_start = Math.min(maxStart || 3600, Math.max(0, Math.round(Number(s.song_start) * 10) / 10 || 0));
  if (s.song_length !== undefined) next.settings.song_length = Math.min(3600, Math.max(0, Math.round(Number(s.song_length)) || 0));
  // Faces can only be removed here (uploads add them); keep the ones the project already has.
  if (Array.isArray(s.faces)) next.settings.faces = project.settings.faces.filter(f => (s.faces as unknown[]).includes(f));
  if (s.song === "") Object.assign(next.settings, { song: "", song_name: "", song_seconds: 0, vocals: "", vocals_name: "", sound: next.settings.sound === "song" ? "clip" : next.settings.sound });
  if (s.vocals === "") Object.assign(next.settings, { vocals: "", vocals_name: "" });
  if (Array.isArray(edits.shots)) {
    const shots: Shot[] = [];
    for (const change of (edits.shots as Record<string, unknown>[]).slice(0, MAX_SHOTS)) {
      const existing = project.shots.find(x => x.id === change?.id);
      const shot = existing ? structuredClone(existing) : newShot(project.shots.length + shots.length + 1);
      if (typeof change.beat === "string") shot.beat = text(change.beat, 600);
      if (typeof change.camera === "string") shot.camera = camera(change.camera).id;
      if (change.seconds !== undefined) shot.seconds = clampSeconds(change.seconds);
      if (typeof change.caption === "string") shot.caption = cleanCaption(change.caption);
      if (typeof change.still_prompt === "string") shot.still_prompt = String(change.still_prompt).trim().slice(0, 1500);
      shots.push(shot);
    }
    if (shots.length) next.shots = shots;
  }
  return next;
}

type Outcome = { code: 200; project: Project; note?: string } | { code: number; error: string };
const fail = (code: number, error: string): Outcome => ({ code, error });

export async function saveProject(id: number, edits: Record<string, unknown>): Promise<Outcome> {
  const project = await readProject(id);
  if (!project) return fail(404, "Video not found.");
  if (busy(project) && Array.isArray(edits.shots) && (edits.shots as unknown[]).length !== project.shots.length) return fail(409, "Wait until the current step is finished before adding or removing shots.");
  const next = applyEdits(project, edits);
  const removed = project.shots.filter(s => !next.shots.some(n => n.id === s.id));
  if (removed.length) await keepGenerations([project]);
  const updated = await change(id, p => {
    const fresh = applyEdits(p, edits);
    // Keep what a running job wrote meanwhile: its pictures and clips win over the old copy.
    p.title = fresh.title; p.brief = fresh.brief; p.settings = fresh.settings;
    p.shots = fresh.shots.map(s => ({ ...s, still: p.shots.find(x => x.id === s.id)?.still || s.still, clip: p.shots.find(x => x.id === s.id)?.clip || s.clip }));
  });
  await releaseFiles(removed.flatMap(s => [s.still.file, s.clip.file]));
  const { vocals, voice } = project.settings;
  if (updated && !updated.settings.vocals) await releaseFiles([vocals]);
  if (updated && !updated.settings.voice) await releaseFiles([voice]);
  return { code: 200, project: updated as Project, note: "Saved." };
}

export async function saveMusic(id: number, name: string, data: Buffer): Promise<Outcome> {
  const project = await readProject(id);
  if (!project) return fail(404, "Video not found.");
  const kind = musicKind(data);
  if (!kind) return fail(400, "That is not an MP3, M4A or WAV file.");
  const file = `video/${project.batch}/music-${stamp()}.${kind}`;
  await saveMedia(file, data);
  const old = project.settings.music;
  const updated = await change(id, p => { p.settings.music = file; if (p.settings.sound === "clip" || p.settings.sound === "none") p.settings.sound = "both"; });
  await releaseFiles([old]);
  return { code: 200, project: updated as Project, note: `Music added (${text(name, 60)}). It plays under the clips' own sound; change that under Sound.` };
}

/** A music video's song: the whole track, so each shot can get its own piece of it. */
export async function saveSong(id: number, name: string, data: Buffer, seconds: number): Promise<Outcome> {
  const project = await readProject(id);
  if (!project) return fail(404, "Video not found.");
  if (busy(project)) return fail(409, "Wait until the current step is finished.");
  const kind = musicKind(data);
  if (!kind) return fail(400, "That is not an MP3, M4A or WAV file.");
  const length = seconds > 0 ? seconds : kind === "wav" ? wavSeconds(data) : 0;
  const file = `video/${project.batch}/song-${stamp()}.${kind}`;
  await saveMedia(file, data);
  const { song: old, vocals } = project.settings;
  const updated = await change(id, p => {
    Object.assign(p.settings, { song: file, song_name: text(name.replace(/\.[a-z0-9]+$/i, ""), 80), song_seconds: Math.round(length * 10) / 10, sound: "song", captions: false,
      vocals: "", vocals_name: "" }); // The old song's voice does not fit a new song.
    if (p.settings.quick) Object.assign(p.settings, { song_cut: true, song_start: 0 });
    if (p.settings.song_start >= length && length > 0) p.settings.song_start = 0;
  });
  await releaseFiles([old, vocals]);
  const at = length ? ` (${Math.floor(length / 60)}:${String(Math.round(length % 60)).padStart(2, "0")})` : "";
  return { code: 200, project: updated as Project, note: `Song added${at}. Every shot is lip-synced to its part of it, and the finished video plays it.` };
}

/** The song's voice on its own: clips lip-sync to it, so the beat does not move the mouth. */
export async function saveVocals(id: number, name: string, data: Buffer, seconds: number): Promise<Outcome> {
  const project = await readProject(id);
  if (!project) return fail(404, "Video not found.");
  if (busy(project)) return fail(409, "Wait until the current step is finished.");
  if (!isMusicVideo(project) || project.settings.quick) return fail(409, "Add the full song first, then its vocals.");
  const kind = musicKind(data);
  if (!kind) return fail(400, "That is not an MP3, M4A or WAV file.");
  const length = seconds > 0 ? seconds : kind === "wav" ? wavSeconds(data) : 0;
  const song = project.settings.song_seconds;
  if (length && song && Math.abs(length - song) > VOCALS_SLACK) return fail(400, vocalsMismatch(length, song));
  const file = `video/${project.batch}/vocals-${stamp()}.${kind}`;
  await saveMedia(file, data);
  const old = project.settings.vocals;
  const updated = await change(id, p => { Object.assign(p.settings, { vocals: file, vocals_name: text(name.replace(/\.[a-z0-9]+$/i, ""), 80) }); });
  await releaseFiles([old]);
  return { code: 200, project: updated as Project, note: "Vocals added. New clips follow them, and the finished video still plays the full song." };
}
/** The vocals must line up with the song from the first second, so both last equally long (MP3s differ a little). */
const VOCALS_SLACK = 0.3;
const vocalsMismatch = (vocals: number, song: number) => `The vocals last ${vocals.toFixed(1)} s and the song ${song.toFixed(1)} s. ` +
  "Use vocals made from exactly the same song file, so the lips stay in time.";

/** Connector: a quick video's audio is a whole song; each run cuts its piece from `start` on the worker. */
export async function setQuickAudioStart(id: number, start: number): Promise<void> {
  await change(id, p => { if (p.settings.quick) Object.assign(p.settings, { song_cut: false, song_start: Math.max(0, Number(start) || 0) }); });
}

/** A photo of the artist's face, for every still and clip of a music video. */
export async function saveFace(id: number, data: Buffer): Promise<Outcome> {
  const project = await readProject(id);
  if (!project) return fail(404, "Video not found.");
  const kind = imageKind(data);
  if (!kind) return fail(400, "That is not a PNG, JPG or WebP photo.");
  if (project.settings.faces.length >= MAX_PHOTOS) return fail(409, `Up to ${MAX_PHOTOS} photos. Remove one first.`);
  const file = `video/${project.batch}/face-${stamp()}${randomBytes(2).toString("hex")}.${kind}`;
  await saveMedia(file, data);
  const updated = await change(id, p => { p.settings.faces = [...p.settings.faces, file].slice(0, MAX_PHOTOS); });
  return { code: 200, project: updated as Project, note: "Photo added. New pictures and clips use it." };
}

/** The user's own picture for one shot, instead of a generated one. A clip made earlier stays until the shot is animated again. */
export async function saveShotPicture(id: number, shotId: string, data: Buffer): Promise<Outcome> {
  const project = await readProject(id);
  if (!project) return fail(404, "Video not found.");
  const index = project.shots.findIndex(s => s.id === shotId);
  if (index < 0) return fail(404, "That shot was not found. Save the video first.");
  if (busy(project)) return fail(409, "Wait until the current step is finished before changing a picture.");
  const kind = imageKind(data);
  if (!kind) return fail(400, "That is not a PNG, JPG or WebP picture.");
  const file = `video/${project.batch}/${shotId}-still-${stamp()}${randomBytes(2).toString("hex")}.${kind}`;
  await saveMedia(file, data);
  await keepGenerations([project]);
  const updated = await change(id, p => {
    const shot = p.shots.find(s => s.id === shotId);
    if (shot) shot.still = { ...blankAsset(), file, state: "ready" };
  });
  return { code: 200, project: updated as Project, note: `Your picture is in shot ${index + 1}. Animate the shot to use it.` };
}

/** The length of a WAV file in seconds, from its header (0 when it cannot be read). */
export function wavSeconds(data: Buffer): number {
  if (data.subarray(0, 4).toString("ascii") !== "RIFF" || data.subarray(8, 12).toString("ascii") !== "WAVE") return 0;
  let at = 12;
  let rate = 0;
  while (at + 8 <= data.length) {
    const id = data.subarray(at, at + 4).toString("ascii");
    const size = data.readUInt32LE(at + 4);
    if (id === "fmt " && at + 16 <= data.length) rate = data.readUInt32LE(at + 16);
    if (id === "data") return rate ? Math.min(size, data.length - at - 8) / rate : 0;
    at += 8 + size + (size % 2);
  }
  return 0;
}

// ------------------------------------------------------------------ music videos
export const isMusicVideo = (project: Project) => Boolean(project.settings.song);
/** How many seconds of the song the video uses. */
export function songLength(project: Project): number {
  const set = project.settings;
  const rest = Math.max(0, set.song_seconds - set.song_start);
  return Math.round(set.song_length > 0 ? (rest ? Math.min(set.song_length, rest) : set.song_length) : rest || 30);
}
/** Where each shot starts in the song: the shots run back to back from song_start. */
export function songSpans(project: Project): { start: number; end: number }[] {
  let at = project.settings.song_start;
  return project.shots.map(s => { const span = { start: at, end: at + s.seconds }; at += s.seconds; return span; });
}
/** Make planned shots last exactly as long as the song piece: 4 to 10 s each, up to 15 s when nothing else fits. */
export function fitToSong(shots: Shot[], length: number): void {
  if (!shots.length || length <= 0) return;
  const total = () => shots.reduce((n, s) => n + s.seconds, 0);
  for (const shot of shots) shot.seconds = Math.min(10, Math.max(4, shot.seconds));
  while (shots.length > 1 && shots.length * 4 > length) shots.pop();
  // Too short: add shots (copies of the last one) while at least 4 s are missing...
  while (length - total() >= 4 && shots.length < MAX_SHOTS) {
    const last = shots[shots.length - 1];
    const missing = length - total();
    shots.push(newShot(shots.length + 1, last.beat, last.camera, missing >= 14 ? 10 : missing <= 10 ? missing : missing - 4));
  }
  // ...then spread what is left over the shots with room.
  for (const limit of [10, 15]) for (let n = shots.length - 1; n >= 0 && total() < length; n--) shots[n].seconds += Math.min(limit - shots[n].seconds, length - total());
  // Too long: drop shots from the end, then shorten the last ones.
  while (shots.length > 1 && total() - shots[shots.length - 1].seconds >= length) shots.pop();
  for (let n = shots.length - 1; n >= 0 && total() > length; n--) shots[n].seconds -= Math.min(shots[n].seconds - 4, total() - length);
}

/** mp3, m4a or wav from the file's first bytes. */
export function musicKind(data: Buffer): "mp3" | "m4a" | "wav" | "" {
  if (data.subarray(0, 3).toString("ascii") === "ID3" || (data[0] === 0xff && (data[1] & 0xe0) === 0xe0)) return "mp3";
  if (data.subarray(4, 8).toString("ascii") === "ftyp") return "m4a";
  if (data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WAVE") return "wav";
  return "";
}

/** Delete a project. `keep`: what it made stays in the gallery (with the photos and song needed to make it again). */
export async function removeProject(id: number, keep = false): Promise<Outcome> {
  const project = await readProject(id);
  if (!project) return fail(404, "Video not found.");
  if (busy(project)) return fail(409, "Wait until the current step is finished.");
  const files = filesOf(project);
  if (keep) { await keepGenerations([project]); await keepEdit(project); }
  else {
    const made = await assetsOf(id);
    files.push(...made.flatMap(a => [a.file, ...a.details.photos, a.details.sound]));
    // Something from here that another video uses now stays in the gallery.
    const others = (await allProjects()).filter(p => p.id !== id).flatMap(filesOf);
    await forgetAssets(made.filter(a => !others.includes(a.file)).map(a => a.id));
  }
  await database().run("DELETE FROM video_projects WHERE id = ?", [id]);
  await releaseFiles(files);
  return { code: 200, project };
}

// ------------------------------------------------------------------ gallery
/** Put a picture or clip from the gallery into a shot, free. What was in the shot stays in the gallery. */
export async function putInShot(assetId: number, id: number, shotId: string): Promise<Outcome> {
  const [asset, project] = await Promise.all([readAsset(assetId), readProject(id)]);
  if (!asset) return fail(404, "This is no longer in the gallery.");
  if (!project || project.settings.quick) return fail(404, "Video not found.");
  if (asset.kind === "video") return fail(409, "A finished video cannot go into a shot.");
  const index = project.shots.findIndex(s => s.id === shotId);
  if (index < 0) return fail(404, "That shot was not found.");
  if (busy(project)) return fail(409, "Wait until the current step is finished before changing a shot.");
  const shot = project.shots[index];
  const { seconds } = asset.details;
  if (asset.kind === "clip" && seconds !== shot.seconds) return fail(409, `This clip lasts ${seconds} s and shot ${index + 1} lasts ${shot.seconds} s. Set the shot to ${seconds} s first.`);
  if (!(await mediaExists(asset.file))) return fail(410, "This file was not kept, so it cannot be used.");
  await keepGenerations([project]);
  const old = asset.kind === "picture" ? shot.still.file : shot.clip.file;
  const updated = await change(id, p => {
    const target = p.shots.find(s => s.id === shotId);
    if (!target) return;
    const fresh: Asset = { ...blankAsset(), file: asset.file, state: "ready", prompt: asset.prompt };
    if (asset.kind === "clip") target.clip = { ...fresh, song_at: asset.details.song_at };
    else {
      target.still = fresh;
      if (target.clip.state === "ready" && old !== asset.file) target.clip = { ...target.clip, error: "Made from an older picture. Animate again to match." };
    }
  });
  await releaseFiles([old]);
  return { code: 200, project: updated as Project, note: `The ${asset.kind} is in shot ${index + 1} of "${project.title}".` };
}

/** Delete something from the gallery for good. */
export async function deleteGeneration(assetId: number): Promise<{ code: number; error?: string }> {
  const asset = await readAsset(assetId);
  if (!asset) return { code: 200 };
  // Shot-by-shot videos first: a quick item another video uses is not deleted.
  const projects = (await allProjects()).sort((a, b) => Number(Boolean(a.settings.quick)) - Number(Boolean(b.settings.quick)));
  for (const project of projects) {
    const shot = project.shots.findIndex(s => s.still.file === asset.file || s.clip.file === asset.file);
    const finished = project.finish.file === asset.file || project.finish.up?.file === asset.file;
    if (shot < 0 && !finished) continue;
    if (project.settings.quick) {
      const gone = await removeProject(project.id);
      return "error" in gone ? gone : { code: 200 };
    }
    if (shot >= 0) return { code: 409, error: `This is in use: shot ${shot + 1} of "${project.title}". Put something else in that shot first, or delete that video.` };
    if (project.finish.state === "making" || project.finish.up?.state === "making") return { code: 409, error: "Wait until the current step is finished." };
    await change(project.id, p => {
      if (p.finish.up?.file === asset.file) p.finish.up = { ...p.finish.up, state: "none", file: "", note: "", error: "" };
      if (p.finish.file === asset.file) p.finish = { ...p.finish, state: "none", file: "", error: "", seconds: 0, upscaled: false };
    });
  }
  await forgetAssets([asset.id]);
  await releaseFiles([asset.file, ...asset.details.photos, asset.details.sound]);
  return { code: 200 };
}

// ------------------------------------------------------------------ prices
const modelFor = (models: VideoModel[], id: string) => models.find(m => m.id === id);
const shotStill = (project: Project, shot: Shot) => project.settings.quick ? withReferences(shot.still_prompt, project)
  : shot.still_prompt.trim() || stillPrompt(shot.beat, project.settings.style, project.settings.aspect);

/**
 * Does a clip start from its picture as an exact first frame? The video models take either a
 * first frame or references, never both, so a lip-synced clip (the song is a reference) and a
 * quick video with more than one photo send every picture as a reference instead.
 */
const usesFirstFrame = (project: Project) => !lipSync(project) && (project.settings.quick ? project.settings.first_frame && project.settings.faces.length <= 1 : true);

/** The @image numbers a quick prompt uses (@image1 = the first photo). */
export const mentionedImages = (prompt: string) => [...new Set([...prompt.matchAll(/@image(\d+)/gi)].map(m => Number(m[1])))];
/**
 * Quick create: "@image2" in a prompt points at the second photo. The models get the photos
 * in order, so each mention becomes words they understand. A video started from the first
 * photo gets that photo as its first frame, and the other photos become references 1, 2, ...
 */
export function withReferences(prompt: string, project: Project): string {
  const set = project.settings;
  const fromFrame = set.quick === "video" && set.first_frame && usesFirstFrame(project);
  return prompt.replace(/@image(\d+)/gi, (_, n: string) => {
    const index = Number(n);
    if (fromFrame && index === 1) return "the first frame";
    const reference = fromFrame ? index - 1 : index;
    return set.quick === "image" ? `the person or thing in attached image ${reference}` : `the person or thing in reference image ${reference}`;
  }).trim();
}
/** The voice-over of a finished video. A music video plays its song instead. */
const voiceOver = (project: Project) => project.settings.sound === "song" ? "" : project.settings.voice;
const lipSync = (project: Project) => isMusicVideo(project) && project.settings.lipsync;
/** Told to the model when the opening picture goes in as reference image 1. */
const opening = (project: Project) => usesFirstFrame(project) ? "" : !project.settings.quick ? openingFromReference(project.settings.faces.length)
  : project.settings.first_frame && project.settings.faces.length ? openingFromReference(0) : "";
const shotMotion = (project: Project, shot: Shot) => `${opening(project)}${project.settings.quick ? withReferences(shot.beat, project) : motionPrompt(shot.beat, shot.camera, project.settings.style)}${lipSync(project) ? ` ${LIP_SYNC}` : ""}`;
/** Quick videos are made straight from the prompt and photos, without a picture step. */
const needsStill = (project: Project) => project.settings.quick !== "video";

/** Which shots an action is for: the ones asked for, else every shot that still needs it. */
function targets(project: Project, action: Action, wanted: string[]): Shot[] {
  if (action === "finish") return project.shots;
  const asked = wanted.length ? project.shots.filter(s => wanted.includes(s.id)) : [];
  if (asked.length) return asked;
  return project.shots.filter(s => action === "stills" ? s.still.state !== "ready" : s.clip.state !== "ready");
}

/** Says before paying when a model cannot use every photo. `extra`: pictures sent besides the photos (the shot's own). */
function photoCheck(model: string, label: string, photos: number, extra: number): { blocker: string | null; note: string } {
  const limit = photoLimit(model);
  const most = limit?.most === undefined ? Infinity : limit.most - extra;
  if (photos > most) return { blocker: `${label} takes up to ${most} photos and this has ${photos}. Remove ${photos - most}, or pick another model.`, note: "" };
  if (limit?.good && photos > limit.good) return { blocker: null, note: `This has ${photos} photos, but Nano Banana (Gemini 2.5) follows only about ${limit.good} well, ` +
    "so details like logos can go missing. Nano Banana 3 takes up to 14 for about the same price: type google/gemini-nano-banana-3 as the still picture model in Settings > Video studio, or pick it in quick create." };
  if (!limit && photos > 4) return { blocker: null, note: `It is not known how many photos ${model} takes, so it may not use all ${photos}.` };
  return { blocker: null, note: "" };
}

/** The price of a step, line by line, and anything that stops it. */
export async function quote(project: Project, action: Action, wanted: string[] = [], http: Fetch = fetch): Promise<Quote> {
  if (action === "upscale") return upscaleQuote(project, wanted[0] || "", http);
  if (isEditStep(action)) return editQuote(project, action, wanted);
  const { models, upscale } = await videoModels(http);
  const shots = targets(project, action, wanted);
  const lines: Quote["lines"] = [];
  let blocker: string | null = null;
  let note = "";
  const set = project.settings;
  const model = modelFor(models, set.model || videoModelId());
  if (!studioEnabled()) blocker = "The Video studio is switched off. Turn it on in Settings > Video studio (clear 'Video studio on' or set it to 1).";
  else if (!setting("OPENROUTER_API_KEY")) blocker = "Add the OpenRouter key in Settings > AI.";
  else if (busy(project)) blocker = "Wait until the current step is finished.";
  else if (!shots.length) blocker = action === "stills" ? "Every shot has a picture. Pick a shot to make its picture again." : "Every shot has a clip. Pick a shot to make it again.";

  if (set.quick) {
    const missing = mentionedImages(project.shots[0]?.beat || "").find(n => n < 1 || n > set.faces.length);
    if (missing !== undefined) blocker ||= `The prompt mentions @image${missing}, but there ${set.faces.length === 1 ? "is 1 photo" : `are ${set.faces.length} photos`}.`;
  }
  if (action === "stills") {
    for (const shot of shots) {
      if (!shot.beat.trim() && !shot.still_prompt.trim()) blocker ||= `Describe shot ${project.shots.indexOf(shot) + 1} first.`;
      lines.push({ label: `Picture for shot ${project.shots.indexOf(shot) + 1}`, usd: stillCost() });
    }
    if (isMusicVideo(project) && !project.settings.quick && !project.settings.faces.length) blocker ||= "Add at least one photo of your face first, so every picture shows you.";
    note = "Pictures are cheap: make them again until each one looks right, before animating.";
    const photos = photoCheck(set.image_model || stillModelId(), "The picture model", set.faces.length, 0);
    blocker ||= photos.blocker;
    if (photos.note) note = `${photos.note} ${note}`;
  } else if (action === "clips") {
    if (!model) blocker ||= `The video model ${set.model || videoModelId()} is not available on OpenRouter.`;
    for (const shot of shots) {
      const n = project.shots.indexOf(shot) + 1;
      if (needsStill(project) && shot.still.state !== "ready") blocker ||= `Shot ${n} needs its picture first.`;
      if (project.settings.quick === "video" && project.settings.first_frame && !project.settings.faces.length) blocker ||= "Add the photo the video starts from.";
      if (model && (shot.seconds < model.min || shot.seconds > model.max)) blocker ||= `Shot ${n} is ${shot.seconds} s; ${model.label} makes ${model.min} to ${model.max} s.`;
      if (model && !model.resolutions.includes(set.resolution)) blocker ||= `${model.label} does not make ${set.resolution}. Pick ${model.resolutions.join(" or ")}.`;
      const usd = model ? clipCost(model, { seconds: shot.seconds, resolution: set.resolution, aspect: set.aspect, audio: set.audio && model.audio }) : null;
      if (usd === null) blocker ||= "The price of this video model is not known, so nothing is made. Pick another model.";
      lines.push({ label: `Clip for shot ${n}: ${shot.seconds} s, ${set.resolution}${set.audio && model?.audio ? ", with sound" : ""}`, usd: usd ?? 0 });
    }
    if (lipSync(project)) {
      if (model && !takesAudioReference(model.id)) blocker ||= `${model.label} cannot follow a song. Pick HappyWan or a Seedance model, or switch lip sync off.`;
      const spans = songSpans(project);
      const over = shots.find(s => project.settings.song_seconds > 0 && spans[project.shots.indexOf(s)].end > project.settings.song_seconds + 0.5);
      if (over) blocker ||= `Shot ${project.shots.indexOf(over) + 1} runs past the end of the song. Make the shots shorter or start earlier in the song.`;
    }
    if (project.settings.quick) note = lipSync(project) ? "Lip-synced to your audio. Videos take 1 to 5 minutes." : "Videos take 1 to 5 minutes.";
    else note = lipSync(project) ? "Each clip gets its own part of the song and is lip-synced to it. Clips take 1 to 5 minutes each and are made at the same time."
      : "Clips take 1 to 5 minutes each and are made at the same time.";
    // The photos only go along when the clip does not start from an exact first frame.
    if (model && !usesFirstFrame(project)) {
      const photos = photoCheck(model.id, model.label, set.faces.length, needsStill(project) ? 1 : 0);
      blocker ||= photos.blocker;
      if (photos.note) note = `${photos.note} ${note}`;
    }
  } else {
    const missing = project.shots.findIndex(s => s.clip.state !== "ready");
    if (missing >= 0) blocker ||= `Shot ${missing + 1} needs its clip first.`;
    if ((set.sound === "music") && !set.music) blocker ||= "Add a music track, or choose the clips' own sound.";
    if (set.sound === "song" && !set.song) blocker ||= "Add the song first, or choose another sound.";
    if (lipSync(project)) {
      const spans = songSpans(project);
      const moved = project.shots.findIndex((s, n) => typeof s.clip.song_at === "number" && s.clip.song_at >= 0 && Math.abs(s.clip.song_at - spans[n].start) > 0.05);
      if (moved >= 0) blocker ||= `Shot ${moved + 1} was lip-synced to another part of the song (the shots moved or changed length). Animate it again.`;
    }
    const seconds = project.shots.reduce((sum, s) => sum + s.seconds, 0);
    const captioned = set.captions ? project.shots.filter(s => shotCaption(s, isMusicVideo(project))) : [];
    lines.push({ label: `Join ${project.shots.length} clips${captioned.length ? ", captions" : ""}${set.music && set.sound !== "clip" ? ", music" : ""}${voiceOver(project) ? ", voice-over" : ""} (on your computer, free)`, usd: 0 });
    if (set.upscale) {
      const { width, height } = dimensions(set.resolution, set.aspect);
      const usd = upscaleCost(upscale, width, height, seconds);
      if (usd === null) blocker ||= "The upscaling price is not known. Turn upscaling off.";
      lines.push({ label: `Upscale ${UPSCALE_FACTOR}x to ${width * UPSCALE_FACTOR}x${height * UPSCALE_FACTOR} (${seconds} s)`, usd: usd ?? 0 });
    }
    note = "Joining happens on your PC worker, so it needs ffmpeg there.";
    if (voiceOver(project) && set.voice_seconds > seconds + 0.3) note = `The voice-over lasts ${set.voice_seconds} s but the video ${seconds} s, so its end is cut off. Make the shots longer or the text shorter. ${note}`;
    if (set.captions && captioned.length < project.shots.length) {
      const empty = project.shots.flatMap((s, n) => captioned.includes(s) ? [] : [n + 1]);
      note = `${captioned.length ? `No words will show on shot ${empty.join(", ")}: the caption box is empty.` : "No captions will show: the caption box of every shot is empty."} ${note}`;
    }
  }
  const total = round(lines.reduce((sum, l) => sum + l.usd, 0));
  if (total > maxSpend()) blocker ||= `This costs $${total.toFixed(2)}, more than your limit of $${maxSpend().toFixed(2)} per click (Settings > Video studio). Do fewer shots at once.`;
  const hash = createHash("sha256").update(JSON.stringify(["video-v1", project.id, action, shots.map(s => [s.id, s.seconds, action === "stills" ? shotStill(project, s) : shotMotion(project, s), s.still.file]),
    action === "finish" ? [set.captions, set.sound, set.music, voiceOver(project), set.upscale, project.shots.map(s => [shotCaption(s, isMusicVideo(project)), s.clip.file])] : [set.model, set.resolution, set.aspect, set.audio],
    [set.song, set.vocals, set.song_start, set.faces, set.lipsync, songSpans(project), set.image_model, set.first_frame], lines, total])).digest("hex");
  return { action, shots: shots.map(s => s.id), lines, total_usd: total, hash, blocker, note };
}

// ------------------------------------------------------------------ running
/** Start a step after a person confirmed its exact price. */
export async function startRun(id: number, action: Action, wanted: string[], expected: string, http: Fetch = fetch): Promise<Outcome> {
  const project = await readProject(id);
  if (!project) return fail(404, "Video not found.");
  const q = await quote(project, action, wanted, http);
  if (q.blocker) return fail(409, q.blocker);
  if (q.hash !== expected) return fail(409, "The price or the shots changed since you looked. Check the new price and confirm again.");
  const started = now();
  await keepGenerations([project]); // What this step replaces stays in the gallery.
  await change(id, p => {
    if (action === "finish") { p.finish = { ...p.finish, state: "making", error: "", started }; return; }
    if (action === "upscale") { p.finish.up = { ...upscaleOf(p), state: "making", error: "", started }; return; }
    if (isEditStep(action)) { p.finish.edit = { ...editOf(p), state: "making", error: "", note: "", started }; return; }
    for (const shot of p.shots) {
      if (!q.shots.includes(shot.id)) continue;
      if (action === "stills") shot.still = { ...shot.still, state: "making", error: "", started, prompt: shotStill(p, shot) };
      else shot.clip = { ...shot.clip, state: "making", error: "", started, prompt: shotMotion(p, shot) };
    }
  });
  await event(id, "CONFIRMED", `${action}: ${q.lines.map(l => l.label).join("; ")} = $${q.total_usd.toFixed(2)}`, 0);
  await startJob("video_studio", { id, action, shots: q.shots, quoted: q.total_usd, started });
  return { code: 200, project: (await readProject(id)) as Project, note: isEditStep(action) ? "Working on it. The new version appears here by itself." : action === "upscale" ? "Upscaling. It appears here in a few minutes." : action === "finish" ? "Putting the video together. It appears here in a few minutes."
    : action === "stills" ? "Making the pictures. They appear here in a minute." : "Animating. Clips take 1 to 5 minutes each; this page updates by itself." };
}

/** The job (worker when hosted, background locally). */
export async function runVideoJob(input: Record<string, unknown>, deps: { http?: Fetch; every?: number; link?: MediaLink } = {}): Promise<unknown> {
  const http = deps.http || fetch;
  const id = Number(input.id);
  const action = String(input.action) as Action;
  const wanted = Array.isArray(input.shots) ? input.shots.map(String) : [];
  const project = await readProject(id);
  if (!project) throw new Error("Video not found.");
  // A step that was started again meanwhile, or that an earlier job finished after all, is not made (and paid) twice.
  const current = (asset: { state: AssetState; started: string }) => !input.started || (asset.state === "making" && asset.started === input.started);
  const shots = project.shots.filter(s => wanted.includes(s.id));
  if (action === "stills") await Promise.all(shots.filter(s => current(s.still)).map(s => makeShotStill(project, s, http)));
  else if (action === "clips") await Promise.all(shots.filter(s => current(s.clip)).map(s => makeShotClip(project, s, http, deps.every, deps.link)));
  else if (action === "finish") await finishProject(project, http, deps.every);
  else if (action === "upscale") { if (current(upscaleOf(project))) await upscaleVideo(project, wanted[0] === "own" ? "own" : "final", http, deps.every); }
  else if (isEditStep(action)) { if (current(editOf(project))) await runEdit(project, action, wanted, http, deps.every, deps.link); }
  else throw new Error("Unknown video step.");
  const after = await readProject(id);
  return { id, action, spent_usd: after?.spent_usd ?? 0 };
}

/** Save a shot's result; keeps trying for a few minutes when the connection is gone. */
const record = (project: Project, shotId: string, kind: "still" | "clip", result: Partial<Asset>, cost: number, label: string) => patiently(async () => {
  const id = project.id;
  // In the gallery first, with the settings it was made with.
  const made = project.shots.find(s => s.id === shotId);
  if (made && result.state === "ready") await recordGeneration(project, made, kind, { ...made[kind], ...result });
  // Saved by an earlier try whose answer got lost: do not count its cost twice.
  if (result.file && (await readProject(id))?.shots.find(s => s.id === shotId)?.[kind].file === result.file) return;
  await change(id, p => {
    const shot = p.shots.find(s => s.id === shotId);
    if (!shot) return;
    shot[kind] = { ...shot[kind], ...result };
    // A new picture makes the old clip out of date: it no longer starts from this picture.
    if (kind === "still" && result.state === "ready" && shot.clip.state === "ready") shot.clip = { ...shot.clip, error: "Made from an older picture. Animate again to match." };
  }, cost);
  await event(id, result.state === "ready" ? "DONE" : "FAILED", `${label}${result.error ? `: ${result.error}` : ""}`, cost);
});

/** The project's face photos as data URLs (none for ordinary videos). */
async function faceImages(project: Project): Promise<string[]> {
  if (!isMusicVideo(project) && !project.settings.faces.length) return [];
  const out: string[] = [];
  for (const file of project.settings.faces.slice(0, MAX_PHOTOS)) {
    const data = validVideoFile(file) ? await readMedia(file) : null;
    if (data) out.push(dataUrl(data, mediaType(file)));
  }
  return out;
}

async function makeShotStill(project: Project, shot: Shot, http: Fetch): Promise<void> {
  const n = project.shots.indexOf(shot) + 1;
  try {
    const prompt = shot.still.prompt || shotStill(project, shot);
    const data = await makeStill(prompt, project.settings.aspect, http, await faceImages(project), project.settings.image_model);
    const file = `video/${project.batch}/${shot.id}-still-${stamp()}.${imageKind(data) || "png"}`;
    await patiently(() => saveMedia(file, data));
    await record(project, shot.id, "still", { file, state: "ready", error: "", prompt, cost: stillCost() }, stillCost(), `Picture for shot ${n}`);
  } catch (error) {
    await record(project, shot.id, "still", { state: "failed", error: message(error, "The picture could not be made.") }, 0, `Picture for shot ${n}`);
  }
}

export type MediaLink = (file: string, seconds?: number) => Promise<string | null>;
/**
 * The shot's piece of the song as a private link that stops working after an hour: the video
 * service fetches sound itself and takes no uploads. `temporary` is the piece to delete
 * from storage once the clip is made.
 */
async function songLink(project: Project, shot: Shot, songAt: number, link: MediaLink): Promise<{ url: string; temporary: string }> {
  const set = project.settings;
  let file = set.vocals || set.song;
  let temporary = "";
  if (!set.song_cut) {
    file = temporary = `video/${project.batch}/${shot.id}-voice-${stamp()}.wav`;
    await saveMedia(file, await cutSong(diskPath(set.vocals || set.song), songAt, shot.seconds));
  }
  const url = await link(file, 3600);
  if (url) return { url, temporary };
  if (temporary) await removeMedia(temporary);
  throw new Error("The song could not be shared with the video service. Lip sync needs the online workspace (Supabase storage). Nothing was charged.");
}

/**
 * A clip of this exact shot that was paid for earlier but never saved here (the worker or
 * the connection stopped): its id at the video service, or "" when a new one is needed.
 */
async function paidClip(shot: Shot, key: string, http: Fetch): Promise<string> {
  const job = shot.clip.job;
  if (!job || job.key !== key || Date.now() - new Date(job.at).getTime() > 24 * 3600_000) return "";
  try {
    const { status } = await checkVideo(job.id, http);
    return ["failed", "cancelled", "expired"].includes(status) ? "" : job.id;
  } catch (error) {
    if (/answered (404|410)/.test(message(error, ""))) return "";
    throw new Error("The video service could not be reached to pick up the clip that was already paid for. Nothing new was charged. Try again in a minute.");
  }
}

async function makeShotClip(project: Project, shot: Shot, http: Fetch, every?: number, link: MediaLink = signedMediaUrl): Promise<void> {
  const n = project.shots.indexOf(shot) + 1;
  const set = project.settings;
  let temporary = "";
  try {
    const faces = await faceImages(project);
    let firstFrame: string | undefined;
    let images = faces;
    if (needsStill(project)) {
      const still = validVideoFile(shot.still.file) ? await readMedia(shot.still.file) : null;
      if (!still) throw new Error("The shot's picture is missing. Make it again.");
      const picture = dataUrl(still, mediaType(shot.still.file));
      if (usesFirstFrame(project)) { firstFrame = picture; images = []; } else images = [picture, ...faces];
    } else if (set.first_frame) {
      if (!faces.length) throw new Error("The photo the video starts from is missing. Add it again.");
      if (usesFirstFrame(project)) { firstFrame = faces[0]; images = []; }
    }
    const { models } = await videoModels(http);
    const model = modelFor(models, set.model || videoModelId());
    const prompt = shot.clip.prompt || shotMotion(project, shot);
    const audio = set.audio && (model?.audio ?? true);
    let song: string | undefined;
    const songAt = lipSync(project) ? songSpans(project)[project.shots.indexOf(shot)].start : -1;
    const key = createHash("sha256").update(JSON.stringify([set.model || videoModelId(), prompt, shot.seconds, set.resolution, set.aspect, audio,
      shot.still.file, set.faces, set.first_frame, songAt, songAt < 0 ? "" : [set.song, set.vocals]])).digest("hex");
    let job = await paidClip(shot, key, http);
    if (!job && lipSync(project)) {
      if (!validVideoFile(set.song) || !(await mediaToDisk(set.song))) throw new Error("The song is missing. Add it again.");
      if (set.vocals) {
        if (!validVideoFile(set.vocals) || !(await mediaToDisk(set.vocals))) throw new Error("The vocals file is missing. Add it again, or remove it.");
        // The online dashboard cannot measure an MP3, so it is checked here, before anything is paid.
        const [voice, whole] = await Promise.all([probe(diskPath(set.vocals)), probe(diskPath(set.song))]);
        if (Math.abs(voice.duration - whole.duration) > VOCALS_SLACK) throw new Error(`${vocalsMismatch(voice.duration, whole.duration)} Nothing was charged.`);
      }
      ({ url: song, temporary } = await songLink(project, shot, songAt, link));
    }
    if (!job) {
      const id = job = await submitVideo({ model: set.model || videoModelId(), prompt, seconds: shot.seconds,
        resolution: set.resolution, aspect: set.aspect, audio, firstFrame, images, song }, http);
      // Remember it at once: from here on the clip is paid for, whatever happens to this worker.
      await patiently(() => change(project.id, p => {
        const own = p.shots.find(s => s.id === shot.id);
        if (own) own.clip = { ...own.clip, job: { id, key, at: now() } };
      })).catch(() => undefined);
    }
    const { data, cost } = await waitForVideo(job, http, { every });
    const file = `video/${project.batch}/${shot.id}-clip-${stamp()}.mp4`;
    await patiently(() => saveMedia(file, data));
    const charged = cost ?? (model ? clipCost(model, { seconds: shot.seconds, resolution: set.resolution, aspect: set.aspect, audio: set.audio }) ?? 0 : 0);
    await record(project, shot.id, "clip", { file, state: "ready", error: "", prompt, cost: charged, song_at: songAt, job: undefined }, charged, `Clip for shot ${n}`);
  } catch (error) {
    const reason = message(error, "The clip could not be made.");
    // A finished clip the service no longer hands out cannot be picked up again.
    const gone = /could not be downloaded \((404|410)\)|did not return an MP4/.test(reason) ? { job: undefined } : {};
    await record(project, shot.id, "clip", { state: "failed", error: reason, ...gone }, 0, `Clip for shot ${n}`);
  } finally {
    if (temporary) await removeMedia(temporary);
  }
}

async function finishProject(project: Project, http: Fetch, every?: number): Promise<void> {
  const set = project.settings;
  let spent = 0;
  try {
    for (const shot of project.shots) {
      if (!validVideoFile(shot.clip.file) || !(await mediaToDisk(shot.clip.file))) throw new Error(`The clip of shot ${project.shots.indexOf(shot) + 1} is missing. Make it again.`);
    }
    const size = dimensions(set.resolution, set.aspect);
    const cut = `video/${project.batch}/cut-${stamp()}.mp4`;
    await mkdir(path.dirname(diskPath(cut)), { recursive: true });
    const spans = await stitch(project.shots.map(s => diskPath(s.clip.file)), diskPath(cut), size,
      set.sound === "song" ? project.shots.map(s => s.seconds) : undefined);
    let source = cut;
    if (set.upscale) {
      await uploadMedia(cut);
      const link = await signedMediaUrl(cut);
      const bytes = link ? null : await readMedia(cut);
      if (!link && bytes && bytes.length > 40 * 1024 * 1024) throw new Error("The video is too large to upscale from this computer. Turn upscaling off or use shorter shots.");
      const job = await submitVideo({ model: UPSCALE_MODEL, video: link || dataUrl(bytes as Buffer, "video/mp4"), upscale: UPSCALE_FACTOR }, http);
      const { data, cost } = await waitForVideo(job, http, { every });
      const { upscale } = await videoModels(http);
      spent = cost ?? upscaleCost(upscale, size.width, size.height, spans.at(-1)?.end || 0) ?? 0;
      source = `video/${project.batch}/cut-up-${stamp()}.mp4`;
      await writeFile(diskPath(source), data);
      await removeMedia(cut);
    }
    if (set.music && (set.sound === "music" || set.sound === "both") && !(await mediaToDisk(set.music))) throw new Error("The music file is missing. Add it again.");
    if (set.sound === "song" && (!validVideoFile(set.song) || !(await mediaToDisk(set.song)))) throw new Error("The song is missing. Add it again.");
    const voice = voiceOver(project);
    if (voice && (!validVideoFile(voice) || !(await mediaToDisk(voice)))) throw new Error("The voice-over is missing. Add it again from the Voice tab, or remove it.");
    const file = `video/${project.batch}/final-${stamp()}.mp4`;
    await finishEdit(diskPath(source), diskPath(file), {
      captions: set.captions ? project.shots.flatMap((s, n) => timedCaptions(shotCaption(s, isMusicVideo(project)), spans[n].start, spans[n].end)) : [],
      music: set.music ? diskPath(set.music) : undefined, sound: set.sound, musicVolume: set.music_volume, voice: voice ? diskPath(voice) : undefined,
      song: set.sound === "song" && set.song ? { file: diskPath(set.song), start: set.song_start } : undefined,
    });
    await uploadMedia(file);
    await removeMedia(source);
    const seconds = Math.round((spans.at(-1)?.end || 0) * 10) / 10;
    const finished: Finish = { state: "ready", error: "", file, cost: spent, seconds, upscaled: set.upscale, started: "" };
    await recordGeneration(project, null, "finish", finished);
    await change(project.id, p => { p.finish = { ...finished, up: p.finish.up }; }, spent);
    await event(project.id, "DONE", `Finished video, ${seconds} s${set.upscale ? ", upscaled" : ""}`, spent);
  } catch (error) {
    await change(project.id, p => { p.finish = { ...p.finish, state: "failed", error: message(error, "The video could not be put together.") }; }, spent);
    await event(project.id, "FAILED", `Finish: ${message(error, "failed")}`, spent);
  }
}

const REAL_PERSON = /PrivacyInformation|real (person|people|human)/i;
const message = (error: unknown, fallback: string) => {
  const said = error instanceof Error ? error.message : fallback;
  return (REAL_PERSON.test(said) ? `The video model refused the picture because it looks like a real person's face. Trying again with the same photo will not help: pick HappyWan as the video model. (${said})` : said).slice(0, 400);
};

// ------------------------------------------------------------------ for other pages
/** Finished videos, newest first: for the Ads page and, later, social posting. */
export async function finishedVideos(): Promise<{ id: number; title: string; file: string; aspect: Aspect; seconds: number; source: string }[]> {
  return (await listProjects(100)).filter(p => p.finish.state === "ready" && validVideoFile(p.finish.file))
    .map(p => ({ id: p.id, title: p.title, file: p.finish.file, aspect: p.settings.aspect, seconds: p.finish.seconds, source: p.source }));
}

/** Is this file one the project itself lists (for serving it to the page)? */
export function projectHasFile(project: Project, file: string): boolean {
  return validVideoFile(file) && [project.finish.file, ...upscaleFiles(project), ...editFiles(project), project.settings.music, project.settings.song, project.settings.vocals, project.settings.voice, ...project.settings.faces,
    ...project.shots.flatMap(s => [s.still.file, s.clip.file])].includes(file);
}
