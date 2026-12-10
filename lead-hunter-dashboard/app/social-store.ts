// Social posts: create from one idea for several platforms, edit, approve, publish.
//
// A post is published only when a person approved its exact text and media and then
// clicks Publish. Editing the text or re-rendering the media withdraws the approval.
// Each post is published at most once. Every approval, publish and failure is logged.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { database, now, pythonExe, reviewerName, rootDir } from "./lib/db";
import { diskPath, mediaExists, mediaToDisk, readStored, uploadMedia, writeStored } from "./lib/files";
import { startJob, usesWorker } from "./lib/jobs";
import {
  composeCopy, imageLines, PLATFORM_RULES, polishCopy, videoScript, withinLimit, type Language, type Platform,
} from "./lib/social-copy";
import { connected, publish, type Media } from "./lib/social-publish";
import { setting, workerEnv } from "./lib/settings";

type Fetch = typeof fetch;
export type MediaKind = "none" | "image" | "video";
export type SocialPost = {
  id: number; batch: string; platform: Platform; language: Language; topic: string; service: string; title: string; text: string;
  media_kind: MediaKind; media_path: string; status: "DRAFT" | "APPROVED" | "PUBLISHED"; approved_hash: string; approved_by: string;
  approved_at: string; published_at: string; remote_id: string; remote_url: string; created_at: string; updated_at: string;
};
export type SocialEvent = { id: number; post_id: number; action: string; actor: string; detail: string; content_hash: string; created_at: string };
export type MediaState = { state: "none" | "rendering" | "ready" | "failed"; error?: string; voice?: boolean; stock?: boolean };

export const mediaRoot = () => path.dirname(diskPath("social/x"));
const python = () => process.env.SOCIAL_PYTHON || pythonExe();
const worker = () => path.join(rootDir, "social_media.py");

// media_path is always "<batch>/<file>" written by this module; never trust anything else.
const validMedia = (mediaPath: string) => /^[a-z0-9]{12}\/(card\.png|short\.mp4)$/.test(mediaPath);
const mediaRel = (mediaPath: string) => `social/${mediaPath}`;
const statusRel = (mediaPath: string) => `social/${mediaPath}.json`;
type RenderStatus = { ok: boolean; error?: string; voice?: boolean; stock?: boolean; hash?: string };

/** The media file on this machine's disk ("" for an invalid path). */
export function mediaFile(post: Pick<SocialPost, "media_path">): string {
  return validMedia(post.media_path) ? diskPath(mediaRel(post.media_path)) : "";
}

async function renderStatus(mediaPath: string): Promise<RenderStatus | null> {
  try { return JSON.parse(await readStored(statusRel(mediaPath)) || "") as RenderStatus; } catch { return null; }
}

export async function mediaState(post: Pick<SocialPost, "media_kind" | "media_path">): Promise<MediaState> {
  if (post.media_kind === "none") return { state: "none" };
  if (!validMedia(post.media_path)) return { state: "failed", error: "No media." };
  // An empty or missing status reads as "rendering" until the renderer writes the result.
  const status = await renderStatus(post.media_path);
  if (!status) return { state: "rendering" };
  if (!status.ok) return { state: "failed", error: status.error || "Rendering failed." };
  return await mediaExists(mediaRel(post.media_path)) ? { state: "ready", voice: status.voice, stock: status.stock } : { state: "failed", error: "The file is missing." };
}

type RenderSpec = { batch: string; kind: "image" | "video"; spec: Record<string, unknown> };

/** Start rendering an image or video for a batch. Returns the media path. */
export async function renderMedia(batch: string, kind: "image" | "video", topic: string, service: string, language: Language): Promise<string> {
  const name = kind === "image" ? "card.png" : "short.mp4";
  const mediaPath = `${batch}/${name}`;
  await writeStored(statusRel(mediaPath), "");
  const spec = kind === "image"
    ? { ...imageLines(topic, service, language), format: "square" }
    : { lines: videoScript(topic, service, language).split("\n"), language, query: setting("PEXELS_QUERY") || "office teamwork business" };
  if (usesWorker()) {
    await startJob("social_render", { batch, kind, spec });
    return mediaPath;
  }
  const { specFile, output } = prepareRender({ batch, kind, spec });
  if (!existsSync(python()) || !existsSync(worker())) {
    writeFileSync(`${output}.json`, JSON.stringify({ ok: false, error: "Python or social_media.py was not found." }), "utf8");
  } else {
    const child = spawn(python(), [worker(), kind, "--spec", specFile, "--output", output], {
      cwd: rootDir, windowsHide: true, shell: false, detached: true, stdio: "ignore", env: workerEnv(),
    });
    child.unref();
  }
  return mediaPath;
}

