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
import { diskPath, mediaToDisk, mediaType, readMedia, removeMedia, signedMediaUrl, uploadMedia } from "./lib/files";
import { startJob } from "./lib/jobs";
import { setting } from "./lib/settings";
import {
  clipCost, dataUrl, dimensions, makeStill, maxSpend, round, stillCost, submitVideo, UPSCALE_FACTOR, UPSCALE_MODEL, upscaleCost, videoModelId,
  videoModels, waitForVideo, type Resolution, type VideoModel,
} from "./lib/video-ai";
import { finish as finishEdit, stitch, type Sound } from "./lib/video-edit";
import { CAMERA, camera, isAspect, motionPrompt, recipe, stillPrompt, STYLES, type Aspect } from "./lib/video-presets";

type Fetch = typeof fetch;
export type AssetState = "none" | "making" | "ready" | "failed";
export type Asset = { file: string; state: AssetState; error: string; cost: number; prompt: string; started: string };
export type Shot = { id: string; beat: string; camera: string; seconds: number; caption: string; still_prompt: string; still: Asset; clip: Asset };
export type VideoSettings = {
  aspect: Aspect; resolution: Resolution; model: string; audio: boolean; style: string;
  sound: Sound; music: string; music_volume: number; captions: boolean; upscale: boolean;
};
export type Finish = { state: AssetState; error: string; file: string; cost: number; seconds: number; upscaled: boolean; started: string };
export type Project = {
  id: number; batch: string; title: string; brief: string; source: string; settings: VideoSettings; shots: Shot[]; finish: Finish;
  spent_usd: number; created_at: string; updated_at: string;
};
export type VideoEvent = { id: number; project_id: number; action: string; actor: string; detail: string; cost_usd: number; created_at: string };
export type Action = "stills" | "clips" | "finish";
export type Quote = { action: Action; shots: string[]; lines: { label: string; usd: number }[]; total_usd: number; hash: string; blocker: string | null; note: string };

export const MAX_SHOTS = 8;
const STUCK_MINUTES = 45;
const FILE = /^video\/[a-z0-9]{12}\/[a-z0-9-]{1,48}\.(png|jpg|webp|mp4|mp3|m4a|wav)$/;
export const validVideoFile = (file: string) => FILE.test(file);
/** On unless switched off with VIDEO_STUDIO_ENABLED = 0. Every paid step still needs a confirmed price. */
export const studioEnabled = () => (setting("VIDEO_STUDIO_ENABLED") || "1").trim() !== "0";

const blankAsset = (): Asset => ({ file: "", state: "none", error: "", cost: 0, prompt: "", started: "" });
const DEFAULTS: VideoSettings = {
  aspect: "9:16", resolution: "720p", model: "", audio: true, style: "cinematic", sound: "clip", music: "", music_volume: 0.8, captions: true, upscale: false,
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
  const shots = parse<Shot[]>(r.shots, []).map(s => ({ ...s, still: settle({ ...blankAsset(), ...s.still }), clip: settle({ ...blankAsset(), ...s.clip }) }));
  const finish = settle({ state: "none", error: "", file: "", cost: 0, seconds: 0, upscaled: false, started: "", ...parse<Partial<Finish>>(r.finish, {}) } as Finish);
  return { ...(r as unknown as Project), id: Number(r.id), spent_usd: Number(r.spent_usd) || 0, settings, shots, finish };
}

