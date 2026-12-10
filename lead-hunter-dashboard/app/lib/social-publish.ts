// Publishing to YouTube, X, LinkedIn, Instagram, Facebook and TikTok through their
// official APIs. Nothing here runs on its own: social-store.ts calls publish() only for
// a post a person approved, when they click Publish.
//
// Sign-in: YouTube uses Google's device sign-in; X, LinkedIn and TikTok use their own
// sign-in page and come back to /api/social/callback/<platform>; Facebook and Instagram
// use a Page access token from Meta's tools (META_PAGE_TOKEN). Tokens are kept in
// lead_data/connections/ (git-ignored), never in the database or the repo.
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { readConnection, writeConnection } from "./connections";
import type { Platform } from "./social-copy";
import { setting, settingsEnv } from "./settings";
import { currentTenant } from "./tenant";

type Fetch = typeof fetch;
export type Token = { access_token: string; refresh_token?: string; expires_at?: number; account?: string; open_id?: string };
export type Media = { kind: "none" | "image" | "video"; file: string; publicUrl?: string };
export type Published = { id: string; url: string; note?: string };

const metaVersion = () => (setting("META_GRAPH_VERSION") || "v26.0").replace(/[^v0-9.]/g, "");
const linkedinVersion = () => (setting("LINKEDIN_VERSION") || "202607").replace(/\D/g, "");

// ------------------------------------------------------------------ configuration
export function configured(platform: Platform): boolean {
  const env = settingsEnv();
  switch (platform) {
    case "youtube": return Boolean(env.GOOGLE_OAUTH_CLIENT_ID && env.GOOGLE_OAUTH_CLIENT_SECRET);
    case "x": return Boolean(env.X_CLIENT_ID);
    case "linkedin": return Boolean(env.LINKEDIN_CLIENT_ID && env.LINKEDIN_CLIENT_SECRET);
    case "tiktok": return Boolean(env.TIKTOK_CLIENT_KEY && env.TIKTOK_CLIENT_SECRET);
    case "facebook": return Boolean(env.META_PAGE_TOKEN && env.FACEBOOK_PAGE_ID);
    case "instagram": return Boolean(env.META_PAGE_TOKEN && env.INSTAGRAM_USER_ID);
  }
}

export function readToken(platform: Platform): Token | null {
  if (platform === "facebook" || platform === "instagram") {
    const page = setting("META_PAGE_TOKEN");
    return page ? { access_token: page } : null;
  }
  try { return JSON.parse(readConnection(`${platform}.json`) || "null") as Token | null; } catch { return null; }
}
export async function saveToken(platform: Platform, token: Token): Promise<void> {
  await writeConnection(`${platform}.json`, JSON.stringify(token));
}
export async function disconnect(platform: Platform): Promise<void> {
  await writeConnection(`${platform}.json`, null);
}
export const connected = (platform: Platform) => configured(platform) && Boolean(readToken(platform));

async function form(url: string, fields: Record<string, string>, post: Fetch, headers: Record<string, string> = {}) {
  const response = await post(url, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded", ...headers },
    body: new URLSearchParams(fields).toString(), signal: AbortSignal.timeout(30000),
  });
  return { status: response.status, json: await response.json().catch(() => ({})) as Record<string, unknown> };
}
const expiry = (json: Record<string, unknown>) => Date.now() + (Number(json.expires_in) || 3600) * 1000 - 60_000;

// ------------------------------------------------------------------ sign-in
// Pending browser sign-ins, keyed by the state parameter (PKCE verifier kept server-side).
type Pending = { platform: Platform; verifier: string; redirect: string; created: number; workspace: string };
// Pending sign-ins are kept with the workspace's connections, so the callback works on
// any server instance (several run at once on Vercel).
const pendingName = (state: string) => `pending/${state.replace(/[^a-z0-9_-]/gi, "").slice(0, 64)}.json`;

const pkce = () => {
  const verifier = randomBytes(48).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
};

export type SignIn = { kind: "redirect"; url: string } | { kind: "device"; user_code: string; verification_url: string; device_code: string; interval: number };

