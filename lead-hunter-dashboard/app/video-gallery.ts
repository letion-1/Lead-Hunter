// The Video studio's gallery: every picture, clip and finished video it made, with what is
// needed to make it again (prompt, model, settings, reference photos, sound).
//
// A generation is recorded when it is made (by the job, with the exact settings). Ones made
// before the gallery existed, or by a worker that was not updated yet, are added from their
// project by keepGenerations() (exact = 0: the project's settings may have changed since).
//
// Files are shared: a gallery item, a shot and another item's reference photos can all point
// at the same file. So project files are only ever deleted through releaseFiles(), which
// keeps a file as long as anything still points at it.
import { database, now } from "./lib/db";
import { removeMedia } from "./lib/files";
import { stillModelId, videoModelId } from "./lib/video-ai";
import { LIP_SYNC, openingFromReference } from "./lib/video-presets";
import { validVideoFile, type Asset, type Finish, type Project, type Shot } from "./video-store";
import { editFiles } from "./video-editor";
import { upscaleFiles } from "./video-upscale";

export type AssetKind = "picture" | "clip" | "video";
export type AssetDetails = {
  quick: boolean; model: string; aspect: string; resolution: string; seconds: number; audio: boolean; upscaled: boolean;
  /** Reference photos in the order the prompt counts them; for an animated shot the first is its picture. */
  photos: string[]; first_frame: boolean;
  /** Lip sync: the audio the clip followed and where in it the clip starts. */
  sound: string; sound_name: string; sound_start: number;
  /** Where in the project's song the clip belongs, or -1. */
  song_at: number;
};
export type GalleryAsset = {
  id: number; project_id: number; project_title: string; shot_id: string; shot_number: number; kind: AssetKind; file: string; prompt: string;
  details: AssetDetails; cost_usd: number; exact: boolean; created_at: string;
};
type Row = Omit<GalleryAsset, "id">;

const BLANK: AssetDetails = { quick: false, model: "", aspect: "9:16", resolution: "", seconds: 0, audio: false, upscaled: false, photos: [], first_frame: false,
  sound: "", sound_name: "", sound_start: 0, song_at: -1 };

function asAsset(row: unknown): GalleryAsset {
  const r = row as Record<string, unknown>;
  let details = BLANK;
  try { details = { ...BLANK, ...JSON.parse(String(r.details)) as Partial<AssetDetails> }; } catch { /* shown without details */ }
  return { ...(r as unknown as GalleryAsset), id: Number(r.id), project_id: Number(r.project_id), shot_number: Number(r.shot_number), cost_usd: Number(r.cost_usd) || 0,
    exact: Boolean(Number(r.exact)), details };
}

/** The prompt of an animated shot without the sentences quick create adds itself for the same photos and song. */
function clipPrompt(prompt: string, photos: number): string {
  const opening = openingFromReference(photos);
  let out = prompt.startsWith(opening) ? prompt.slice(opening.length) : prompt;
  if (out.endsWith(LIP_SYNC)) out = out.slice(0, -LIP_SYNC.length);
  out = out.trim();
  if (out.length === prompt.length || !photos) return out;
  return `${out} The face, clothes and objects are the ones from ${Array.from({ length: photos }, (_, n) => `@image${n + 2}`).join(", ")}.`;
}

function describe(project: Project, shot: Shot | null, kind: "still" | "clip" | "finish", asset: Asset | Finish, exact: boolean): Row {
  const set = project.settings;
  const details: AssetDetails = { ...BLANK, quick: Boolean(set.quick), aspect: set.aspect };
  let prompt = "";
  if (kind === "finish" || !shot) {
    Object.assign(details, { resolution: set.resolution, seconds: (asset as Finish).seconds, upscaled: (asset as Finish).upscaled });
  } else if (kind === "still") {
    prompt = set.quick ? shot.still_prompt : (asset as Asset).prompt;
    Object.assign(details, { model: set.image_model || stillModelId(), photos: set.faces });
  } else {
    const songAt = (asset as Asset).song_at ?? -1;
    const synced = songAt >= 0;
    Object.assign(details, { model: set.model || videoModelId(), resolution: set.resolution, seconds: shot.seconds, audio: set.audio, song_at: set.quick ? -1 : songAt });
    if (set.quick) {
      prompt = shot.beat;
      Object.assign(details, { photos: set.faces, first_frame: set.first_frame });
    } else {
      prompt = clipPrompt((asset as Asset).prompt, set.faces.length);
      Object.assign(details, { photos: [shot.still.file, ...(synced ? set.faces : [])].filter(Boolean), first_frame: true });
    }
    if (synced) Object.assign(details, { sound: set.vocals || set.song, sound_name: set.vocals ? set.vocals_name : set.song_name, sound_start: set.song_cut ? 0 : songAt });
  }
  return { project_id: project.id, project_title: project.title, shot_id: shot?.id || "", shot_number: shot ? project.shots.findIndex(s => s.id === shot.id) + 1 : 0,
    kind: kind === "still" ? "picture" : kind === "clip" ? "clip" : "video", file: asset.file, prompt, details, cost_usd: asset.cost || 0, exact,
    created_at: exact ? now() : asset.started || project.updated_at };
}

