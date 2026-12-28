// The Editing studio: change a video that is already made. Pick a part (down to a tenth of a
// second) and fix its lips, cut it out or keep only it, or let "Auto-correct" even out the
// light, colors and loudness of the whole video.
//
// An edit is a video_projects row with source "edit:..." and no shots; its state lives in
// project.finish.edit. Every step makes a new version, so everything can be undone. Prices,
// the spending limit, the confirmation and the worker work as in the rest of the studio.
//
// Fixing lips (paid, fal.ai): only the picked part goes out, with a little around it, plus the
// voice of exactly that part. What comes back is laid over the video for the picked part only,
// so every other second stays as it was. The sound of the video is never changed by it.
import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { LIPS_USD_PER_SECOND, LipsRefused, submitLips, waitForLips, type LipsJob } from "./lib/fal";
import { diskPath, mediaToDisk, readMedia, removeMedia, signedMediaUrl, signedUploadUrl, uploadMedia } from "./lib/files";
import { videoInfo, type VideoInfo } from "./lib/mp4";
import { patiently } from "./lib/retry";
import { setting } from "./lib/settings";
import { askJson } from "./lib/ads-ai";
import { dataUrl, maxSpend, round } from "./lib/video-ai";
import { applyCorrection, applyGrade, correction, cutPicture, cutSong, keepParts, keepSound, measure, patchPicture, probe, shrinkTo, stills, type Span } from "./lib/video-edit";
import { cleanGrade, MOODS, NEUTRAL, type Grade, type Look } from "./lib/video-grade";
import { ASPECTS, type Aspect } from "./lib/video-presets";
import { readAsset, recordGeneration, releaseFiles } from "./video-gallery";
import { busy, change, createProject, event, listEdits, musicKind, readProject, studioEnabled, validVideoFile, type AssetState, type Finish, type MediaLink, type Project, type Quote } from "./video-store";
import { upscaleOf } from "./video-upscale";

type Fetch = typeof fetch;
export type EditStep = "lips" | "cut" | "keep" | "auto" | "grade" | "scan";
export const EDIT_STEPS: EditStep[] = ["lips", "cut", "keep", "auto", "grade", "scan"];
export const isEditStep = (step: string): step is EditStep => (EDIT_STEPS as string[]).includes(step);

/** The voice on its own, which lips follow far better than a full mix. `start`: where the video begins in it. */
export type Voice = { file: string; name: string; start: number;
  /** It must last as long as the video (an upload), so a wrong file is noticed before paying. */
  whole: boolean };
export type Version = VideoInfo & { file: string; label: string; cost: number; voice: Voice | null };
export type EditState = {
  state: AssetState; error: string; started: string; note: string;
  /** The original first. `current` is the one shown; the ones after it were undone. */
  versions: Version[]; current: number;
  /** Looks the AI suggested after watching the video, and what it saw. */
  looks?: Look[]; seen?: string;
  /** A lip-sync fix that was sent (and paid) but is not saved here yet, so trying again picks it up. */
  job?: LipsJob & { key: string; at: string };
};
const BLANK: EditState = { state: "none", error: "", started: "", note: "", versions: [], current: 0 };
export const editOf = (project: Project): EditState => ({ ...BLANK, ...project.finish.edit });
const currentOf = (project: Project): Version | undefined => { const e = editOf(project); return e.versions[e.current]; };
export const editFiles = (project: Project) => editOf(project).versions.flatMap(v => [v.file, v.voice?.file || ""]).filter(validVideoFile);

const MAX_BYTES = 50 * 1000 * 1000;
const MAX_VOICE_BYTES = 40 * 1000 * 1000;
/** Supabase takes files up to 50 MB unless the limit was raised. */
const ONLINE_BYTES = 45 * 1000 * 1000;
const MAX_SECONDS = 180;
/** The original and this many newer versions are kept; each is a whole video. */
const KEPT = 6;

type Outcome = { code: 200; project: Project; note?: string } | { code: number; error: string };
const fail = (code: number, error: string) => ({ code, error });
const tenth = (n: number) => Math.round(n * 10) / 10;
const clock = (s: number) => `${Math.floor(tenth(s) / 60)}:${(tenth(s) % 60).toFixed(1).padStart(4, "0")}`;

