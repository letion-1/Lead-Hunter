// Social posts: create from one idea for several platforms, edit, approve, publish.
//
// A post is published only when a person approved its exact text and media and then
// clicks Publish. Editing the text or re-rendering the media withdraws the approval.
// Each post is published at most once. Every approval, publish and failure is logged.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { databaseFile, getDb, now, reviewerName, rootDir } from "./lib/db";
import {
  composeCopy, imageLines, PLATFORM_RULES, polishCopy, videoScript, withinLimit, type Language, type Platform,
} from "./lib/social-copy";
import { connected, publish, type Media } from "./lib/social-publish";

type Fetch = typeof fetch;
export type MediaKind = "none" | "image" | "video";
export type SocialPost = {
  id: number; batch: string; platform: Platform; language: Language; topic: string; service: string; title: string; text: string;
  media_kind: MediaKind; media_path: string; status: "DRAFT" | "APPROVED" | "PUBLISHED"; approved_hash: string; approved_by: string;
  approved_at: string; published_at: string; remote_id: string; remote_url: string; created_at: string; updated_at: string;
};
export type SocialEvent = { id: number; post_id: number; action: string; actor: string; detail: string; content_hash: string; created_at: string };
export type MediaState = { state: "none" | "rendering" | "ready" | "failed"; error?: string; voice?: boolean; stock?: boolean };

export const mediaRoot = () => path.join(path.dirname(path.resolve(databaseFile())), "social");
const python = () => process.env.SOCIAL_PYTHON || path.join(rootDir, ".venv", "Scripts", "python.exe");
const worker = () => path.join(rootDir, "social_media.py");

export function mediaFile(post: Pick<SocialPost, "media_path">): string {
  // media_path is always "<batch>/<file>" written by this module; never trust anything else.
  if (!/^[a-z0-9]{12}\/(card\.png|short\.mp4)$/.test(post.media_path)) return "";
  return path.join(mediaRoot(), post.media_path);
}

export function mediaState(post: Pick<SocialPost, "media_kind" | "media_path">): MediaState {
  if (post.media_kind === "none") return { state: "none" };
  const file = mediaFile(post);
  if (!file) return { state: "failed", error: "No media." };
  try {
    const status = JSON.parse(readFileSync(`${file}.json`, "utf8")) as { ok: boolean; error?: string; voice?: boolean; stock?: boolean };
    if (!status.ok) return { state: "failed", error: status.error || "Rendering failed." };
    return existsSync(file) ? { state: "ready", voice: status.voice, stock: status.stock } : { state: "failed", error: "The file is missing." };
  } catch {
    return { state: "rendering" };
  }
}