async function insert(row: Row): Promise<void> {
  await database().run(`INSERT INTO video_assets (project_id, project_title, shot_id, shot_number, kind, file, prompt, details, cost_usd, exact, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (file) DO NOTHING`,
  [row.project_id, row.project_title, row.shot_id, row.shot_number, row.kind, row.file, row.prompt, JSON.stringify(row.details), row.cost_usd, row.exact ? 1 : 0, row.created_at]);
}

/** A job just made this: keep it, with the settings the job used. */
export const recordGeneration = (project: Project, shot: Shot | null, kind: "still" | "clip" | "finish", asset: Asset | Finish) =>
  insert(describe(project, shot, kind, asset, true));

/** Add what these projects hold and the gallery does not have yet. The user's own uploads (no prompt) are not generations. */
export async function keepGenerations(projects: Project[]): Promise<void> {
  const found = projects.flatMap(project => [
    ...project.shots.flatMap(shot => [{ project, shot, kind: "still" as const, asset: shot.still }, { project, shot, kind: "clip" as const, asset: shot.clip }])
      .filter(x => x.asset.prompt.trim()),
    { project, shot: null, kind: "finish" as const, asset: project.finish },
  ]).filter(x => validVideoFile(x.asset.file));
  if (!found.length) return;
  const known = new Set((await database().all<{ file: string }>("SELECT file FROM video_assets")).map(r => r.file));
  for (const x of found) if (!known.has(x.asset.file)) await insert(describe(x.project, x.shot, x.kind, x.asset, false));
}

export async function readAsset(id: number): Promise<GalleryAsset | null> {
  if (!Number.isInteger(id) || id < 1) return null;
  const row = await database().get("SELECT * FROM video_assets WHERE id = ?", [id]);
  return row ? asAsset(row) : null;
}
export async function assetsOf(projectId: number): Promise<GalleryAsset[]> {
  return (await database().all("SELECT * FROM video_assets WHERE project_id = ?", [projectId])).map(asAsset);
}
export async function forgetAssets(ids: number[]): Promise<void> {
  for (const id of ids) await database().run("DELETE FROM video_assets WHERE id = ?", [id]);
}

/** One page of the gallery, newest first. */
export async function listAssets(filter: { kind?: string; search?: string; offset?: number; limit?: number } = {}): Promise<{ assets: GalleryAsset[]; total: number }> {
  const where: string[] = [];
  const params: (string | number)[] = [];
  if (filter.kind && ["picture", "clip", "video"].includes(filter.kind)) { where.push("kind = ?"); params.push(filter.kind); }
  const words = (filter.search || "").toLowerCase().split(/\s+/).filter(Boolean).slice(0, 8);
  for (const word of words) {
    where.push("(LOWER(prompt) LIKE ? OR LOWER(project_title) LIKE ?)");
    const like = `%${word.replace(/[%_]/g, "")}%`;
    params.push(like, like);
  }
  const condition = where.length ? ` WHERE ${where.join(" AND ")}` : "";
  const limit = Math.min(60, Math.max(1, filter.limit || 24));
  const [rows, count] = await Promise.all([
    database().all(`SELECT * FROM video_assets${condition} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`, [...params, limit, Math.max(0, filter.offset || 0)]),
    database().get<{ n: number }>(`SELECT COUNT(*) AS n FROM video_assets${condition}`, params),
  ]);
  return { assets: rows.map(asAsset), total: Number(count?.n) || 0 };
}

/** Every file a project points at. */
export const filesOf = (project: Project) => [...project.shots.flatMap(s => [s.still.file, s.clip.file]), project.finish.file,
  ...upscaleFiles(project), ...editFiles(project), project.settings.music, project.settings.song, project.settings.vocals, project.settings.voice, ...project.settings.faces];

/** Delete files nothing points at any more. Call it after the change that let go of them. */
export async function releaseFiles(files: string[]): Promise<void> {
  for (const file of new Set(files)) {
    if (!validVideoFile(file)) continue;
    // File names are unique and hold no % or _, so finding the name in the stored JSON is exact.
    const like = `%${file}%`;
    const used = await database().get("SELECT id FROM video_projects WHERE settings LIKE ? OR shots LIKE ? OR finish LIKE ? LIMIT 1", [like, like, like])
      || await database().get("SELECT id FROM video_assets WHERE file = ? OR details LIKE ? LIMIT 1", [file, like]);
    if (!used) await removeMedia(file);
  }
}