// ------------------------------------------------------------------ starting an edit
function nearestAspect(info: VideoInfo): Aspect {
  const off = (id: string) => { const [a, b] = id.split(":").map(Number); return Math.abs(Math.log(info.width / info.height / (a / b))); };
  return [...ASPECTS].sort((a, b) => off(a.id) - off(b.id))[0].id as Aspect;
}
const original = (file: string, info: VideoInfo, voice: Voice | null): Version =>
  ({ file, label: "Original", cost: 0, voice, width: info.width, height: info.height, seconds: Math.round(info.seconds * 100) / 100 });

async function begin(id: number, title: string, version: Version): Promise<Project> {
  return await change(id, p => {
    if (title) p.title = title;
    p.settings.aspect = nearestAspect(version);
    const short = Math.min(version.width, version.height);
    p.settings.resolution = short >= 1000 ? "1080p" : short >= 700 ? "720p" : "480p";
    p.finish.edit = { ...BLANK, versions: [version] };
  }) as Project;
}

/** Where the voice of a video made here is, when its project still has the vocals it was made with. */
function voiceFrom(source: Project | null, file: string, clip?: { sound: string; sound_start: number }): Voice | null {
  const edited = source && editOf(source).versions.find(v => v.file === file);
  if (edited) return edited.voice;
  const set = source?.settings;
  if (!source || !set?.vocals) return null;
  const voice = { file: set.vocals, name: set.vocals_name || "Vocals", whole: false };
  if (clip) return clip.sound === set.vocals ? { ...voice, start: clip.sound_start } : null;
  const up = upscaleOf(source);
  if (file !== source.finish.file && !(up.file === file && up.from === "final")) return null;
  // Where the finished video really starts in the song: the project's setting may have been changed since.
  const at = source.settings.sound === "song" ? source.shots[0]?.clip.song_at ?? -1 : -1;
  return at >= 0 ? { ...voice, start: at } : null;
}

/** Edit something made in the studio: a video or clip from the gallery, or a project's finished video. */
export async function createEdit(from: { asset?: number; project?: number }): Promise<Project> {
  const asset = from.asset ? await readAsset(from.asset) : null;
  const source = await readProject(asset?.project_id || from.project || 0);
  if (asset?.kind === "picture") throw new Error("Pick a video. Pictures cannot be edited here.");
  const file = asset?.file || (from.asset ? "" : source?.finish.file || "");
  if (!validVideoFile(file)) throw new Error("That video was not found.");
  // Opening the same video again goes on where you left off.
  const open = (await listEdits()).find(p => editOf(p).versions[0]?.file === file);
  if (open) return open;
  const data = await readMedia(file);
  const info = data && videoInfo(data);
  if (!info) throw new Error("This file was not kept, so it cannot be edited.");
  if (info.seconds > MAX_SECONDS) throw new Error(`This video is longer than ${MAX_SECONDS / 60} minutes. Cut it into parts first.`);
  const clip = asset?.kind === "clip" ? asset.details : undefined;
  const title = asset?.project_title || source?.title || "Video";
  const project = await createProject({ title }, { source: asset ? `edit:asset:${asset.id}` : `edit:project:${source?.id}`, shots: [] });
  return begin(project.id, "", original(file, info, voiceFrom(source, file, clip)));
}

type Upload = { code: 200; id: number; url: string | null; file: string } | { code: number; error: string };
/**
 * Where the browser sends a file: straight to storage, since the hosted dashboard takes only a
 * few MB per request. `url` is null in local mode: post the file itself. A video starts a new
 * edit; a voice belongs to one that exists.
 */
export async function uploadLink(kind: "video" | "voice", id: number, name: string, size: number): Promise<Upload> {
  if (size > (kind === "video" ? MAX_BYTES : MAX_VOICE_BYTES)) return fail(413, kind === "video" ? "The video is larger than 50 MB. Export it a little smaller first." : "The voice file is larger than 40 MB. Use an MP3.");
  const project = kind === "video" ? await createProject({ title: name.replace(/\.[a-z0-9]+$/i, "").slice(0, 100) || "My video" }, { source: "edit:own", shots: [] }) : await readProject(id);
  if (!project || !project.source.startsWith("edit:")) return fail(404, "Video not found.");
  if (busy(project)) return fail(409, "Wait until the current step is finished.");
  const kindOf = /\.(mp3|m4a|wav)$/i.exec(name)?.[1].toLowerCase();
  if (kind === "voice" && !kindOf) return fail(400, "Choose an MP3, M4A or WAV file.");
  const file = `video/${project.batch}/${kind}-${Date.now().toString(36)}.${kind === "video" ? "mp4" : kindOf}`;
  return { code: 200, id: project.id, url: await signedUploadUrl(file), file };
}