function prepareRender({ batch, kind, spec }: RenderSpec) {
  const name = kind === "image" ? "card.png" : "short.mp4";
  const dir = path.join(mediaRoot(), batch);
  mkdirSync(dir, { recursive: true });
  const output = path.join(dir, name);
  writeFileSync(`${output}.json`, "", "utf8");
  const specFile = path.join(dir, `${kind}-spec.json`);
  writeFileSync(specFile, JSON.stringify(spec), "utf8");
  return { specFile, output, mediaPath: `${batch}/${name}` };
}

/** Worker: render, upload the file to Storage, and record the result with the file's hash. */
export async function renderJob(input: Record<string, unknown>): Promise<RenderStatus> {
  const job = input as unknown as RenderSpec;
  if (!/^[a-z0-9]{12}$/.test(job.batch) || !["image", "video"].includes(job.kind)) throw new Error("Invalid render job.");
  const { specFile, output, mediaPath } = prepareRender(job);
  let status: RenderStatus;
  if (!existsSync(python()) || !existsSync(worker())) {
    status = { ok: false, error: "Python or social_media.py was not found on the worker." };
  } else {
    await new Promise<void>(resolve => {
      const child = spawn(python(), [worker(), job.kind, "--spec", specFile, "--output", output], {
        cwd: rootDir, windowsHide: true, shell: false, stdio: "ignore", env: workerEnv(),
      });
      child.once("error", () => resolve());
      child.once("close", () => resolve());
    });
    try { status = JSON.parse(readFileSync(`${output}.json`, "utf8")) as RenderStatus; } catch { status = { ok: false, error: "Rendering stopped without a result." }; }
    if (status.ok) {
      try {
        await uploadMedia(mediaRel(mediaPath));
        status.hash = fileHash(output);
      } catch (error) {
        status = { ok: false, error: error instanceof Error ? error.message : "Upload failed." };
      }
    }
  }
  await writeStored(statusRel(mediaPath), JSON.stringify(status));
  return status;
}

function fileHash(file: string): string {
  try { return createHash("sha256").update(readFileSync(file)).digest("hex"); } catch { return ""; }
}

/** Hash of exactly what a person approves: platform, text and the media file's bytes. */
export async function postHash(post: SocialPost): Promise<string> {
  let media = "";
  if (post.media_kind !== "none") {
    // The renderer records the file's hash; a local render is hashed from the file itself.
    media = (validMedia(post.media_path) && (await renderStatus(post.media_path))?.hash) || fileHash(mediaFile(post));
  }
  return createHash("sha256").update(JSON.stringify(["social-v1", post.platform, post.language, post.title, post.text,
    post.media_kind, media])).digest("hex");
}

const asPost = (row: unknown) => ({ ...(row as object) }) as SocialPost;
export async function readPost(id: number): Promise<SocialPost | null> {
  const row = await database().get("SELECT * FROM social_posts WHERE id = ?", [id]);
  return row ? asPost(row) : null;
}
export async function listPosts(limit = 300): Promise<SocialPost[]> {
  return (await database().all("SELECT * FROM social_posts ORDER BY created_at DESC, id LIMIT ?", [limit])).map(asPost);
}
export async function events(postId: number): Promise<SocialEvent[]> {
  return (await database().all("SELECT * FROM social_events WHERE post_id = ? ORDER BY id DESC", [postId])).map(row => ({ ...(row as object) }) as SocialEvent);
}
async function event(postId: number, action: string, detail: string, hash: string): Promise<void> {
  await database().run("INSERT INTO social_events (post_id, action, actor, detail, content_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)", [postId, action, reviewerName(), detail.slice(0, 500), hash, now()]);
}
async function write(post: SocialPost): Promise<void> {
  await database().run(`UPDATE social_posts SET title = ?, text = ?, media_kind = ?, media_path = ?, status = ?, approved_hash = ?,
    approved_by = ?, approved_at = ?, published_at = ?, remote_id = ?, remote_url = ?, updated_at = ? WHERE id = ?`, [post.title, post.text, post.media_kind, post.media_path, post.status, post.approved_hash, post.approved_by, post.approved_at,
      post.published_at, post.remote_id, post.remote_url, now(), post.id]);
}