/** Start signing in. `origin` is the dashboard's own address, for the callback. */
export async function startSignIn(platform: Platform, origin: string, post: Fetch = fetch): Promise<SignIn> {
  if (!configured(platform)) throw new Error("This platform is not set up yet. Add its keys to .env.local (see the README).");
  const env = settingsEnv();
  if (platform === "youtube") {
    const { status, json } = await form("https://oauth2.googleapis.com/device/code",
      { client_id: String(env.GOOGLE_OAUTH_CLIENT_ID), scope: "https://www.googleapis.com/auth/youtube.upload" }, post);
    if (status !== 200) throw new Error(String(json.error_description || json.error || `Google returned ${status}`));
    return { kind: "device", user_code: String(json.user_code), verification_url: String(json.verification_url),
      device_code: String(json.device_code), interval: Number(json.interval) || 5 };
  }
  if (platform === "facebook" || platform === "instagram") throw new Error("Facebook and Instagram use META_PAGE_TOKEN; no sign-in is needed here.");
  const state = randomBytes(18).toString("base64url");
  const { verifier, challenge } = pkce();
  const redirect = `${origin}/api/social/callback/${platform}`;
  await writeConnection(pendingName(state), JSON.stringify({ platform, verifier, redirect, created: Date.now(), workspace: currentTenant()?.slug || "default" } satisfies Pending));
  const query = (fields: Record<string, string>) => new URLSearchParams(fields).toString().replace(/\+/g, "%20");
  if (platform === "x") {
    return { kind: "redirect", url: `https://x.com/i/oauth2/authorize?${query({ response_type: "code", client_id: String(env.X_CLIENT_ID),
      redirect_uri: redirect, scope: "tweet.read tweet.write users.read media.write offline.access", state,
      code_challenge: challenge, code_challenge_method: "S256" })}` };
  }
  if (platform === "linkedin") {
    return { kind: "redirect", url: `https://www.linkedin.com/oauth/v2/authorization?${query({ response_type: "code",
      client_id: String(env.LINKEDIN_CLIENT_ID), redirect_uri: redirect, state, scope: "openid profile w_member_social" })}` };
  }
  return { kind: "redirect", url: `https://www.tiktok.com/v2/auth/authorize/?${query({ client_key: String(env.TIKTOK_CLIENT_KEY),
    response_type: "code", scope: "user.info.basic,video.publish", redirect_uri: redirect, state,
    code_challenge: challenge, code_challenge_method: "S256" })}` };
}

/** Finish a browser sign-in from the callback's code and state. */
export async function finishSignIn(platform: Platform, code: string, state: string, post: Fetch = fetch): Promise<void> {
  let entry: Pending | undefined;
  try { entry = JSON.parse(readConnection(pendingName(state)) || "null") || undefined; } catch { entry = undefined; }
  await writeConnection(pendingName(state), null);
  if (entry && Date.now() - entry.created > 15 * 60_000) entry = undefined;
  if (!entry || entry.platform !== platform || entry.workspace !== (currentTenant()?.slug || "default")) {
    throw new Error("This sign-in link expired or was not started here. Start again.");
  }
  const env = settingsEnv();
  if (platform === "x") {
    const basic = env.X_CLIENT_SECRET ? { Authorization: `Basic ${Buffer.from(`${env.X_CLIENT_ID}:${env.X_CLIENT_SECRET}`).toString("base64")}` } : undefined;
    const { status, json } = await form("https://api.x.com/2/oauth2/token", { code, grant_type: "authorization_code",
      client_id: String(env.X_CLIENT_ID), redirect_uri: entry.redirect, code_verifier: entry.verifier }, post, basic);
    if (status !== 200) throw new Error(`X sign-in failed: ${json.error_description || json.error || status}`);
    const me = await (await post("https://api.x.com/2/users/me", { headers: { Authorization: `Bearer ${json.access_token}` } })).json().catch(() => ({})) as { data?: { username?: string } };
    await saveToken("x", { access_token: String(json.access_token), refresh_token: String(json.refresh_token || ""), expires_at: expiry(json),
      account: me.data?.username ? `@${me.data.username}` : "" });
    return;
  }
  if (platform === "linkedin") {
    const { status, json } = await form("https://www.linkedin.com/oauth/v2/accessToken", { grant_type: "authorization_code", code,
      client_id: String(env.LINKEDIN_CLIENT_ID), client_secret: String(env.LINKEDIN_CLIENT_SECRET), redirect_uri: entry.redirect }, post);
    if (status !== 200) throw new Error(`LinkedIn sign-in failed: ${json.error_description || json.error || status}`);
    const me = await (await post("https://api.linkedin.com/v2/userinfo", { headers: { Authorization: `Bearer ${json.access_token}` } })).json().catch(() => ({})) as { sub?: string; name?: string };
    if (!me.sub) throw new Error("LinkedIn did not return your member id.");
    await saveToken("linkedin", { access_token: String(json.access_token), expires_at: expiry(json), account: me.name || "", open_id: me.sub });
    return;
  }
  if (platform === "tiktok") {
    const { status, json } = await form("https://open.tiktokapis.com/v2/oauth/token/", { client_key: String(env.TIKTOK_CLIENT_KEY),
      client_secret: String(env.TIKTOK_CLIENT_SECRET), code, grant_type: "authorization_code", redirect_uri: entry.redirect,
      code_verifier: entry.verifier }, post);
    if (status !== 200 || !json.access_token) throw new Error(`TikTok sign-in failed: ${json.error_description || json.error || status}`);
    await saveToken("tiktok", { access_token: String(json.access_token), refresh_token: String(json.refresh_token || ""), expires_at: expiry(json),
      open_id: String(json.open_id || "") });
    return;
  }
  throw new Error("Unsupported platform.");
}