/** Check what arrived and use it. `data`: local mode, the file itself. */
export async function acceptUpload(id: number, file: string, name: string, data?: Buffer): Promise<Outcome> {
  const project = await readProject(id);
  if (!project || !project.source.startsWith("edit:")) return fail(404, "Video not found.");
  if (busy(project)) return fail(409, "Wait until the current step is finished.");
  const kind = /^video\/[a-z0-9]{12}\/(video|voice)-[a-z0-9]+\.[a-z0-9]+$/.exec(file)?.[1];
  if (!kind || !validVideoFile(file) || !file.startsWith(`video/${project.batch}/`) || (kind === "voice") !== Boolean(currentOf(project))) return fail(400, "Upload the file again.");
  const bytes = data || await readMedia(file);
  if (!bytes) return fail(404, "The file did not arrive. Upload it again.");
  const info = kind === "video" ? videoInfo(bytes) : null;
  const problem = kind === "voice" ? musicKind(bytes) ? "" : "That is not an MP3, M4A or WAV file."
    : !info ? "That is not an MP4 or MOV video." : bytes.length > MAX_BYTES ? "The video is larger than 50 MB. Export it a little smaller first."
      : info.seconds > MAX_SECONDS ? `The video is longer than ${MAX_SECONDS / 60} minutes. Cut it into parts first.` : "";
  if (problem) { if (!data) await removeMedia(file); return fail(400, problem); }
  if (data) {
    await mkdir(path.dirname(diskPath(file)), { recursive: true });
    await writeFile(diskPath(file), data);
    await uploadMedia(file);
  }
  if (info) return { code: 200, project: await begin(id, "", original(file, info, null)), note: "Your video is ready to edit." };
  const old = editFiles(project);
  const voice: Voice = { file, name: name.replace(/\s+/g, " ").trim().slice(0, 100) || "Voice", start: 0, whole: true };
  const updated = await change(id, p => {
    const edit = editOf(p);
    const length = edit.versions[edit.current].seconds;
    // It fits every version of the same length: fixing lips and Auto-correct do not move anything.
    p.finish.edit = { ...edit, versions: edit.versions.map(v => Math.abs(v.seconds - length) < 0.1 ? { ...v, voice } : v) };
  }) as Project;
  await releaseFiles(old);
  return { code: 200, project: updated, note: "Voice added. Lip-sync fixes follow it from now on." };
}

/** Undo (-1) or redo (1). Nothing is lost by it. */
export async function moveEdit(id: number, by: number): Promise<Outcome> {
  const project = await readProject(id);
  if (!project?.finish.edit) return fail(404, "Video not found.");
  if (busy(project)) return fail(409, "Wait until the current step is finished.");
  const updated = await change(id, p => {
    const edit = editOf(p);
    p.finish.edit = { ...edit, state: "ready", error: "", note: "", current: Math.min(edit.versions.length - 1, Math.max(0, edit.current + by)) };
  }) as Project;
  return { code: 200, project: updated };
}

// ------------------------------------------------------------------ prices
/** The least that is sent: with less the model sees too little of the face moving. */
const LEAST = 3, AROUND = 0.5;
/** The picked part with some video around it, inside the video. */
export function windowAround(span: Span, seconds: number): Span {
  const extra = Math.max(AROUND, (LEAST - (span.end - span.start)) / 2);
  let start = Math.max(0, span.start - extra), end = Math.min(seconds, span.end + extra);
  if (end - start < LEAST) { if (start === 0) end = Math.min(seconds, LEAST); else start = Math.max(0, end - LEAST); }
  return { start, end };
}
function spanOf(wanted: string[], seconds: number): Span | null {
  const [start, end] = wanted.map(Number);
  if (wanted.length !== 2 || !Number.isFinite(start) || !Number.isFinite(end)) return null;
  const span = { start: Math.max(0, start), end: Math.min(seconds, end) };
  return span.end - span.start >= 0.19 ? span : null;
}

const wish = (value: unknown) => String(value ?? "").replace(/\s+/g, " ").trim().slice(0, 400);
/** A look as the page sends it: { name, grade } as JSON. */
function readGrade(value: string | undefined): { name: string; grade: Grade; text: string } {
  let raw: { name?: unknown; grade?: unknown } = {};
  try { raw = JSON.parse(String(value)) || {}; } catch { /* no look: nothing changes */ }
  const look = { name: String(raw.name || "Own look").replace(/\s+/g, " ").trim().slice(0, 40), grade: cleanGrade(raw.grade) };
  return { ...look, text: JSON.stringify(look) };
}