/** Start rendering an image or video for a batch. Returns the media path. */
export function renderMedia(batch: string, kind: "image" | "video", topic: string, service: string, language: Language): string {
  const name = kind === "image" ? "card.png" : "short.mp4";
  const dir = path.join(mediaRoot(), batch);
  mkdirSync(dir, { recursive: true });
  const output = path.join(dir, name);
  // An empty status file reads as "rendering" until the worker writes the result.
  writeFileSync(`${output}.json`, "", "utf8");
  const spec = kind === "image"
    ? { ...imageLines(topic, service, language), format: "square" }
    : { lines: videoScript(topic, service, language).split("\n"), language, query: process.env.PEXELS_QUERY || "office teamwork business" };
  const specFile = path.join(dir, `${kind}-spec.json`);
  writeFileSync(specFile, JSON.stringify(spec), "utf8");
  if (!existsSync(python()) || !existsSync(worker())) {
    writeFileSync(`${output}.json`, JSON.stringify({ ok: false, error: "Python or social_media.py was not found." }), "utf8");
  } else {
    const child = spawn(python(), [worker(), kind, "--spec", specFile, "--output", output], {
      cwd: rootDir, windowsHide: true, shell: false, detached: true, stdio: "ignore", env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
    child.unref();
  }
  return `${batch}/${name}`;
}

function fileHash(file: string): string {
  try { return createHash("sha256").update(readFileSync(file)).digest("hex"); } catch { return ""; }
}

/** Hash of exactly what a person approves: platform, text and the media file's bytes. */
export function postHash(post: SocialPost): string {
  return createHash("sha256").update(JSON.stringify(["social-v1", post.platform, post.language, post.title, post.text,
    post.media_kind, post.media_kind === "none" ? "" : fileHash(mediaFile(post))])).digest("hex");
}

const asPost = (row: unknown) => ({ ...(row as object) }) as SocialPost;
export function readPost(id: number): SocialPost | null {
  const row = getDb().prepare("SELECT * FROM social_posts WHERE id = ?").get(id);
  return row ? asPost(row) : null;
}
export function listPosts(limit = 300): SocialPost[] {
  return getDb().prepare("SELECT * FROM social_posts ORDER BY created_at DESC, id LIMIT ?").all(limit).map(asPost);
}
export function events(postId: number): SocialEvent[] {
  return getDb().prepare("SELECT * FROM social_events WHERE post_id = ? ORDER BY id DESC").all(postId).map(row => ({ ...(row as object) }) as SocialEvent);
}
function event(postId: number, action: string, detail: string, hash: string): void {
  getDb().prepare("INSERT INTO social_events (post_id, action, actor, detail, content_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)")
    .run(postId, action, reviewerName(), detail.slice(0, 500), hash, now());
}
function write(post: SocialPost): void {
  getDb().prepare(`UPDATE social_posts SET title = ?, text = ?, media_kind = ?, media_path = ?, status = ?, approved_hash = ?,
    approved_by = ?, approved_at = ?, published_at = ?, remote_id = ?, remote_url = ?, updated_at = ? WHERE id = ?`)
    .run(post.title, post.text, post.media_kind, post.media_path, post.status, post.approved_hash, post.approved_by, post.approved_at,
      post.published_at, post.remote_id, post.remote_url, now(), post.id);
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
    if (kind !== "none") paths[kind] = renderMedia(batch, kind, input.topic, input.service, input.language);
  }
  const key = process.env.OPENROUTER_API_KEY;
  const created: SocialPost[] = [];
  for (const platform of input.platforms) {
    let copy = composeCopy(input.topic, input.service, platform, input.language);
    if (input.ai && key) copy = (await polishCopy(copy, platform, input.language, key, process.env.OPENROUTER_MODEL || "openai/gpt-4o-mini", post)).copy;
    const kind = kinds.get(platform) as MediaKind;
    const stamp = now();
    const result = getDb().prepare(`INSERT INTO social_posts (batch, platform, language, topic, service, title, text, media_kind, media_path, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(batch, platform, input.language, input.topic.slice(0, 300), input.service,
      copy.title, copy.text, kind, paths[kind as "image" | "video"] || "", stamp, stamp);
    created.push(readPost(Number(result.lastInsertRowid)) as SocialPost);
  }
  return created;
}

type Outcome = { code: 200; post: SocialPost } | { code: number; error: string };
const fail = (code: number, error: string): Outcome => ({ code, error });

function withdraw(post: SocialPost, reason: string): SocialPost {
  if (post.status !== "APPROVED") return post;
  event(post.id, "INVALIDATED", reason, post.approved_hash);
  return { ...post, status: "DRAFT", approved_hash: "", approved_by: "", approved_at: "" };
}

export function savePost(id: number, title: string, text: string): Outcome {
  const post = readPost(id);
  if (!post) return fail(404, "Post not found.");
  if (post.status === "PUBLISHED") return fail(409, "This post is already published.");
  let next = { ...post, title: title.trim().slice(0, 100), text: text.trim().slice(0, 63000) };
  if (next.title !== post.title || next.text !== post.text) next = withdraw(next, "Text edited after approval");
  write(next);
  return { code: 200, post: readPost(id) as SocialPost };
}

/** Render this post's media again (for example after changing the topic wording). */
export function rerender(id: number): Outcome {
  const post = readPost(id);
  if (!post) return fail(404, "Post not found.");
  if (post.status === "PUBLISHED") return fail(409, "This post is already published.");
  if (post.media_kind === "none") return fail(409, "This post has no media.");
  const next = withdraw(post, "Media rendered again");
  // Posts in the batch share the file, so their approvals are withdrawn too.
  for (const sibling of listPosts(1000).filter(p => p.batch === post.batch && p.media_path === post.media_path && p.id !== id)) {
    if (sibling.status === "APPROVED") write(withdraw(sibling, "Media rendered again"));
  }
  write({ ...next, media_path: renderMedia(post.batch, post.media_kind as "image" | "video", post.topic, post.service, post.language) });
  return { code: 200, post: readPost(id) as SocialPost };
}

export function approvalBlocker(post: SocialPost): string | null {
  if (post.status === "PUBLISHED") return "Already published.";
  const limit = withinLimit(post.platform, { title: post.title, text: post.text });
  if (limit) return limit;
  const media = mediaState(post);
  if (media.state === "rendering") return "The media is still being made. This takes a minute or two.";
  if (media.state === "failed") return `The media could not be made: ${media.error}`;
  if (!PLATFORM_RULES[post.platform].media.includes(post.media_kind)) return `${PLATFORM_RULES[post.platform].label} cannot take this media.`;
  return null;
}

export function approvePost(id: number, expectedHash: string): Outcome {
  const post = readPost(id);
  if (!post) return fail(404, "Post not found.");
  const blocker = approvalBlocker(post);
  if (blocker) return fail(409, blocker);
  const hash = postHash(post);
  if (hash !== expectedHash) return fail(409, "The post changed since you opened it. Reload and review it again.");
  write({ ...post, status: "APPROVED", approved_hash: hash, approved_by: reviewerName(), approved_at: now() });
  event(id, "APPROVED", "", hash);
  return { code: 200, post: readPost(id) as SocialPost };
}

export function revokePost(id: number): Outcome {
  const post = readPost(id);
  if (!post) return fail(404, "Post not found.");
  if (post.status !== "APPROVED") return fail(409, "This post is not approved.");
  write({ ...post, status: "DRAFT", approved_hash: "", approved_by: "", approved_at: "" });
  event(id, "REVOKED", "", post.approved_hash);
  return { code: 200, post: readPost(id) as SocialPost };
}

export function deletePost(id: number): Outcome {
  const post = readPost(id);
  if (!post) return fail(404, "Post not found.");
  if (post.status !== "DRAFT") return fail(409, "Only drafts can be deleted. Withdraw the approval first.");
  getDb().prepare("DELETE FROM social_posts WHERE id = ?").run(id);
  return { code: 200, post };
}

export function publishBlocker(post: SocialPost): string | null {
  if (post.status === "PUBLISHED") return "Already published.";
  if (post.status !== "APPROVED" || post.approved_hash !== postHash(post)) return "Approve the exact text and media first.";
  if (!connected(post.platform)) return `Connect ${PLATFORM_RULES[post.platform].label} first.`;
  return null;
}

const inFlight = ((globalThis as { __socialInFlight?: Set<number> }).__socialInFlight ??= new Set());

export async function publishPost(id: number, expectedHash: string, http: Fetch = fetch, wait?: (ms: number) => Promise<unknown>): Promise<Outcome & { note?: string }> {
  if (inFlight.has(id)) return fail(409, "This post is already being published.");
  inFlight.add(id);
  try {
    const post = readPost(id);
    if (!post) return fail(404, "Post not found.");
    const blocker = publishBlocker(post) || (post.approved_hash !== expectedHash ? "The post changed since you opened it. Reload and review it again." : null);
    if (blocker) return fail(409, blocker);
    const base = process.env.SOCIAL_PUBLIC_BASE_URL?.replace(/\/+$/, "");
    const media: Media = { kind: post.media_kind, file: mediaFile(post),
      publicUrl: base && post.media_kind === "image" && /^https:\/\//.test(base) ? `${base}/${post.media_path}` : undefined };
    try {
      const result = await publish(post.platform, { title: post.title, text: post.text }, media, http, wait);
      write({ ...post, status: "PUBLISHED", published_at: now(), remote_id: result.id, remote_url: result.url });
      event(id, "PUBLISHED", [result.url, result.note].filter(Boolean).join(" · "), post.approved_hash);
      return { code: 200, post: readPost(id) as SocialPost, note: result.note };
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Publishing failed.";
      event(id, "FAILED", detail, post.approved_hash);
      return fail(502, detail);
    }
  } finally {
    inFlight.delete(id);
  }
}