/** The media a platform gets: the chosen kind if the platform supports it, else what it needs. */
export function mediaFor(platform: Platform, wanted: MediaKind): MediaKind {
  const allowed = PLATFORM_RULES[platform].media;
  if (allowed.includes(wanted)) return wanted;
  // A platform without video gets the image card; one that needs video gets the video.
  return wanted !== "none" && allowed.includes("image") ? "image" : allowed.includes("video") ? "video" : "none";
}

export type CreateInput = { topic: string; service: string; language: Language; platforms: Platform[]; media: MediaKind; ai: boolean };

export async function createPosts(input: CreateInput, post: Fetch = fetch): Promise<SocialPost[]> {
  const batch = randomBytes(6).toString("hex");
  const kinds = new Map(input.platforms.map(platform => [platform, mediaFor(platform, input.media)]));
  const paths: Partial<Record<MediaKind, string>> = {};
  for (const kind of new Set(kinds.values())) {
    if (kind !== "none") paths[kind] = await renderMedia(batch, kind, input.topic, input.service, input.language);
  }
  const key = setting("OPENROUTER_API_KEY");
  const created: SocialPost[] = [];
  for (const platform of input.platforms) {
    let copy = composeCopy(input.topic, input.service, platform, input.language);
    if (input.ai && key) copy = (await polishCopy(copy, platform, input.language, key, setting("OPENROUTER_MODEL") || "openai/gpt-4o-mini", post)).copy;
    const kind = kinds.get(platform) as MediaKind;
    const stamp = now();
    const result = await database().get<{ id: number }>(`INSERT INTO social_posts (batch, platform, language, topic, service, title, text, media_kind, media_path, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, [batch, platform, input.language, input.topic.slice(0, 300), input.service,
      copy.title, copy.text, kind, paths[kind as "image" | "video"] || "", stamp, stamp]);
    created.push(await readPost(Number(result?.id)) as SocialPost);
  }
  return created;
}

type Outcome = { code: 200; post: SocialPost } | { code: number; error: string };
const fail = (code: number, error: string): Outcome => ({ code, error });

async function withdraw(post: SocialPost, reason: string): Promise<SocialPost> {
  if (post.status !== "APPROVED") return post;
  await event(post.id, "INVALIDATED", reason, post.approved_hash);
  return { ...post, status: "DRAFT", approved_hash: "", approved_by: "", approved_at: "" };
}

export async function savePost(id: number, title: string, text: string): Promise<Outcome> {
  const post = await readPost(id);
  if (!post) return fail(404, "Post not found.");
  if (post.status === "PUBLISHED") return fail(409, "This post is already published.");
  let next = { ...post, title: title.trim().slice(0, 100), text: text.trim().slice(0, 63000) };
  if (next.title !== post.title || next.text !== post.text) next = await withdraw(next, "Text edited after approval");
  await write(next);
  return { code: 200, post: (await readPost(id)) as SocialPost };
}

/** Render this post's media again (for example after changing the topic wording). */
export async function rerender(id: number): Promise<Outcome> {
  const post = await readPost(id);
  if (!post) return fail(404, "Post not found.");
  if (post.status === "PUBLISHED") return fail(409, "This post is already published.");
  if (post.media_kind === "none") return fail(409, "This post has no media.");
  const next = await withdraw(post, "Media rendered again");
  // Posts in the batch share the file, so their approvals are withdrawn too.
  for (const sibling of (await listPosts(1000)).filter(p => p.batch === post.batch && p.media_path === post.media_path && p.id !== id)) {
    if (sibling.status === "APPROVED") await write(await withdraw(sibling, "Media rendered again"));
  }
  await write({ ...next, media_path: await renderMedia(post.batch, post.media_kind as "image" | "video", post.topic, post.service, post.language) });
  return { code: 200, post: (await readPost(id)) as SocialPost };
}

export async function approvalBlocker(post: SocialPost): Promise<string | null> {
  if (post.status === "PUBLISHED") return "Already published.";
  const limit = withinLimit(post.platform, { title: post.title, text: post.text });
  if (limit) return limit;
  const media = await mediaState(post);
  if (media.state === "rendering") return "The media is still being made. This takes a minute or two.";
  if (media.state === "failed") return `The media could not be made: ${media.error}`;
  if (!PLATFORM_RULES[post.platform].media.includes(post.media_kind)) return `${PLATFORM_RULES[post.platform].label} cannot take this media.`;
  return null;
}

export async function approvePost(id: number, expectedHash: string): Promise<Outcome> {
  const post = await readPost(id);
  if (!post) return fail(404, "Post not found.");
  const blocker = await approvalBlocker(post);
  if (blocker) return fail(409, blocker);
  const hash = await postHash(post);
  if (hash !== expectedHash) return fail(409, "The post changed since you opened it. Reload and review it again.");
  await write({ ...post, status: "APPROVED", approved_hash: hash, approved_by: reviewerName(), approved_at: now() });
  await event(id, "APPROVED", "", hash);
  return { code: 200, post: (await readPost(id)) as SocialPost };
}

export async function revokePost(id: number): Promise<Outcome> {
  const post = await readPost(id);
  if (!post) return fail(404, "Post not found.");
  if (post.status !== "APPROVED") return fail(409, "This post is not approved.");
  await write({ ...post, status: "DRAFT", approved_hash: "", approved_by: "", approved_at: "" });
  await event(id, "REVOKED", "", post.approved_hash);
  return { code: 200, post: (await readPost(id)) as SocialPost };
}

export async function deletePost(id: number): Promise<Outcome> {
  const post = await readPost(id);
  if (!post) return fail(404, "Post not found.");
  if (post.status !== "DRAFT") return fail(409, "Only drafts can be deleted. Withdraw the approval first.");
  await database().run("DELETE FROM social_posts WHERE id = ?", [id]);
  return { code: 200, post };
}

export async function publishBlocker(post: SocialPost): Promise<string | null> {
  if (post.status === "PUBLISHED") return "Already published.";
  if (post.status !== "APPROVED" || post.approved_hash !== await postHash(post)) return "Approve the exact text and media first.";
  if (!connected(post.platform)) return `Connect ${PLATFORM_RULES[post.platform].label} first.`;
  return null;
}

const inFlight = ((globalThis as { __socialInFlight?: Set<number> }).__socialInFlight ??= new Set());

export async function publishPost(id: number, expectedHash: string, http: Fetch = fetch, wait?: (ms: number) => Promise<unknown>): Promise<Outcome & { note?: string }> {
  if (inFlight.has(id)) return fail(409, "This post is already being published.");
  inFlight.add(id);
  try {
    const post = await readPost(id);
    if (!post) return fail(404, "Post not found.");
    const blocker = await publishBlocker(post) || (post.approved_hash !== expectedHash ? "The post changed since you opened it. Reload and review it again." : null);
    if (blocker) return fail(409, blocker);
    const base = setting("SOCIAL_PUBLIC_BASE_URL")?.replace(/\/+$/, "");
    // Hosted: fetch the approved file from Storage to this server's temp folder first.
    if (post.media_kind !== "none" && !await mediaToDisk(mediaRel(post.media_path))) return fail(409, "The media file is missing. Render it again.");
    const media: Media = { kind: post.media_kind, file: mediaFile(post),
      publicUrl: base && post.media_kind === "image" && /^https:\/\//.test(base) ? `${base}/${post.media_path}` : undefined };
    try {
      const result = await publish(post.platform, { title: post.title, text: post.text }, media, http, wait);
      await write({ ...post, status: "PUBLISHED", published_at: now(), remote_id: result.id, remote_url: result.url });
      await event(id, "PUBLISHED", [result.url, result.note].filter(Boolean).join(" · "), post.approved_hash);
      return { code: 200, post: (await readPost(id)) as SocialPost, note: result.note };
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Publishing failed.";
      await event(id, "FAILED", detail, post.approved_hash);
      return fail(502, detail);
    }
  } finally {
    inFlight.delete(id);
  }
}