export function editQuote(project: Project, step: EditStep, wanted: string[]): Quote {
  const video = currentOf(project);
  const seconds = video?.seconds || 0;
  // "grade" carries the look first, then the part if it is only for that part; "scan" what the person asked for.
  const whole = step === "auto" || step === "scan" || (step === "grade" && wanted.length < 2);
  const span = whole ? null : spanOf(step === "grade" ? wanted.slice(1) : wanted, seconds);
  let blocker: string | null = null;
  let note = "";
  let usd = 0;
  let label = "Auto-correct light, colors and loudness (free)";
  if (!studioEnabled()) blocker = "The Video studio is switched off. Turn it on in Settings > Video studio (clear 'Video studio on' or set it to 1).";
  else if (!video) blocker = "Add a video first.";
  else if (busy(project)) blocker = "Wait until the current step is finished.";
  else if (!whole && !span) blocker = "Pick a part of at least 0.2 seconds first.";
  if (step === "scan") {
    label = "Watch the video and suggest looks (less than a cent)";
    if (!setting("OPENROUTER_API_KEY")) blocker ||= "Add the OpenRouter key in Settings > AI.";
  } else if (step === "grade") label = `Color ${span ? `${clock(span.start)} to ${clock(span.end)}` : "the whole video"} (free)`;
  else if (span) {
    const part = `${clock(span.start)} to ${clock(span.end)}`;
    if (step === "lips") {
      const { start, end } = windowAround(span, seconds);
      usd = round((end - start) * LIPS_USD_PER_SECOND);
      label = `Fix the lips from ${part} (${(end - start).toFixed(1)} s are sent, so the change blends in)`;
      if (!setting("FAL_KEY")) blocker ||= "Add your fal.ai key in Settings > AI first. Lip-sync fixes run there.";
      note = `Charged to your fal.ai credit, not OpenRouter; this is their list price. ${video?.voice ? "The lips follow the voice-only track." : "The lips follow the video's own sound. With music in it, add the voice on its own first: it works much better."}`;
    } else if (step === "cut") {
      label = `Cut out ${part} (free)`;
      if (seconds - (span.end - span.start) < 0.5) blocker ||= "That would cut away the whole video.";
    } else {
      label = `Keep only ${part} (free)`;
      if (span.end - span.start < 0.5) blocker ||= "Keep at least half a second.";
    }
  }
  if (usd > maxSpend()) blocker ||= `This costs $${usd.toFixed(2)}, more than your limit of $${maxSpend().toFixed(2)} per click (Settings > Video studio). Pick a shorter part.`;
  const shots = [...(step === "grade" ? [readGrade(wanted[0]).text] : step === "scan" ? [wish(wanted[0])] : []), ...(span ? [String(span.start), String(span.end)] : [])];
  const hash = createHash("sha256").update(JSON.stringify(["edit-v1", project.id, step, shots, video?.file, video?.voice, usd])).digest("hex");
  return { action: step, shots, lines: [{ label, usd }], total_usd: usd, hash, blocker, note };
}

// ------------------------------------------------------------------ the job (on the worker)
const onDisk = async (file: string, what: string) => { if (!validVideoFile(file) || !(await mediaToDisk(file))) throw new Error(`The ${what} is missing. Add it again.`); return diskPath(file); };

