// Websites service: your own hero videos for real estate demos. The worker makes a small,
// silent copy and a still; demos of that industry play it instead of an AI picture.
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-videos-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");
process.env.LEAD_HUNTER_DATA_DIR = folder;
delete process.env.OPENROUTER_API_KEY;
delete process.env.UNSPLASH_ACCESS_KEY;

const db = await import("../app/lib/db.ts");
const demo = await import("../app/lib/demo-site.ts");
const videos = await import("../app/lib/demo-videos.ts");
const { renderDemo } = await import("../app/lib/demo-render.ts");
const { rangeResponse } = await import("../app/lib/range.ts");
const { diskPath } = await import("../app/lib/files.ts");

after(async () => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

let ffmpeg = true;
try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); } catch { ffmpeg = false; }
const offline = (() => { throw new Error("no network"); }) as unknown as typeof fetch;
const agent = (n: number, company: string) => ({ lead_number: `imp-${String(n).repeat(24)}`, company, category: "Real estate agency",
  address: "100 Main St, Austin, TX 78701, United States", phone: "+1 512 555 0100", review_rating: "4.9", review_count: "88",
  google_maps: "https://maps.google.com/?cid=1", website: "" });

async function ready(id: string) {
  for (let i = 0; i < 300; i++) {
    const v = await videos.findVideo(id);
    if (v && v.status !== "processing") return v;
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error("the video was not made in time");
}

describe("hero videos for real estate demos", () => {
  test("the still comes from near the end, where the house is finished", () => {
    assert.ok(Math.abs(videos.posterAt(12.75) - 11.09) < 0.05);
    assert.ok(videos.posterAt(20) <= 19.4);
    assert.equal(videos.posterAt(1), 0);
  });

  test("which businesses count as real estate", () => {
    for (const c of ["Real estate agency", "Immobilienmakler", "Realtor", "Property management company", "Hausverwaltung", "Estate agents"]) assert.equal(videos.industryOf(c), "real_estate", c);
    for (const c of ["Dachdecker", "Plumber", "Hair salon", ""]) assert.equal(videos.industryOf(c), null, c);
  });

  test("an upload becomes a small silent copy and a still, then real estate demos play it with no AI picture", { skip: !ffmpeg && "ffmpeg is not installed" }, async () => {
    const source = path.join(folder, "upload.mp4");
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc2=size=1280x720:rate=30:duration=3", "-f", "lavfi", "-i", "sine=frequency=440:duration=3",
      "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", source], { stdio: "ignore" });
    const link = await videos.videoUploadLink(statSync(source).size);
    assert.equal(link.url, null, "locally the file goes to the dashboard itself");
    await videos.addVideo(link.id, "real_estate", "Homes at dusk.mp4", readFileSync(source));
    const video = await ready(link.id);
    assert.equal(video.status, "ready", video.error);
    assert.ok(video.bytes > 0 && video.width === 1280 && video.seconds >= 2.9);
    assert.ok(existsSync(diskPath(videos.posterRel(link.id))), "a still from the video");
    assert.equal(existsSync(diskPath(videos.originalRel(link.id))), false, "the big original is removed");
    const streams = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", diskPath(videos.videoRel(link.id))]).toString();
    assert.doesNotMatch(streams, /audio/, "no sound");

    await db.insertImportedProspects([agent(1, "Lone Star Homes")]);
    const built = await demo.buildDemo(agent(1, "").lead_number, "", offline);
    assert.equal(built.content.hero_video?.id, link.id);
    assert.equal(built.content.hero_video?.src, `/s/default/${built.slug}/video/${link.id}.mp4`);
    assert.equal(built.content.photos[0].poster, true);
    assert.equal(built.content.photos[0].url, `/s/default/${built.slug}/video/${link.id}.jpg`);
    assert.equal(built.content.photos.some(p => p.ai), false, "no AI picture, no cost");
    assert.equal(built.content.hero_issue, undefined);
    assert.equal((await demo.allDemos())[built.content.hero_video ? agent(1, "").lead_number : ""].hero, "video");

    const html = renderDemo(built.content, { language: "en", agency: "X" });
    assert.match(html, new RegExp(`<img src="/s/default/${built.slug}/video/${link.id}\\.jpg"`));
    assert.match(html, new RegExp(`<video class="hero-video" data-src="/s/default/${built.slug}/video/${link.id}\\.mp4" muted loop playsinline preload="none"`));
    assert.match(html, /\.hero\.has-video \.scrim::after/, "a deeper scrim behind the words for light video frames");
    if (built.content.layout !== "split") assert.match(html, /class="hero[^"]* has-video"/);
    assert.match(html, /saveData/, "slow connections and data saver get the still");
    assert.match(html, /min-width: 861px/, "phones get the still");
    assert.doesNotMatch(html, /<video[^>]* src=/, "the video only loads from the script");

    assert.equal(await demo.demoVideoFile(built.slug, `${link.id}.mp4`), videos.videoRel(link.id));
    assert.equal(await demo.demoVideoFile(built.slug, `${link.id}.jpg`), videos.posterRel(link.id));
    assert.equal(await demo.demoVideoFile(built.slug, "v0000000000.mp4"), null, "a video this demo does not use");
    assert.equal(await demo.demoVideoFile(built.slug, "../x.mp4"), null);

    // A rebuild keeps the video; a removed video stays for the demos that use it.
    assert.equal((await demo.buildDemo(agent(1, "").lead_number, "", offline)).content.hero_video?.id, link.id);
    await videos.removeVideo(link.id, 1);
    assert.equal((await videos.findVideo(link.id))?.hidden, true);
    assert.equal((await demo.buildDemo(agent(1, "").lead_number, "", offline)).content.hero_video?.id, link.id);
    await db.insertImportedProspects([agent(2, "Hill Country Realty")]);
    const next = await demo.buildDemo(agent(2, "").lead_number, "", offline);
    assert.equal(next.content.hero_video, undefined, "new demos no longer get a removed video");
    assert.match(next.content.hero_issue || "", /real estate hero video/);
  });

  test("several videos are shared out between businesses", async () => {
    const base = { industry: "real_estate" as const, status: "ready" as const, error: "", width: 1, height: 1, seconds: 1, bytes: 1, added_at: "" };
    const { writeStored } = await import("../app/lib/files.ts");
    await writeStored("demos/hero-videos.json", JSON.stringify([{ ...base, id: "va000000000", name: "A" }, { ...base, id: "vb000000000", name: "B" },
      { ...base, id: "vc000000000", name: "C", status: "processing" }]));
    const picks = new Set<string>();
    for (const slug of ["a-1", "b-2", "c-3", "d-4", "e-5", "f-6", "g-7", "h-8"]) picks.add((await videos.pickVideo("real_estate", slug))!.id);
    assert.deepEqual([...picks].sort(), ["va000000000", "vb000000000"], "only ready videos, and both get used");
    assert.equal((await videos.pickVideo("real_estate", "a-1"))!.id, (await videos.pickVideo("real_estate", "a-1"))!.id);
  });

  test("the words never call the homes the agent's own listings", () => {
    assert.ok(demo.unsupportedClaims("Browse our current listings in Austin.", "").length);
    assert.ok(demo.unsupportedClaims("Unsere exklusiven Objekte in Köln.", "").length);
    assert.equal(demo.unsupportedClaims("Browse our current listings in Austin.", "See our listings").length, 0, "fine when their own site says so");
    assert.equal(demo.unsupportedClaims("We help you buy and sell homes in Austin.", "").length, 0);
  });

  test("videos are served in byte ranges, as Safari needs", async () => {
    const data = Buffer.from("0123456789");
    const part = rangeResponse(data, "video/mp4", "bytes=2-5");
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), "bytes 2-5/10");
    assert.equal(Buffer.from(await part.arrayBuffer()).toString(), "2345");
    assert.equal(rangeResponse(data, "video/mp4", "bytes=8-").headers.get("content-range"), "bytes 8-9/10");
    assert.equal(rangeResponse(data, "video/mp4", "bytes=20-").status, 416);
    assert.equal(rangeResponse(data, "video/mp4", null).status, 200);
  });

  test("without a ready video a real estate demo pays for no AI picture and says what to do", async () => {
    const { writeStored } = await import("../app/lib/files.ts");
    await writeStored("demos/hero-videos.json", "[]");
    process.env.OPENROUTER_API_KEY = "test";
    let pictures = 0;
    const fake = (async (url: string) => { if (url.endsWith("/images")) pictures++; return new Response("nope", { status: 500 }); }) as unknown as typeof fetch;
    await db.insertImportedProspects([agent(3, "Bay Realty")]);
    const built = await demo.buildDemo(agent(3, "").lead_number, "", fake);
    assert.equal(pictures, 0);
    assert.match(built.content.hero_issue || "", /Add your real estate hero video under Websites > Demo websites > Hero videos/);
    // Still being made: wait for it.
    await writeStored("demos/hero-videos.json", JSON.stringify([{ id: "vd000000000", industry: "real_estate", name: "x", status: "processing", error: "", width: 0, height: 0, seconds: 0, bytes: 0, added_at: new Date().toISOString() }]));
    assert.match((await demo.buildDemo(agent(3, "").lead_number, "", fake)).content.hero_issue || "", /still being made smaller/);
    assert.equal(pictures, 0);
    // Asked for on purpose ("Make the AI picture"): then it is made.
    await demo.buildDemo(agent(3, "").lead_number, "", fake, { newPhoto: true });
    assert.equal(pictures, 1);
    delete process.env.OPENROUTER_API_KEY;
  });

  test("a video the worker never picks up is marked failed with what to do", async () => {
    const { writeStored } = await import("../app/lib/files.ts");
    const old = new Date(Date.now() - 30 * 60_000).toISOString();
    await writeStored("demos/hero-videos.json", JSON.stringify([{ id: "ve000000000", industry: "real_estate", name: "x", status: "processing", error: "", width: 0, height: 0, seconds: 0, bytes: 0, added_at: old }]));
    const [v] = await videos.refreshVideos();
    assert.equal(v.status, "failed");
    assert.match(v.error, /worker/);
    assert.equal(await videos.videoComing("real_estate"), "");
  });

  test("the trade buttons offer real estate", async () => {
    const web = await import("../app/lib/website-need.ts");
    assert.equal(web.SUGGESTED_TRADES.en[0], "real estate agent");
    assert.equal(web.SUGGESTED_TRADES.de[0], "Immobilienmakler");
  });
});