/** YouTube device sign-in: ask whether the person has finished. */
export async function pollDevice(deviceCode: string, post: Fetch = fetch): Promise<"pending" | "connected" | "expired"> {
  const { status, json } = await form("https://oauth2.googleapis.com/token", { client_id: String(setting("GOOGLE_OAUTH_CLIENT_ID")),
    client_secret: String(setting("GOOGLE_OAUTH_CLIENT_SECRET")), device_code: deviceCode,
    grant_type: "urn:ietf:params:oauth:grant-type:device_code" }, post);
  if (status === 200 && json.access_token) {
    await saveToken("youtube", { access_token: String(json.access_token), refresh_token: String(json.refresh_token || ""), expires_at: expiry(json), account: "YouTube" });
    return "connected";
  }
  return json.error === "authorization_pending" || json.error === "slow_down" ? "pending" : "expired";
}

/** A usable access token, refreshed when it has expired. */
export async function accessToken(platform: Platform, post: Fetch = fetch): Promise<Token> {
  const token = readToken(platform);
  if (!token) throw new Error(`${platform} is not connected. Connect it on the Social page.`);
  if (!token.expires_at || token.expires_at > Date.now()) return token;
  const env = settingsEnv();
  let result: { status: number; json: Record<string, unknown> } | null = null;
  if (platform === "youtube" && token.refresh_token) {
    result = await form("https://oauth2.googleapis.com/token", { client_id: String(env.GOOGLE_OAUTH_CLIENT_ID),
      client_secret: String(env.GOOGLE_OAUTH_CLIENT_SECRET), refresh_token: token.refresh_token, grant_type: "refresh_token" }, post);
  } else if (platform === "x" && token.refresh_token) {
    const basic = env.X_CLIENT_SECRET ? { Authorization: `Basic ${Buffer.from(`${env.X_CLIENT_ID}:${env.X_CLIENT_SECRET}`).toString("base64")}` } : undefined;
    result = await form("https://api.x.com/2/oauth2/token", { refresh_token: token.refresh_token, grant_type: "refresh_token",
      client_id: String(env.X_CLIENT_ID) }, post, basic);
  } else if (platform === "tiktok" && token.refresh_token) {
    result = await form("https://open.tiktokapis.com/v2/oauth/token/", { client_key: String(env.TIKTOK_CLIENT_KEY),
      client_secret: String(env.TIKTOK_CLIENT_SECRET), grant_type: "refresh_token", refresh_token: token.refresh_token }, post);
  }
  if (!result || result.status !== 200 || !result.json.access_token) throw new Error(`The ${platform} sign-in expired. Connect it again on the Social page.`);
  const next: Token = { ...token, access_token: String(result.json.access_token), expires_at: expiry(result.json),
    refresh_token: String(result.json.refresh_token || token.refresh_token || "") };
  await saveToken(platform, next);
  return next;
}