export async function runEdit(project: Project, step: EditStep, wanted: string[], http: Fetch = fetch, every?: number, link: MediaLink = signedMediaUrl): Promise<void> {
  const video = currentOf(project);
  try {
    if (!video) throw new Error("Add a video first.");
    const input = await onDisk(video.file, "video");
    if (step === "scan") {
      const { looks, seen } = await suggestLooks(input, video.seconds, wish(wanted[0]), http);
      await patiently(() => change(project.id, p => { p.finish.edit = { ...editOf(p), state: "ready", error: "", started: "", note: "", looks, seen }; }));
      return;
    }
    const span = spanOf(step === "grade" ? wanted.slice(1) : wanted, video.seconds);
    if (step !== "auto" && step !== "grade" && !span) throw new Error("Pick a part first.");
    const file = `video/${project.batch}/edit-${Date.now().toString(36)}.mp4`;
    const output = diskPath(file);
    await mkdir(path.dirname(output), { recursive: true });
    let voice = video.voice;
    let cost = 0;
    let label = "";
    if (step === "lips" && span) {
      cost = await fixLips(project, video, span, input, output, http, every, link);
      label = `Lips ${clock(span.start)}–${clock(span.end)}`;
    } else if (step === "auto") {
      const found = correction(await measure(input));
      if (!found.done.length) {
        await change(project.id, p => { p.finish.edit = { ...editOf(p), state: "ready", error: "", started: "", note: "Light, colors and loudness are already fine, so nothing was changed." }; });
        return;
      }
      await applyCorrection(input, output, found);
      label = `Auto-correct: ${found.done.join(", ")}`;
    } else if (step === "grade") {
      const { name, grade } = readGrade(wanted[0]);
      await applyGrade(input, output, grade, span || undefined);
      label = `Color: ${name}${span ? ` ${clock(span.start)}–${clock(span.end)}` : ""}`;
    } else if (span) {
      const spans = step === "keep" ? [span] : [{ start: 0, end: span.start }, { start: span.end, end: video.seconds }].filter(s => s.end - s.start > 0.05);
      await keepParts(input, output, spans);
      label = `${step === "keep" ? "Kept" : "Cut"} ${clock(span.start)}–${clock(span.end)}`;
      if (voice) voice = await cutVoice(project, voice, spans);
    }
    await publish(file, video.seconds);
    const info = videoInfo(await readFile(output));
    if (!info) throw new Error("The new version could not be read.");
    const version: Version = { file, label, cost, voice, width: info.width, height: info.height, seconds: Math.round(info.seconds * 100) / 100 };
    // Paid for, so it is in the gallery too and outlives an undo and the edit itself.
    if (cost) await patiently(() => recordGeneration(project, null, "finish", asFinish(version)));
    const before = editFiles(project);
    await patiently(async () => {
      // Saved by an earlier try whose answer got lost: do not count its cost twice.
      const saved = await readProject(project.id);
      if (saved && editFiles(saved).includes(file)) return;
      await change(project.id, p => {
        const edit = editOf(p);
        const versions = [...edit.versions.slice(0, edit.current + 1), version];
        if (versions.length > KEPT + 1) versions.splice(1, versions.length - KEPT - 1);
        p.finish.edit = { ...edit, state: "ready", error: "", started: "", note: `Done: ${label}.`, versions, current: versions.length - 1, job: undefined };
      }, cost);
    });
    await releaseFiles(before);
    await event(project.id, "DONE", label, cost);
  } catch (error) {
    const reason = (error instanceof Error ? error.message : "The edit did not work.").slice(0, 400);
    const final = error instanceof LipsRefused;
    await patiently(() => change(project.id, p => { const edit = editOf(p); p.finish.edit = { ...edit, state: "failed", error: reason, note: "", job: final ? undefined : edit.job }; }));
    await event(project.id, "FAILED", `Edit: ${reason}`, 0);
  }
}

/** Put a new version online, in a smaller copy when storage would refuse its size. */
async function publish(file: string, seconds: number): Promise<void> {
  const output = diskPath(file);
  if ((await readFile(output)).length > ONLINE_BYTES) {
    const full = output.replace(/\.mp4$/, "-full.mp4");
    await rename(output, full);
    await shrinkTo(full, output, seconds, ONLINE_BYTES);
    await removeMedia(file.replace(/\.mp4$/, "-full.mp4"));
  }
  await patiently(() => uploadMedia(file));
}

async function cutVoice(project: Project, voice: Voice, spans: Span[]): Promise<Voice> {
  const file = `video/${project.batch}/voice-${Date.now().toString(36)}.m4a`;
  await keepSound(await onDisk(voice.file, "voice-only track"), diskPath(file), spans.map(s => ({ start: s.start + voice.start, end: s.end + voice.start })));
  await patiently(() => uploadMedia(file));
  return { ...voice, file, start: 0 };
}

