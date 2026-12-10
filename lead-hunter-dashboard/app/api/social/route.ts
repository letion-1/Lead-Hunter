// Social posts: list, create from an idea, edit, approve, publish. Publishing needs an
// approved post and a click; see social-store.ts.
import { isServiceId } from "../../lib/outreach";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { isPlatform, PLATFORMS, PLATFORM_RULES, type Platform } from "../../lib/social-copy";
import { configured, connected, readToken } from "../../lib/social-publish";
import {
  approvalBlocker, approvePost, createPosts, deletePost, events, listPosts, mediaState, postHash, publishBlocker, publishPost,
  readPost, rerender, revokePost, savePost, type MediaKind,
} from "../../social-store";
import { setting } from "../../lib/settings";

// Publishing uploads videos, which can take a few minutes.
export const maxDuration = 300;

const HASH = /^[a-f0-9]{64}$/;

async function view(id: number) {
  const post = await readPost(id);
  if (!post) return null;
  return { ...post, content_hash: await postHash(post), media: await mediaState(post), approval_blocker: (await approvalBlocker(post)),
    publish_blocker: await publishBlocker(post), events: (await events(post.id)).slice(0, 6) };
}

function status() {
  return PLATFORMS.map(platform => ({ platform, label: PLATFORM_RULES[platform].label, media: PLATFORM_RULES[platform].media,
    configured: configured(platform), connected: connected(platform), account: readToken(platform)?.account || "" }));
}

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  return Response.json({ posts: await Promise.all((await listPosts()).map(post => view(post.id))), platforms: status(),
    aiConfigured: Boolean(setting("OPENROUTER_API_KEY")) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 80000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
  try {
    if (body.action === "create") {
      const platforms = Array.isArray(body.platforms) ? [...new Set(body.platforms.filter(isPlatform))] as Platform[] : [];
      const topic = typeof body.topic === "string" ? body.topic.trim().slice(0, 300) : "";
      const media = (["none", "image", "video"].includes(String(body.media)) ? body.media : "image") as MediaKind;
      if (!platforms.length) return Response.json({ error: "Pick at least one platform." }, { status: 400 });
      if (!isServiceId(body.service)) return Response.json({ error: "Pick a service." }, { status: 400 });
      const created = await createPosts({ topic, service: body.service, language: body.language === "en" ? "en" : "de",
        platforms, media, ai: body.ai === true });
      return Response.json({ created: await Promise.all(created.map(post => view(post.id))) });
    }
    const id = Number(body.id);
    if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Invalid post" }, { status: 400 });
    let outcome;
    switch (body.action) {
      case "save":
        if (typeof body.text !== "string") return Response.json({ error: "Invalid text" }, { status: 400 });
        outcome = await savePost(id, typeof body.title === "string" ? body.title : "", body.text); break;
      case "rerender": outcome = await rerender(id); break;
      case "revoke": outcome = await revokePost(id); break;
      case "delete": outcome = await deletePost(id); break;
      case "approve":
      case "publish": {
        if (body.confirm !== true || typeof body.content_hash !== "string" || !HASH.test(body.content_hash)) {
          return Response.json({ error: "Confirm the exact post." }, { status: 400 });
        }
        outcome = body.action === "approve" ? (await approvePost(id, body.content_hash)) : await publishPost(id, body.content_hash);
        break;
      }
      default: return Response.json({ error: "Unknown action" }, { status: 400 });
    }
    if ("error" in outcome) return Response.json({ error: outcome.error, post: await view(id) }, { status: outcome.code });
    return Response.json({ post: await view(id), note: (outcome as { note?: string }).note || "" });
  } catch (error) {
    console.error("Social request failed", error);
    return Response.json({ error: error instanceof Error ? error.message : "Request failed" }, { status: 500 });
  }
}