// ------------------------------------------------------------------ publishing
async function ok(response: Response, what: string): Promise<Record<string, unknown>> {
  const json = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok) {
    const error = json.error as { message?: string } | string | undefined;
    const detail = typeof error === "string" ? error : error?.message || json.detail || json.message || JSON.stringify(json).slice(0, 200);
    throw new Error(`${what} failed (${response.status}): ${detail}`);
  }
  return json;
}
const fileBytes = (file: string) => new Uint8Array(readFileSync(file));
const mime = (file: string) => file.endsWith(".png") ? "image/png" : file.endsWith(".jpg") || file.endsWith(".jpeg") ? "image/jpeg" : "video/mp4";
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** LinkedIn's "little text": reserved characters are escaped and #words become hashtags. */
export function linkedinText(text: string): string {
  return text.split(/(#[\p{L}\p{N}_]+)/u).map(part => part.startsWith("#") && part.length > 1
    ? `{hashtag|\\#|${part.slice(1)}}`
    : part.replace(/[\\|{}@[\]()<>#*_~]/g, ch => `\\${ch}`)).join("");
}

export async function publish(platform: Platform, post: { title: string; text: string }, media: Media,
  http: Fetch = fetch, wait = sleep): Promise<Published> {
  switch (platform) {
    case "youtube": return youtube(post, media, http);
    case "x": return x(post, media, http, wait);
    case "linkedin": return linkedin(post, media, http);
    case "facebook": return facebook(post, media, http);
    case "instagram": return instagram(post, media, http, wait);
    case "tiktok": return tiktok(post, media, http);
  }
}

async function youtube(post: { title: string; text: string }, media: Media, http: Fetch): Promise<Published> {
  if (media.kind !== "video") throw new Error("YouTube needs a video.");
  const token = await accessToken("youtube", http);
  const bytes = fileBytes(media.file);
  const privacy = ["public", "unlisted", "private"].includes(setting("YOUTUBE_PRIVACY") || "") ? setting("YOUTUBE_PRIVACY") : "public";
  const start = await http("https://www.googleapis.com/upload/youtube/v3/videos?uploadType=resumable&part=snippet,status", {
    method: "POST", headers: { Authorization: `Bearer ${token.access_token}`, "Content-Type": "application/json; charset=UTF-8",
      "X-Upload-Content-Type": "video/mp4", "X-Upload-Content-Length": String(bytes.length) },
    body: JSON.stringify({ snippet: { title: post.title, description: post.text, categoryId: "22" },
      status: { privacyStatus: privacy, selfDeclaredMadeForKids: false } }),
  });
  if (!start.ok) await ok(start, "Starting the YouTube upload");
  const location = start.headers.get("location");
  if (!location?.startsWith("https://www.googleapis.com/")) throw new Error("YouTube returned no upload address.");
  const done = await ok(await http(String(location), { method: "PUT", headers: { "Content-Type": "video/mp4" }, body: bytes }), "Uploading to YouTube");
  return { id: String(done.id), url: `https://www.youtube.com/shorts/${done.id}` };
}

async function x(post: { text: string }, media: Media, http: Fetch, wait: (ms: number) => Promise<unknown>): Promise<Published> {
  const token = await accessToken("x", http);
  const auth = { Authorization: `Bearer ${token.access_token}` };
  let mediaId = "";
  if (media.kind === "image") {
    const body = new FormData();
    body.append("media", new Blob([fileBytes(media.file)], { type: mime(media.file) }), path.basename(media.file));
    body.append("media_category", "tweet_image");
    const json = await ok(await http("https://api.x.com/2/media/upload", { method: "POST", headers: auth, body }), "Uploading the image to X");
    mediaId = String((json.data as { id: string }).id);
  } else if (media.kind === "video") {
    const bytes = fileBytes(media.file);
    const init = await ok(await http("https://api.x.com/2/media/upload/initialize", { method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify({ media_type: "video/mp4", total_bytes: bytes.length, media_category: "tweet_video" }) }), "Starting the X video upload");
    mediaId = String((init.data as { id: string }).id);
    const chunk = 4 * 1024 * 1024;
    for (let offset = 0, index = 0; offset < bytes.length; offset += chunk, index++) {
      const body = new FormData();
      body.append("media", new Blob([bytes.slice(offset, offset + chunk)], { type: "video/mp4" }), "chunk.mp4");
      body.append("segment_index", String(index));
      await ok(await http(`https://api.x.com/2/media/upload/${mediaId}/append`, { method: "POST", headers: auth, body }), "Uploading the X video");
    }
    let state = await ok(await http(`https://api.x.com/2/media/upload/${mediaId}/finalize`, { method: "POST", headers: auth }), "Finishing the X video");
    for (let i = 0; i < 30; i++) {
      const info = (state.data as { processing_info?: { state?: string; check_after_secs?: number } })?.processing_info;
      if (!info || info.state === "succeeded") break;
      if (info.state === "failed") throw new Error("X could not process the video.");
      await wait((info.check_after_secs || 3) * 1000);
      state = await ok(await http(`https://api.x.com/2/media/upload?command=STATUS&media_id=${mediaId}`, { headers: auth }), "Checking the X video");
    }
  }
  const json = await ok(await http("https://api.x.com/2/tweets", { method: "POST", headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ text: post.text, ...(mediaId ? { media: { media_ids: [mediaId] } } : {}) }) }), "Posting to X");
  const id = String((json.data as { id: string }).id);
  return { id, url: `https://x.com/i/web/status/${id}` };
}

async function linkedin(post: { text: string }, media: Media, http: Fetch): Promise<Published> {
  const token = await accessToken("linkedin", http);
  const author = `urn:li:person:${token.open_id}`;
  const headers = { Authorization: `Bearer ${token.access_token}`, "LinkedIn-Version": linkedinVersion(),
    "X-Restli-Protocol-Version": "2.0.0", "Content-Type": "application/json" };
  let content: object | undefined;
  if (media.kind === "image") {
    const init = await ok(await http("https://api.linkedin.com/rest/images?action=initializeUpload", { method: "POST", headers,
      body: JSON.stringify({ initializeUploadRequest: { owner: author } }) }), "Starting the LinkedIn image upload");
    const value = init.value as { uploadUrl: string; image: string };
    if (!value?.uploadUrl?.startsWith("https://")) throw new Error("LinkedIn returned no upload address.");
    const put = await http(value.uploadUrl, { method: "PUT", headers: { Authorization: `Bearer ${token.access_token}` }, body: fileBytes(media.file) });
    if (!put.ok) throw new Error(`Uploading the image to LinkedIn failed (${put.status}).`);
    content = { media: { id: value.image } };
  } else if (media.kind === "video") throw new Error("LinkedIn video posts are not supported yet; use an image or text.");
  const response = await http("https://api.linkedin.com/rest/posts", { method: "POST", headers, body: JSON.stringify({
    author, commentary: linkedinText(post.text), visibility: "PUBLIC", lifecycleState: "PUBLISHED", isReshareDisabledByAuthor: false,
    distribution: { feedDistribution: "MAIN_FEED", targetEntities: [], thirdPartyDistributionChannels: [] }, ...(content ? { content } : {}),
  }) });
  if (!response.ok) await ok(response, "Posting to LinkedIn");
  const id = response.headers.get("x-restli-id") || "";
  return { id, url: id ? `https://www.linkedin.com/feed/update/${id}/` : "" };
}

async function facebook(post: { text: string }, media: Media, http: Fetch): Promise<Published> {
  const token = (await accessToken("facebook", http)).access_token;
  const page = String(setting("FACEBOOK_PAGE_ID")).replace(/\D/g, "");
  if (media.kind === "none") {
    const json = await ok(await http(`https://graph.facebook.com/${metaVersion()}/${page}/feed`, { method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ message: post.text, access_token: token }).toString() }), "Posting to Facebook");
    return { id: String(json.id), url: `https://www.facebook.com/${json.id}` };
  }
  const body = new FormData();
  body.append("access_token", token);
  body.append(media.kind === "image" ? "caption" : "description", post.text);
  body.append("source", new Blob([fileBytes(media.file)], { type: mime(media.file) }), path.basename(media.file));
  const host = media.kind === "image" ? "graph.facebook.com" : "graph-video.facebook.com";
  const json = await ok(await http(`https://${host}/${metaVersion()}/${page}/${media.kind === "image" ? "photos" : "videos"}`,
    { method: "POST", body }), "Posting to Facebook");
  const id = String(json.post_id || json.id);
  return { id, url: `https://www.facebook.com/${id}` };
}