/** The AI sees a few stills and answers with looks as numbers; a wish in words comes first. */
async function suggestLooks(input: string, seconds: number, wanted: string, http: Fetch): Promise<{ looks: Look[]; seen: string }> {
  const pictures = (await stills(input, seconds)).map(data => dataUrl(data, "image/jpeg"));
  const { strength: _, ...numbers } = NEUTRAL;
  void _;
  const raw = await askJson(
    "You are a film colourist. You get stills from one video, in order. Say in one short, plain sentence what light and colours you see, " +
    "then suggest exactly 3 clearly different looks that suit this video. Keep skin natural and faces readable. " +
    (wanted ? "The person said what they want in \"wish\": the first look does exactly that, the others are variations of it. " : "") +
    "A look is numbers. From -1 to 1 with 0 = unchanged: light (darker/brighter), contrast, saturation (-1 = black and white), warmth (cool/warm); " +
    "shadows and highlights = [red, green, blue] laid into dark and bright parts. From 0 to 1: fade (faded blacks), vignette, grain. " +
    `Most values stay between -0.5 and 0.5. If the stills are dark or already strongly coloured, go easy. Examples: ${JSON.stringify(MOODS.slice(0, 4).map(m => ({ name: m.name, ...m.grade, strength: undefined })))} ` +
    `Return ONLY JSON: {"seen": string, "looks": [{"name": 1-3 words, "why": one short plain sentence, "grade": ${JSON.stringify(numbers)}}]}`,
    { wish: wanted }, http, 90000, pictures);
  const looks = (Array.isArray(raw.looks) ? raw.looks as Record<string, unknown>[] : []).slice(0, 3)
    .map(l => ({ name: wish(l?.name).slice(0, 40) || "Look", why: wish(l?.why).slice(0, 200), grade: cleanGrade(l?.grade) }))
    .filter(l => JSON.stringify(l.grade) !== JSON.stringify(NEUTRAL));
  if (!looks.length) throw new Error("The AI did not suggest a usable look. Try again, or pick a mood yourself.");
  return { looks, seen: wish(raw.seen).slice(0, 300) };
}

/** New lips for one part of the video. Returns what it cost. */
async function fixLips(project: Project, video: Version, span: Span, input: string, output: string, http: Fetch, every: number | undefined, link: MediaLink): Promise<number> {
  const around = windowAround(span, video.seconds);
  const temporary: string[] = [];
  const name = (what: string, kind: string) => { const file = `video/${project.batch}/${what}-${Date.now().toString(36)}.${kind}`; temporary.push(file); return file; };
  try {
    const part = name("part", "mp4");
    const at = await cutPicture(input, diskPath(part), around.start, around.end);
    const key = createHash("sha256").update(JSON.stringify([video.file, video.voice, span])).digest("hex");
    const saved = editOf(project).job;
    let job: LipsJob | undefined = saved && saved.key === key && Date.now() - new Date(saved.at).getTime() < 24 * 3600_000 ? saved : undefined;
    if (!job) {
      let sound = input, from = at;
      if (video.voice) {
        sound = await onDisk(video.voice.file, "voice-only track");
        const { duration } = await probe(sound);
        if (video.voice.whole && Math.abs(duration - video.seconds) > 0.7) throw new Error(`The voice-only track lasts ${clock(duration)} but the video ${clock(video.seconds)}. ` +
          "Add one that starts and ends with the video. Nothing was charged.");
        from += video.voice.start;
      } else if (!(await probe(input)).audio) throw new Error("This video has no sound for the lips to follow. Add the voice first. Nothing was charged.");
      const said = name("said", "wav");
      await writeFile(diskPath(said), await cutSong(sound, from, around.end - at));
      await Promise.all([part, said].map(file => patiently(() => uploadMedia(file))));
      const [picture, voice] = await Promise.all([link(part, 3 * 3600), link(said, 3 * 3600)]);
      if (!picture || !voice) throw new Error("The video could not be shared with the lip-sync service. It needs the online workspace (Supabase storage). Nothing was charged.");
      const sent = job = await submitLips(picture, voice, http);
      // From here on it is paid for, whatever happens to this worker.
      await patiently(() => change(project.id, p => { p.finish.edit = { ...editOf(p), job: { ...sent, key, at: new Date().toISOString() } }; })).catch(() => undefined);
    }
    const fixed = name("fixed", "mp4");
    await writeFile(diskPath(fixed), await waitForLips(job, http, { every }));
    await patchPicture(input, diskPath(fixed), output, { at, ...span, seconds: video.seconds, width: video.width, height: video.height });
    return round((around.end - around.start) * LIPS_USD_PER_SECOND);
  } finally {
    for (const file of temporary) await removeMedia(file);
  }
}

// ------------------------------------------------------------------ gallery
const asFinish = (version: Version): Finish => ({ state: "ready", error: "", file: version.file, cost: version.cost, seconds: tenth(version.seconds), upscaled: false, started: "" });
/** Before an edit is closed: its newest version stays in the gallery. */
export async function keepEdit(project: Project): Promise<void> {
  const version = currentOf(project);
  if (version && editOf(project).current > 0) await recordGeneration(project, null, "finish", asFinish(version));
}
