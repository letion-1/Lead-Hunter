// Small workspace files (job status, discovery results, connection tokens) and media.
//
// Local mode: plain files in the workspace folder, as before.
// Postgres mode (Supabase): text files live in the workspace's workspace_files table, so
// the dashboard on Vercel and the worker on another machine see the same files. Media
// (images, videos) go to Supabase Storage. Workers still write to their own disk first
// (Python and ffmpeg need real files) and then copy the result up with syncToStore().
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { database, now, workspaceDir } from "./db";
import { known, remember } from "./row-cache";
import { usePostgres } from "./sql";
import { currentTenant } from "./tenant";

const clean = (rel: string) => {
  const normal = rel.replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normal || normal.split("/").some(part => part === ".." || part === "")) throw new Error("Invalid file path.");
  return normal;
};

/** Where a workspace file lives on this machine's disk. */
export const diskPath = (rel: string) => path.join(workspaceDir(), ...clean(rel).split("/"));

async function writeDisk(rel: string, data: string | Buffer): Promise<void> {
  const file = diskPath(rel);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, data);
}

/** A text file of the current workspace, or null when it does not exist. */
export async function readStored(rel: string): Promise<string | null> {
  if (!usePostgres()) {
    try { return await readFile(diskPath(rel), "utf8"); } catch { return null; }
  }
  return remember(`file:${clean(rel)}`, async () => {
    const row = await database().get<{ content: string }>("SELECT content FROM workspace_files WHERE path = ?", [clean(rel)]);
    return row ? row.content : null;
  });
}

/** Write a text file of the current workspace (also to local disk, where workers need it). */
export async function writeStored(rel: string, content: string): Promise<void> {
  if (!usePostgres()) { await writeDisk(rel, content); return; }
  known(`file:${clean(rel)}`, content);
  await database().run(`INSERT INTO workspace_files (path, content, updated_at) VALUES (?, ?, ?)
    ON CONFLICT (path) DO UPDATE SET content = excluded.content, updated_at = excluded.updated_at`, [clean(rel), content, now()]);
  try { await writeDisk(rel, content); } catch { /* read-only disk (Vercel): the table is the copy */ }
}

export async function removeStored(rel: string): Promise<void> {
  known(`file:${clean(rel)}`, null);
  if (usePostgres()) await database().run("DELETE FROM workspace_files WHERE path = ?", [clean(rel)]);
  await rm(diskPath(rel), { force: true }).catch(() => undefined);
}

/** Postgres mode: copy a text file a worker wrote on disk into the shared store. */
export async function syncToStore(rel: string): Promise<void> {
  if (!usePostgres()) return;
  let content: string;
  try { content = await readFile(diskPath(rel), "utf8"); } catch { return; }
  await writeStored(rel, content);
}

/** Postgres mode: put a stored text file on this machine's disk (before a worker reads it). */
export async function syncToDisk(rel: string): Promise<void> {
  if (!usePostgres()) return;
  const content = await readStored(rel);
  if (content !== null) await writeDisk(rel, content);
}

// ------------------------------------------------------------------ media (Supabase Storage)
const BUCKET = () => process.env.SUPABASE_STORAGE_BUCKET || "lead-hunter-media";
const storageReady = () => Boolean(process.env.SUPABASE_URL && process.env.SUPABASE_SERVICE_ROLE_KEY);
const objectPath = (rel: string) => `${currentTenant()?.slug || "default"}/${clean(rel)}`;

async function storage(method: string, url: string, body?: Buffer, type?: string): Promise<Response> {
  return fetch(`${String(process.env.SUPABASE_URL).replace(/\/$/, "")}/storage/v1/${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
      apikey: String(process.env.SUPABASE_SERVICE_ROLE_KEY),
      ...(type ? { "Content-Type": type } : {}),
      ...(body ? { "x-upsert": "true" } : {}),
    },
    body: body ? new Uint8Array(body) : undefined,
  });
}

let bucketChecked = false;
async function ensureBucket(): Promise<void> {
  if (bucketChecked) return;
  const found = await storage("GET", `bucket/${BUCKET()}`);
  if (!found.ok) {
    const made = await fetch(`${String(process.env.SUPABASE_URL).replace(/\/$/, "")}/storage/v1/bucket`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`, apikey: String(process.env.SUPABASE_SERVICE_ROLE_KEY), "Content-Type": "application/json" },
      body: JSON.stringify({ id: BUCKET(), name: BUCKET(), public: false }),
    });
    if (!made.ok && made.status !== 409) throw new Error(`Supabase Storage: could not create bucket (${made.status}).`);
  }
  bucketChecked = true;
}