async function instagram(post: { text: string }, media: Media, http: Fetch, wait: (ms: number) => Promise<unknown>): Promise<Published> {
  const token = (await accessToken("instagram", http)).access_token;
  const user = String(setting("INSTAGRAM_USER_ID")).replace(/\D/g, "");
  const graph = `https://graph.facebook.com/${metaVersion()}`;
  const call = async (url: string, fields: Record<string, string>, what: string) => ok(await http(url, { method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ ...fields, access_token: token }).toString() }), what);
  let container: string;
  if (media.kind === "image") {
    // Instagram fetches images itself, so they must be on a public address.
    if (!media.publicUrl) throw new Error("Instagram images need a public address. Set SOCIAL_PUBLIC_BASE_URL (see the README), or post a video.");
    container = String((await call(`${graph}/${user}/media`, { image_url: media.publicUrl, caption: post.text }, "Preparing the Instagram post")).id);
  } else if (media.kind === "video") {
    const created = await call(`${graph}/${user}/media`, { media_type: "REELS", upload_type: "resumable", caption: post.text }, "Preparing the Instagram reel");
    container = String(created.id);
    const bytes = fileBytes(media.file);
    const upload = await http(`https://rupload.facebook.com/ig-api-upload/${metaVersion()}/${container}`, { method: "POST",
      headers: { Authorization: `OAuth ${token}`, offset: "0", file_size: String(bytes.length) }, body: bytes });
    await ok(upload, "Uploading the reel to Instagram");
    for (let i = 0; i < 40; i++) {
      const status = await ok(await http(`${graph}/${container}?fields=status_code&access_token=${encodeURIComponent(token)}`), "Checking the reel");
      if (status.status_code === "FINISHED") break;
      if (status.status_code === "ERROR" || status.status_code === "EXPIRED") throw new Error("Instagram could not process the video.");
      await wait(5000);
    }
  } else throw new Error("Instagram needs an image or a video.");
  const done = await call(`${graph}/${user}/media_publish`, { creation_id: container }, "Publishing on Instagram");
  return { id: String(done.id), url: "" };
}