export async function readProject(id: number): Promise<Project | null> {
  const row = await database().get("SELECT * FROM video_projects WHERE id = ?", [id]);
  return row ? asProject(row) : null;
}
export async function listProjects(limit = 30): Promise<Project[]> {
  return (await database().all("SELECT * FROM video_projects ORDER BY id DESC LIMIT ?", [limit])).map(asProject);
}
export async function events(id: number): Promise<VideoEvent[]> {
  return (await database().all("SELECT * FROM video_events WHERE project_id = ? ORDER BY id DESC LIMIT 20", [id]))
    .map(r => ({ ...(r as object), cost_usd: Number((r as { cost_usd: unknown }).cost_usd) || 0 }) as VideoEvent);
}
async function event(id: number, action: "CONFIRMED" | "DONE" | "FAILED", detail: string, cost = 0): Promise<void> {
  await database().run("INSERT INTO video_events (project_id, action, actor, detail, cost_usd, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [id, action, reviewerName(), detail.slice(0, 500), round(cost), now()]);
}

/** Change a project from fresh data, inside a transaction (jobs and people edit at the same time). */
async function change(id: number, edit: (project: Project) => void, spent = 0): Promise<Project | null> {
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
  const settings: VideoSettings = { ...DEFAULTS, model: videoModelId(), aspect: isAspect(input.aspect) ? input.aspect : chosen?.aspect || DEFAULTS.aspect,
    style: STYLES.some(s => s.id === input.style) ? String(input.style) : DEFAULTS.style };
  const shots = extra.shots || (chosen ? chosen.shots.map((s, n) => newShot(n + 1, s.beat, s.camera, s.seconds, s.caption)) : [newShot(1)]);
  const at = now();
  const row = await database().get<{ id: number }>(`INSERT INTO video_projects (batch, title, brief, source, settings, shots, finish, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, '{}', ?, ?) RETURNING id`,
  [randomBytes(6).toString("hex"), text(input.title, 100) || chosen?.label.replace(/ \(.*\)$/, "") || "New video", text(input.brief, 1200), extra.source || "",
    JSON.stringify(settings), JSON.stringify(shots), at, at]);
  return (await readProject(Number(row?.id))) as Project;
}

/** A video project from an ad on the Ads page: its chosen pictures become the shots' stills. */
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

async function saveMedia(file: string, data: Buffer): Promise<void> {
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
  const raw = await askJson(
    "You are a commercial director planning a short ad or social video that will be made with an AI image model (one still per shot) " +
    "and an image-to-video model (each still animated into a clip). Plan 2 to 6 shots that tell one clear story: hook first, payoff last. " +
    "Each shot: ONE subject, ONE action, described visually in one or two sentences (what we see, where, light), no brand names, no text in the picture. " +
    `Pick the camera move from this list of ids: ${CAMERA.map(c => `${c.id} (${c.label})`).join(", ")}. ` +
    "Captions are short on-screen lines (max 6 words, may be empty), in the language of the brief. " +
    'Return ONLY JSON: {"title": string, "shots": [{"beat": string, "camera": id, "seconds": 4-10, "caption": string}]}',
    { brief: project.brief, look: STYLES.find(s => s.id === project.settings.style)?.label, format: project.settings.aspect }, http, 90000);
  const planned = (Array.isArray(raw.shots) ? raw.shots as Record<string, unknown>[] : []).slice(0, MAX_SHOTS)
    .map((s, n) => newShot(n + 1, text(s.beat, 600), String(s.camera || ""), Number(s.seconds) || 5, text(s.caption, 120))).filter(s => s.beat);
  if (!planned.length) throw new Error("The AI did not plan usable shots. Try again or write them yourself.");
  const updated = await change(id, p => {
    for (const shot of p.shots) for (const file of [shot.still.file, shot.clip.file]) if (validVideoFile(file)) void removeMedia(file);
    p.shots = planned;
    if (typeof raw.title === "string" && raw.title.trim() && (!p.title || p.title === "New video")) p.title = text(raw.title, 100);
  });
  return updated as Project;
}

// ------------------------------------------------------------------ editing
export const busy = (project: Project) => project.finish.state === "making" || project.shots.some(s => s.still.state === "making" || s.clip.state === "making");

/** Apply a person's edits: only known fields, within limits. Made pictures and clips stay. */
export function applyEdits(project: Project, edits: Record<string, unknown>): Project {
  const next: Project = structuredClone(project);
  if (typeof edits.title === "string") next.title = text(edits.title, 100) || project.title;
  if (typeof edits.brief === "string") next.brief = String(edits.brief).trim().slice(0, 1200);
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
  if (Array.isArray(edits.shots)) {
    const shots: Shot[] = [];
    for (const change of (edits.shots as Record<string, unknown>[]).slice(0, MAX_SHOTS)) {
      const existing = project.shots.find(x => x.id === change?.id);
      const shot = existing ? structuredClone(existing) : newShot(project.shots.length + shots.length + 1);
      if (typeof change.beat === "string") shot.beat = text(change.beat, 600);
      if (typeof change.camera === "string") shot.camera = camera(change.camera).id;
      if (change.seconds !== undefined) shot.seconds = clampSeconds(change.seconds);
      if (typeof change.caption === "string") shot.caption = text(change.caption, 120);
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
  const updated = await change(id, p => {
    const fresh = applyEdits(p, edits);
    // Keep what a running job wrote meanwhile: its pictures and clips win over the old copy.
    p.title = fresh.title; p.brief = fresh.brief; p.settings = fresh.settings;
    p.shots = fresh.shots.map(s => ({ ...s, still: p.shots.find(x => x.id === s.id)?.still || s.still, clip: p.shots.find(x => x.id === s.id)?.clip || s.clip }));
  });
  for (const shot of removed) for (const file of [shot.still.file, shot.clip.file]) if (validVideoFile(file)) await removeMedia(file);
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
  if (validVideoFile(old)) await removeMedia(old);
  return { code: 200, project: updated as Project, note: `Music added (${text(name, 60)}). It plays under the clips' own sound; change that under Sound.` };
}

/** mp3, m4a or wav from the file's first bytes. */
export function musicKind(data: Buffer): "mp3" | "m4a" | "wav" | "" {
  if (data.subarray(0, 3).toString("ascii") === "ID3" || (data[0] === 0xff && (data[1] & 0xe0) === 0xe0)) return "mp3";
  if (data.subarray(4, 8).toString("ascii") === "ftyp") return "m4a";
  if (data.subarray(0, 4).toString("ascii") === "RIFF" && data.subarray(8, 12).toString("ascii") === "WAVE") return "wav";
  return "";
}

export async function removeProject(id: number): Promise<Outcome> {
  const project = await readProject(id);
  if (!project) return fail(404, "Video not found.");
  if (busy(project)) return fail(409, "Wait until the current step is finished.");
  const files = [...project.shots.flatMap(s => [s.still.file, s.clip.file]), project.finish.file, project.settings.music];
  for (const file of files) if (validVideoFile(file)) await removeMedia(file);
  await database().run("DELETE FROM video_projects WHERE id = ?", [id]);
  return { code: 200, project };
}

// ------------------------------------------------------------------ prices
const modelFor = (models: VideoModel[], id: string) => models.find(m => m.id === id);
const shotStill = (project: Project, shot: Shot) => shot.still_prompt.trim() || stillPrompt(shot.beat, project.settings.style, project.settings.aspect);
const shotMotion = (project: Project, shot: Shot) => motionPrompt(shot.beat, shot.camera, project.settings.style);

/** Which shots an action is for: the ones asked for, else every shot that still needs it. */
function targets(project: Project, action: Action, wanted: string[]): Shot[] {
  if (action === "finish") return project.shots;
  const asked = wanted.length ? project.shots.filter(s => wanted.includes(s.id)) : [];
  if (asked.length) return asked;
  return project.shots.filter(s => action === "stills" ? s.still.state !== "ready" : s.clip.state !== "ready");
}

/** The price of a step, line by line, and anything that stops it. */
export async function quote(project: Project, action: Action, wanted: string[] = [], http: Fetch = fetch): Promise<Quote> {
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

  if (action === "stills") {
    for (const shot of shots) {
      if (!shot.beat.trim() && !shot.still_prompt.trim()) blocker ||= `Describe shot ${project.shots.indexOf(shot) + 1} first.`;
      lines.push({ label: `Picture for shot ${project.shots.indexOf(shot) + 1}`, usd: stillCost() });
    }
    note = "Pictures are cheap: make them again until each one looks right, before animating.";
  } else if (action === "clips") {
    if (!model) blocker ||= `The video model ${set.model || videoModelId()} is not available on OpenRouter.`;
    for (const shot of shots) {
      const n = project.shots.indexOf(shot) + 1;
      if (shot.still.state !== "ready") blocker ||= `Shot ${n} needs its picture first.`;
      if (model && (shot.seconds < model.min || shot.seconds > model.max)) blocker ||= `Shot ${n} is ${shot.seconds} s; ${model.label} makes ${model.min} to ${model.max} s.`;
      if (model && !model.resolutions.includes(set.resolution)) blocker ||= `${model.label} does not make ${set.resolution}. Pick ${model.resolutions.join(" or ")}.`;
      const usd = model ? clipCost(model, { seconds: shot.seconds, resolution: set.resolution, aspect: set.aspect, audio: set.audio && model.audio }) : null;
      if (usd === null) blocker ||= "The price of this video model is not known, so nothing is made. Pick another model.";
      lines.push({ label: `Clip for shot ${n}: ${shot.seconds} s, ${set.resolution}${set.audio && model?.audio ? ", with sound" : ""}`, usd: usd ?? 0 });
    }
    note = "Clips take 1 to 5 minutes each and are made at the same time.";
  } else {
    const missing = project.shots.findIndex(s => s.clip.state !== "ready");
    if (missing >= 0) blocker ||= `Shot ${missing + 1} needs its clip first.`;
    if ((set.sound === "music") && !set.music) blocker ||= "Add a music track, or choose the clips' own sound.";
    const seconds = project.shots.reduce((sum, s) => sum + s.seconds, 0);
    lines.push({ label: `Join ${project.shots.length} clips${set.captions ? ", captions" : ""}${set.music && set.sound !== "clip" ? ", music" : ""} (on your computer, free)`, usd: 0 });
    if (set.upscale) {
      const { width, height } = dimensions(set.resolution, set.aspect);
      const usd = upscaleCost(upscale, width, height, seconds);
      if (usd === null) blocker ||= "The upscaling price is not known. Turn upscaling off.";
      lines.push({ label: `Upscale ${UPSCALE_FACTOR}x to ${width * UPSCALE_FACTOR}x${height * UPSCALE_FACTOR} (${seconds} s)`, usd: usd ?? 0 });
    }
    note = "Joining happens on your PC worker, so it needs ffmpeg there.";
  }
  const total = round(lines.reduce((sum, l) => sum + l.usd, 0));
  if (total > maxSpend()) blocker ||= `This costs $${total.toFixed(2)}, more than your limit of $${maxSpend().toFixed(2)} per click (Settings > Video studio). Do fewer shots at once.`;
  const hash = createHash("sha256").update(JSON.stringify(["video-v1", project.id, action, shots.map(s => [s.id, s.seconds, action === "stills" ? shotStill(project, s) : shotMotion(project, s), s.still.file]),
    action === "finish" ? [set.captions, set.sound, set.music, set.upscale, project.shots.map(s => [s.caption, s.clip.file])] : [set.model, set.resolution, set.aspect, set.audio],
    lines, total])).digest("hex");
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
  await change(id, p => {
    if (action === "finish") { p.finish = { ...p.finish, state: "making", error: "", started }; return; }
    for (const shot of p.shots) {
      if (!q.shots.includes(shot.id)) continue;
      if (action === "stills") shot.still = { ...shot.still, state: "making", error: "", started, prompt: shotStill(p, shot) };
      else shot.clip = { ...shot.clip, state: "making", error: "", started, prompt: shotMotion(p, shot) };
    }
  });
  await event(id, "CONFIRMED", `${action}: ${q.lines.map(l => l.label).join("; ")} = $${q.total_usd.toFixed(2)}`, 0);
  await startJob("video_studio", { id, action, shots: q.shots, quoted: q.total_usd });
  return { code: 200, project: (await readProject(id)) as Project, note: action === "finish" ? "Putting the video together. It appears here in a few minutes."
    : action === "stills" ? "Making the pictures. They appear here in a minute." : "Animating. Clips take 1 to 5 minutes each; this page updates by itself." };
}

/** The job (worker when hosted, background locally). */
export async function runVideoJob(input: Record<string, unknown>, deps: { http?: Fetch; every?: number } = {}): Promise<unknown> {
  const http = deps.http || fetch;
  const id = Number(input.id);
  const action = String(input.action) as Action;
  const wanted = Array.isArray(input.shots) ? input.shots.map(String) : [];
  const project = await readProject(id);
  if (!project) throw new Error("Video not found.");
  if (action === "stills") await Promise.all(project.shots.filter(s => wanted.includes(s.id)).map(s => makeShotStill(project, s, http)));
  else if (action === "clips") await Promise.all(project.shots.filter(s => wanted.includes(s.id)).map(s => makeShotClip(project, s, http, deps.every)));
  else if (action === "finish") await finishProject(project, http, deps.every);
  else throw new Error("Unknown video step.");
  const after = await readProject(id);
  return { id, action, spent_usd: after?.spent_usd ?? 0 };
}

async function record(id: number, shotId: string, kind: "still" | "clip", result: Partial<Asset>, cost: number, label: string): Promise<void> {
  await change(id, p => {
    const shot = p.shots.find(s => s.id === shotId);
    if (!shot) return;
    const old = shot[kind].file;
    shot[kind] = { ...shot[kind], ...result };
    if (result.state === "ready" && old && old !== result.file && validVideoFile(old)) void removeMedia(old);
    // A new picture makes the old clip out of date: it no longer starts from this picture.
    if (kind === "still" && result.state === "ready" && shot.clip.state === "ready") shot.clip = { ...shot.clip, error: "Made from an older picture. Animate again to match." };
  }, cost);
  await event(id, result.state === "ready" ? "DONE" : "FAILED", `${label}${result.error ? `: ${result.error}` : ""}`, cost);
}

async function makeShotStill(project: Project, shot: Shot, http: Fetch): Promise<void> {
  const n = project.shots.indexOf(shot) + 1;
  try {
    const data = await makeStill(shot.still.prompt || shotStill(project, shot), project.settings.aspect, http);
    const file = `video/${project.batch}/${shot.id}-still-${stamp()}.${imageKind(data) || "png"}`;
    await saveMedia(file, data);
    await record(project.id, shot.id, "still", { file, state: "ready", error: "", cost: stillCost() }, stillCost(), `Picture for shot ${n}`);
  } catch (error) {
    await record(project.id, shot.id, "still", { state: "failed", error: message(error, "The picture could not be made.") }, 0, `Picture for shot ${n}`);
  }
}

async function makeShotClip(project: Project, shot: Shot, http: Fetch, every?: number): Promise<void> {
  const n = project.shots.indexOf(shot) + 1;
  const set = project.settings;
  try {
    const still = validVideoFile(shot.still.file) ? await readMedia(shot.still.file) : null;
    if (!still) throw new Error("The shot's picture is missing. Make it again.");
    const { models } = await videoModels(http);
    const model = modelFor(models, set.model || videoModelId());
    const job = await submitVideo({ model: set.model || videoModelId(), prompt: shot.clip.prompt || shotMotion(project, shot), seconds: shot.seconds,
      resolution: set.resolution, aspect: set.aspect, audio: set.audio && (model?.audio ?? true), firstFrame: dataUrl(still, mediaType(shot.still.file)) }, http);
    const { data, cost } = await waitForVideo(job, http, { every });
    const file = `video/${project.batch}/${shot.id}-clip-${stamp()}.mp4`;
    await saveMedia(file, data);
    const charged = cost ?? (model ? clipCost(model, { seconds: shot.seconds, resolution: set.resolution, aspect: set.aspect, audio: set.audio }) ?? 0 : 0);
    await record(project.id, shot.id, "clip", { file, state: "ready", error: "", cost: charged }, charged, `Clip for shot ${n}`);
  } catch (error) {
    await record(project.id, shot.id, "clip", { state: "failed", error: message(error, "The clip could not be made.") }, 0, `Clip for shot ${n}`);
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
    const spans = await stitch(project.shots.map(s => diskPath(s.clip.file)), diskPath(cut), size);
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
    const file = `video/${project.batch}/final-${stamp()}.mp4`;
    await finishEdit(diskPath(source), diskPath(file), {
      captions: set.captions ? project.shots.map((s, n) => ({ text: s.caption, start: spans[n].start, end: spans[n].end })) : [],
      music: set.music ? diskPath(set.music) : undefined, sound: set.sound, musicVolume: set.music_volume,
    });
    await uploadMedia(file);
    await removeMedia(source);
    const seconds = Math.round((spans.at(-1)?.end || 0) * 10) / 10;
    const old = project.finish.file;
    await change(project.id, p => { p.finish = { state: "ready", error: "", file, cost: spent, seconds, upscaled: set.upscale, started: "" }; }, spent);
    if (validVideoFile(old) && old !== file) await removeMedia(old);
    await event(project.id, "DONE", `Finished video, ${seconds} s${set.upscale ? ", upscaled" : ""}`, spent);
  } catch (error) {
    await change(project.id, p => { p.finish = { ...p.finish, state: "failed", error: message(error, "The video could not be put together.") }; }, spent);
    await event(project.id, "FAILED", `Finish: ${message(error, "failed")}`, spent);
  }
}

const message = (error: unknown, fallback: string) => (error instanceof Error ? error.message : fallback).slice(0, 400);

// ------------------------------------------------------------------ for other pages
/** Finished videos, newest first: for the Ads page and, later, social posting. */
export async function finishedVideos(): Promise<{ id: number; title: string; file: string; aspect: Aspect; seconds: number; source: string }[]> {
  return (await listProjects(100)).filter(p => p.finish.state === "ready" && validVideoFile(p.finish.file))
    .map(p => ({ id: p.id, title: p.title, file: p.finish.file, aspect: p.settings.aspect, seconds: p.finish.seconds, source: p.source }));
}

/** Is this file one the project itself lists (for serving it to the page)? */
export function projectHasFile(project: Project, file: string): boolean {
  return validVideoFile(file) && [project.finish.file, project.settings.music, ...project.shots.flatMap(s => [s.still.file, s.clip.file])].includes(file);
}