const TYPES: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".mp4": "video/mp4", ".webp": "image/webp",
  ".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".wav": "audio/wav" };
export const mediaType = (rel: string) => TYPES[path.extname(rel).toLowerCase()] || "application/octet-stream";

/** Postgres mode: upload a media file a worker made on disk. Local mode: nothing to do. */
export async function uploadMedia(rel: string): Promise<void> {
  if (!usePostgres()) return;
  if (!storageReady()) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY so media can be stored.");
  await ensureBucket();
  const data = await readFile(diskPath(rel));
  const response = await storage("POST", `object/${BUCKET()}/${objectPath(rel)}`, data, mediaType(rel));
  if (!response.ok) throw new Error(`Supabase Storage upload failed (${response.status}).`);
}

/**
 * Postgres mode: a link the browser can PUT one file to, straight into storage, because the
 * hosted dashboard takes only a few MB per request. Null in local mode.
 */
export async function signedUploadUrl(rel: string): Promise<string | null> {
  if (!usePostgres()) return null;
  if (!storageReady()) throw new Error("Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY so media can be stored.");
  await ensureBucket();
  const response = await storage("POST", `object/upload/sign/${BUCKET()}/${objectPath(rel)}`);
  const json = await response.json().catch(() => ({})) as { url?: string };
  if (!response.ok || !json.url) throw new Error(`Supabase Storage could not prepare the upload (${response.status}).`);
  return `${String(process.env.SUPABASE_URL).replace(/\/$/, "")}/storage/v1${json.url}`;
}

/** The bytes of a media file, from disk or Supabase Storage; null when missing. */
export async function readMedia(rel: string): Promise<Buffer | null> {
  if (existsSync(diskPath(rel))) return readFile(diskPath(rel));
  if (!usePostgres() || !storageReady()) return null;
  const response = await storage("GET", `object/${BUCKET()}/${objectPath(rel)}`);
  if (!response.ok) return null;
  return Buffer.from(await response.arrayBuffer());
}

/** Does this media file exist (on disk, or in Storage in Postgres mode)? */
export async function mediaExists(rel: string): Promise<boolean> {
  if (existsSync(diskPath(rel))) return true;
  if (!usePostgres() || !storageReady()) return false;
  const response = await storage("HEAD", `object/${BUCKET()}/${objectPath(rel)}`);
  return response.ok;
}

/** Make sure a media file is on this machine's disk (for publishing from the worker). */
export async function mediaToDisk(rel: string): Promise<boolean> {
  if (existsSync(diskPath(rel))) return true;
  const data = await readMedia(rel);
  if (!data) return false;
  await writeDisk(rel, data);
  return true;
}

export async function removeMedia(rel: string): Promise<void> {
  await rm(diskPath(rel), { force: true }).catch(() => undefined);
  if (usePostgres() && storageReady()) await storage("DELETE", `object/${BUCKET()}/${objectPath(rel)}`).catch(() => undefined);
}

// The same link is given out again while most of its time is left, so a browser (and Supabase's
// own cache) recognises a video it already has instead of downloading it under a new address.
const links = new Map<string, { url: string; until: number }>();

/**
 * Postgres mode: a link to a media file that works for a few hours without signing in,
 * for services that fetch a file themselves (video upscaling). Null in local mode.
 * It works for at least three quarters of `seconds`.
 */
export async function signedMediaUrl(rel: string, seconds = 3 * 3600): Promise<string | null> {
  if (!usePostgres() || !storageReady()) return null;
  const id = `${objectPath(rel)}|${seconds}`;
  const have = links.get(id);
  if (have && have.until - Date.now() >= seconds * 750) return have.url;
  const asked = Date.now();
  const response = await fetch(`${String(process.env.SUPABASE_URL).replace(/\/$/, "")}/storage/v1/object/sign/${BUCKET()}/${objectPath(rel)}`, {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`, apikey: String(process.env.SUPABASE_SERVICE_ROLE_KEY), "Content-Type": "application/json" },
    body: JSON.stringify({ expiresIn: seconds }),
  });
  if (!response.ok) return null;
  const json = await response.json().catch(() => ({})) as { signedURL?: string };
  if (!json.signedURL) return null;
  const url = `${String(process.env.SUPABASE_URL).replace(/\/$/, "")}/storage/v1${json.signedURL}`;
  if (links.size > 2000) links.clear();
  links.set(id, { url, until: asked + seconds * 1000 });
  return url;
}