async function tiktok(post: { text: string }, media: Media, http: Fetch): Promise<Published> {
  if (media.kind !== "video") throw new Error("TikTok needs a video.");
  const token = await accessToken("tiktok", http);
  const headers = { Authorization: `Bearer ${token.access_token}`, "Content-Type": "application/json; charset=UTF-8" };
  const creator = await ok(await http("https://open.tiktokapis.com/v2/post/publish/creator_info/query/", { method: "POST", headers }), "Reading your TikTok settings");
  const options = ((creator.data as { privacy_level_options?: string[] })?.privacy_level_options) || [];
  // Unaudited TikTok apps may only post privately.
  const privacy = options.includes("PUBLIC_TO_EVERYONE") ? "PUBLIC_TO_EVERYONE" : "SELF_ONLY";
  const size = statSync(media.file).size;
  if (size > 64 * 1024 * 1024) throw new Error("The video is larger than 64 MB.");
  const init = await ok(await http("https://open.tiktokapis.com/v2/post/publish/video/init/", { method: "POST", headers, body: JSON.stringify({
    post_info: { title: post.text.slice(0, 2200), privacy_level: privacy, disable_comment: false, disable_duet: false, disable_stitch: false },
    source_info: { source: "FILE_UPLOAD", video_size: size, chunk_size: size, total_chunk_count: 1 },
  }) }), "Starting the TikTok upload");
  const data = init.data as { publish_id: string; upload_url: string };
  if (!data?.upload_url?.startsWith("https://")) throw new Error("TikTok returned no upload address.");
  const put = await http(data.upload_url, { method: "PUT", headers: { "Content-Type": "video/mp4", "Content-Range": `bytes 0-${size - 1}/${size}` },
    body: fileBytes(media.file) });
  if (!put.ok) throw new Error(`Uploading to TikTok failed (${put.status}).`);
  return { id: data.publish_id, url: "", note: privacy === "SELF_ONLY" ? "Posted privately: TikTok allows public posts only after its app review." : undefined };
}
