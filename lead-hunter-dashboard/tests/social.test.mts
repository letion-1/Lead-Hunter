// Phase 7: social copy, approval and publishing (all network calls are fakes).
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-social-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");
process.env.SOCIAL_PYTHON = path.join(folder, "no-python.exe"); // media rendering is faked below

const db = await import("../app/lib/db.ts");
const copy = await import("../app/lib/social-copy.ts");
const pub = await import("../app/lib/social-publish.ts");
const store = await import("../app/social-store.ts");

type Call = { url: string; init: RequestInit };
function fake(reply: (url: string, init: RequestInit) => Response) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit = {}) => { calls.push({ url: String(url), init }); return reply(String(url), init); }) as unknown as typeof fetch;
  return { fn, calls };
}
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
const noWait = async () => undefined;

/** Pretend the worker finished rendering this post's media. */
function rendered(post: { media_path: string }) {
  const file = store.mediaFile(post);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, Buffer.from(file.endsWith(".png") ? "PNGDATA" : "MP4DATA"));
  writeFileSync(`${file}.json`, JSON.stringify({ ok: true, voice: true }));
}

beforeEach(async () => {
  db.openSqlite().exec("DELETE FROM social_posts; DELETE FROM social_events;");
  for (const key of ["X_CLIENT_ID", "META_PAGE_TOKEN", "FACEBOOK_PAGE_ID", "INSTAGRAM_USER_ID", "SOCIAL_PUBLIC_BASE_URL",
    "GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET", "LINKEDIN_CLIENT_ID", "LINKEDIN_CLIENT_SECRET", "TIKTOK_CLIENT_KEY", "TIKTOK_CLIENT_SECRET"]) delete process.env[key];
  for (const platform of copy.PLATFORMS) (await pub.disconnect(platform));
});
after(async () => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

describe("copy", () => {
  test("every platform gets copy within its limit, in the chosen language", async () => {
    for (const platform of copy.PLATFORMS) {
      for (const language of ["de", "en"] as const) {
        const c = copy.composeCopy("", "ai_receptionist", platform, language);
        assert.equal(copy.withinLimit(platform, c), null, `${platform} ${language}`);
      }
    }
    assert.match(copy.composeCopy("", "web_development", "linkedin", "de").text, /Website/);
    assert.ok(copy.composeCopy("Eine sehr lange Überschrift ".repeat(8), "custom_app", "youtube", "de").title.length <= 100);
    assert.ok(copy.composeCopy("Eine sehr lange Überschrift ".repeat(12), "custom_app", "x", "de").text.length <= 280);
  });

  test("AI wording may not add numbers, prices or links", async () => {
    const original = copy.composeCopy("", "ai_automation", "linkedin", "en");
    assert.equal(copy.acceptableCopy(original, "linkedin", { title: "", text: "Shorter, friendlier version." }), true);
    assert.equal(copy.acceptableCopy(original, "linkedin", { title: "", text: "Save 40% today!" }), false);
    assert.equal(copy.acceptableCopy(original, "linkedin", { title: "", text: "Visit https://example.com" }), false);
    assert.equal(copy.acceptableCopy(original, "x", { title: "", text: "a".repeat(300) }), false);
  });

  test("LinkedIn text escapes reserved characters and keeps hashtags", async () => {
    assert.equal(pub.linkedinText("Hi (team) #KI"), "Hi \\(team\\) {hashtag|\\#|KI}");
  });
});

describe("approval", () => {
  test("drafts per platform share one media file; approval pins text and media", async () => {
    const posts = await store.createPosts({ topic: "", service: "ai_automation", language: "de", platforms: ["linkedin", "youtube", "x"], media: "image", ai: false });
    assert.deepEqual(posts.map(p => p.media_kind), ["image", "video", "image"]);
    assert.equal(store.mediaFor("linkedin", "video"), "image");
    assert.equal(store.mediaFor("linkedin", "none"), "none");
    assert.equal(store.mediaFor("tiktok", "image"), "video");
    const [linkedin] = posts;
    assert.match(String((await store.approvalBlocker(linkedin))), /could not be made/); // the fake python does not exist
    rendered(linkedin);
    assert.equal((await store.approvalBlocker((await store.readPost(linkedin.id))!)), null);
    const hash = (await store.postHash((await store.readPost(linkedin.id))!));
    assert.equal((await store.approvePost(linkedin.id, "0".repeat(64))).code, 409);
    assert.equal((await store.approvePost(linkedin.id, hash)).code, 200);
    // Editing withdraws the approval.
    await store.savePost(linkedin.id, "", "Neuer Text #KI");
    assert.equal((await store.readPost(linkedin.id))!.status, "DRAFT");
    // So does a changed image.
    const again = (await store.postHash((await store.readPost(linkedin.id))!));
    await store.approvePost(linkedin.id, again);
    writeFileSync(store.mediaFile(linkedin), Buffer.from("OTHERPNG"));
    assert.match(String((await store.publishBlocker((await store.readPost(linkedin.id))!))), /Approve the exact/);
    assert.deepEqual((await store.events(linkedin.id)).map(e => e.action), ["APPROVED", "INVALIDATED", "APPROVED"]);
  });

  test("publishing needs approval and a connected account, and happens once", async () => {
    process.env.META_PAGE_TOKEN = "page-token";
    process.env.FACEBOOK_PAGE_ID = "123";
    const [post] = await store.createPosts({ topic: "Test", service: "web_development", language: "de", platforms: ["facebook"], media: "none", ai: false });
    const http = fake(() => json({ id: "123_456" }));
    const hash = await store.postHash(post);
    assert.equal((await store.publishPost(post.id, hash, http.fn)).code, 409);
    await store.approvePost(post.id, hash);
    const first = await store.publishPost(post.id, hash, http.fn);
    assert.equal(first.code, 200);
    assert.equal(http.calls.length, 1);
    assert.match(http.calls[0].url, /graph\.facebook\.com\/v26\.0\/123\/feed$/);
    assert.match(String(http.calls[0].init.body), /access_token=page-token/);
    assert.equal((await store.readPost(post.id))!.status, "PUBLISHED");
    assert.equal((await store.publishPost(post.id, hash, http.fn)).code, 409);
    assert.equal(http.calls.length, 1);
  });

  test("a failed publish is logged and the post stays approved", async () => {
    process.env.META_PAGE_TOKEN = "t"; process.env.FACEBOOK_PAGE_ID = "1";
    const [post] = await store.createPosts({ topic: "", service: "web_development", language: "en", platforms: ["facebook"], media: "none", ai: false });
    const hash = await store.postHash(post);
    await store.approvePost(post.id, hash);
    const failed = await store.publishPost(post.id, hash, fake(() => json({ error: { message: "Invalid token" } }, 400)).fn);
    assert.equal(failed.code, 502);
    assert.equal((await store.readPost(post.id))!.status, "APPROVED");
    assert.equal((await store.events(post.id))[0].action, "FAILED");
  });
});

describe("platforms", () => {
  const image = () => { const f = path.join(folder, "card.png"); writeFileSync(f, "PNG"); return f; };
  const video = () => { const f = path.join(folder, "short.mp4"); writeFileSync(f, "MP4"); return f; };
  const token = async (platform: Parameters<typeof pub.saveToken>[0], extra = {}) => (await pub.saveToken(platform, { access_token: "tok", expires_at: Date.now() + 3600_000, ...extra }));

  test("X: image upload, then the post", async () => {
    process.env.X_CLIENT_ID = "c"; await token("x");
    const http = fake(url => url.endsWith("/2/media/upload") ? json({ data: { id: "m1" } }) : json({ data: { id: "t1" } }));
    const result = await pub.publish("x", { title: "", text: "Hallo" }, { kind: "image", file: image() }, http.fn, noWait);
    assert.equal(result.url, "https://x.com/i/web/status/t1");
    assert.deepEqual(JSON.parse(String(http.calls[1].init.body)), { text: "Hallo", media: { media_ids: ["m1"] } });
  });

  test("YouTube: resumable upload", async () => {
    process.env.GOOGLE_OAUTH_CLIENT_ID = "g"; process.env.GOOGLE_OAUTH_CLIENT_SECRET = "s"; await token("youtube");
    const http = fake((url, init) => init.method === "POST"
      ? new Response(null, { status: 200, headers: { location: "https://www.googleapis.com/upload/youtube/v3/videos?upload_id=u" } })
      : json({ id: "vid1" }));
    const result = await pub.publish("youtube", { title: "Titel #Shorts", text: "Beschreibung" }, { kind: "video", file: video() }, http.fn);
    assert.equal(result.url, "https://www.youtube.com/shorts/vid1");
    const meta = JSON.parse(String(http.calls[0].init.body));
    assert.equal(meta.snippet.title, "Titel #Shorts");
    assert.equal(meta.status.selfDeclaredMadeForKids, false);
  });

  test("LinkedIn: image upload, post with version header", async () => {
    process.env.LINKEDIN_CLIENT_ID = "l"; process.env.LINKEDIN_CLIENT_SECRET = "s"; await token("linkedin", { open_id: "abc" });
    const http = fake(url => url.includes("initializeUpload") ? json({ value: { uploadUrl: "https://upload.linkedin.example/1", image: "urn:li:image:9" } })
      : url.includes("/rest/posts") ? new Response(null, { status: 201, headers: { "x-restli-id": "urn:li:share:7" } }) : new Response(null, { status: 201 }));
    const result = await pub.publish("linkedin", { title: "", text: "Hallo #KI" }, { kind: "image", file: image() }, http.fn);
    assert.equal(result.url, "https://www.linkedin.com/feed/update/urn:li:share:7/");
    const postCall = http.calls.find(c => c.url.includes("/rest/posts"))!;
    assert.equal((postCall.init.headers as Record<string, string>)["LinkedIn-Version"], "202607");
    const body = JSON.parse(String(postCall.init.body));
    assert.equal(body.author, "urn:li:person:abc");
    assert.deepEqual(body.content, { media: { id: "urn:li:image:9" } });
  });

  test("Instagram: images need a public address; reels upload directly", async () => {
    process.env.META_PAGE_TOKEN = "t"; process.env.INSTAGRAM_USER_ID = "17";
    await assert.rejects(async () => (await pub.publish("instagram", { title: "", text: "x" }, { kind: "image", file: image() }, fake(() => json({})).fn)), /public address/);
    const http = fake(url => url.includes("rupload") ? json({ success: true }) : url.includes("status_code") ? json({ status_code: "FINISHED" })
      : url.endsWith("media_publish") ? json({ id: "ig9" }) : json({ id: "c1" }));
    const result = await pub.publish("instagram", { title: "", text: "Reel" }, { kind: "video", file: video() }, http.fn, noWait);
    assert.equal(result.id, "ig9");
    const upload = http.calls.find(c => c.url.includes("rupload"))!;
    assert.equal(upload.url, "https://rupload.facebook.com/ig-api-upload/v26.0/c1");
  });

  test("TikTok: private until the app is reviewed", async () => {
    process.env.TIKTOK_CLIENT_KEY = "k"; process.env.TIKTOK_CLIENT_SECRET = "s"; await token("tiktok");
    const http = fake(url => url.includes("creator_info") ? json({ data: { privacy_level_options: ["SELF_ONLY"] } })
      : url.includes("video/init") ? json({ data: { publish_id: "p1", upload_url: "https://upload.tiktok.example/1" } }) : new Response(null, { status: 201 }));
    const result = await pub.publish("tiktok", { title: "", text: "Clip" }, { kind: "video", file: video() }, http.fn);
    assert.equal(result.id, "p1");
    assert.match(String(result.note), /privately/);
    assert.equal(JSON.parse(String(http.calls[1].init.body)).post_info.privacy_level, "SELF_ONLY");
  });

  test("browser sign-in uses PKCE and rejects unknown state", async () => {
    process.env.X_CLIENT_ID = "c";
    const start = await pub.startSignIn("x", "http://localhost:3200");
    assert.equal(start.kind, "redirect");
    const url = new URL((start as { url: string }).url);
    assert.equal(url.searchParams.get("redirect_uri"), "http://localhost:3200/api/social/callback/x");
    assert.equal(url.searchParams.get("code_challenge_method"), "S256");
    await assert.rejects(async () => (await pub.finishSignIn("x", "code", "not-a-state", fake(() => json({})).fn)), /expired/);
    const http = fake(url2 => url2.endsWith("/users/me") ? json({ data: { username: "intrigue" } }) : json({ access_token: "a", refresh_token: "r", expires_in: 7200 }));
    await pub.finishSignIn("x", "code", String(url.searchParams.get("state")), http.fn);
    assert.equal(pub.readToken("x")?.account, "@intrigue");
    assert.match(String(http.calls[0].init.body), /code_verifier=/);
  });
});
