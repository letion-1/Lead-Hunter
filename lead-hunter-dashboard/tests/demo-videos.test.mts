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
    assert.equal(existsSync(diskPath(videos.originalRel(link.id))), true, "the original stays, for \"Keep the whole video\"");
    assert.equal(video.checked, 2);
    assert.equal(video.cut_end, 0, "nothing cut off a video without an end card");
    const streams = execFileSync("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", diskPath(videos.videoRel(link.id))]).toString();
    assert.doesNotMatch(streams, /audio/, "no sound");

    await db.insertImportedProspects([agent(1, "Lone Star Homes")]);
    const built = await demo.buildDemo(agent(1, "").lead_number, "", offline);
    assert.equal(built.content.hero_video?.id, link.id);
    const v = `?v=${video.version}`;
    assert.equal(built.content.hero_video?.src, `/s/default/${built.slug}/video/${link.id}.mp4${v}`);
    assert.equal(built.content.photos[0].poster, true);
    assert.equal(built.content.photos[0].url, `/s/default/${built.slug}/video/${link.id}.jpg${v}`);
    assert.equal(built.content.photos.some(p => p.ai), false, "no AI picture, no cost");
    assert.equal(built.content.hero_issue, undefined);
    assert.equal((await demo.allDemos())[built.content.hero_video ? agent(1, "").lead_number : ""].hero, "video");

    const html = renderDemo(built.content, { language: "en", agency: "X" });
    assert.match(html, new RegExp(`<img src="/s/default/${built.slug}/video/${link.id}\\.jpg\\?v=\\d+"`));
    assert.match(html, new RegExp(`<video class="hero-video" data-src="/s/default/${built.slug}/video/${link.id}\\.mp4\\?v=\\d+" muted loop playsinline preload="none"`));
    assert.match(html, /\.hero\.has-video \.scrim::after/, "a deeper scrim behind the words for light video frames");
    assert.match(html, /class="hero[^"]* has-video"/, "full screen in every layout");
    assert.doesNotMatch(html, /class="hero split/, "a video never sits in the narrow split box");
    assert.match(html, /saveData/, "slow connections and data saver get the still");
    assert.doesNotMatch(html, /min-width: 861px/, "phones and tablets play it too");
    assert.match(html, /v\.pause\(\)/, "paused when scrolled away");
    assert.doesNotMatch(html, /3g/, "an ordinary slower connection (Chrome calls it 3g) still plays the video");
    assert.match(html, /'canplay',go/, "tries again once it can play");
    assert.match(html, /\.hero\.has-video \.media img\{animation:none;transform:none\}/, "the still is not zoomed, so it matches the video");
    const german = renderDemo({ ...built.content, cta_label: "Jetzt anrufen" }, { language: "en", agency: "X" });
    assert.doesNotMatch(german, /Jetzt anrufen/, "no German button on an English page");
    assert.match(german, />Call now</);
    assert.match(renderDemo({ ...built.content, cta_label: "Jetzt anrufen" }, { language: "de", agency: "X" }), /Jetzt anrufen/);
    assert.match(renderDemo({ ...built.content, cta_label: "Call to book" }, { language: "en", agency: "X" }), />Call to book</);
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

  test("a logo, end card or fade at the end is found; a camera coming to rest is not", () => {
    const fps = 10;
    // 13.6 s of house (far from the last frame), a 0.7 s dissolve, then a logo held for 3 s.
    const logo = [...Array(136)].map(() => ({ d: 52, mean: 76 })).concat([45, 33, 18, 6, 3].map(d => ({ d, mean: 40 })), [...Array(30)].map(() => ({ d: 0.5, mean: 27 })));
    assert.equal(videos.endCut(logo, fps), 13.6);
    // A fade to white over the last 0.7 s.
    const white = [...Array(120)].map(() => ({ d: 120, mean: 77 })).concat([88, 54, 20, 7, 0].map(d => ({ d, mean: 190 })));
    assert.equal(videos.endCut(white, fps), 11.9);
    // A slow camera move that ends: frames slowly get closer to the last one.
    const slow = [...Array(120)].map((_, i) => ({ d: 120 - i, mean: 80 }));
    assert.equal(videos.endCut(slow, fps), 0);
    // A short video, or one that looks the same throughout.
    assert.equal(videos.endCut([...Array(40)].map(() => ({ d: 50, mean: 50 })), fps), 0);
    assert.equal(videos.endCut([...Array(120)].map(() => ({ d: 2, mean: 50 })), fps), 0);
  });

  test("a video with a logo at the end loses the logo, and can be kept whole", { skip: !ffmpeg && "ffmpeg is not installed" }, async () => {
    const source = path.join(folder, "with-logo.mp4");
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=30:duration=7", "-f", "lavfi", "-i", "color=c=0x101830:size=640x360:rate=30:duration=3",
      "-filter_complex", "[0:v][1:v]concat=n=2:v=1[v]", "-map", "[v]", "-c:v", "libx264", "-pix_fmt", "yuv420p", source], { stdio: "ignore" });
    const link = await videos.videoUploadLink(statSync(source).size);
    await videos.addVideo(link.id, "real_estate", "With logo.mp4", readFileSync(source));
    const cut = await ready(link.id);
    assert.equal(cut.status, "ready", cut.error);
    assert.ok(cut.seconds >= 6.5 && cut.seconds <= 7.2, `cut at the end card (${cut.seconds} s)`);
    assert.ok((cut.cut_end || 0) >= 2.5, "says how much was cut off");
    await videos.remakeVideo(link.id, true);
    const whole = await ready(link.id);
    assert.ok(whole.seconds >= 9.8, `the whole video again (${whole.seconds} s)`);
    assert.equal(whole.full, true);
    assert.equal(whole.cut_end, 0);
    assert.ok((whole.version || 0) > (cut.version || 0), "a new version, so browsers don't show the old copy");
    await videos.removeVideo(link.id, 0);
  });

  test("demos made before the video play it at once, without a Rebuild, and switch when it is replaced", async () => {
    const { writeStored } = await import("../app/lib/files.ts");
    await writeStored("demos/hero-videos.json", "[]");
    await db.insertImportedProspects([agent(5, "Pecan Street Realty")]);
    const before = await demo.buildDemo(agent(5, "").lead_number, "", offline);
    assert.equal(before.content.hero_video, undefined);
    const base = { industry: "real_estate" as const, status: "ready" as const, error: "", width: 1920, height: 1080, seconds: 12, bytes: 5, added_at: "", version: 7 };
    await writeStored("demos/hero-videos.json", JSON.stringify([{ ...base, id: "vd000000000", name: "D" }]));
    const live = await demo.liveContent(before.content, before.slug);
    assert.equal(live.hero_video?.id, "vd000000000");
    assert.equal(live.photos[0].poster, true);
    assert.equal(live.hero_issue, undefined);
    assert.equal((await demo.allDemos())[agent(5, "").lead_number].hero, "video");
    assert.equal(await demo.demoVideoFile(before.slug, "vd000000000.mp4"), videos.videoRel("vd000000000"));
    assert.equal(demo.contentHash((await demo.demoFor(agent(5, "").lead_number))!.content), demo.contentHash(before.content), "nothing saved: an approved link stays valid");
    // Replaced: the old one is removed (hidden, demos used it) and a new one added.
    await writeStored("demos/hero-videos.json", JSON.stringify([{ ...base, id: "vd000000000", name: "D", hidden: true }, { ...base, id: "ve000000000", name: "E" }]));
    assert.equal((await demo.liveContent({ ...before.content, hero_video: { id: "vd000000000", src: "x" } }, before.slug)).hero_video?.id, "ve000000000");
    // Not real estate: unchanged.
    const roofer = { ...before.content, category: "Roofer", industry: undefined };
    assert.equal((await demo.liveContent(roofer, before.slug)).hero_video, undefined);
  });

  test("several videos are shared out between businesses", async () => {
    const base = { industry: "real_estate" as const, status: "ready" as const, error: "", width: 1, height: 1, seconds: 1, bytes: 1, added_at: "" };
    const { writeStored } = await import("../app/lib/files.ts");
    await writeStored("demos/hero-videos.json", JSON.stringify([{ ...base, id: "va000000000", name: "A" }, { ...base, id: "vb000000000", name: "B" },
      { ...base, id: "vc000000000", name: "C", status: "processing", bytes: 0 }]));
    const picks = new Set<string>();
    for (const slug of ["a-1", "b-2", "c-3", "d-4", "e-5", "f-6", "g-7", "h-8"]) picks.add((await videos.pickVideo("real_estate", slug))!.id);
    assert.deepEqual([...picks].sort(), ["va000000000", "vb000000000"], "only ready videos, and both get used");
    assert.equal((await videos.pickVideo("real_estate", "a-1"))!.id, (await videos.pickVideo("real_estate", "a-1"))!.id);
  });

  test("architects use the real estate video until they have their own, also demos made before", async () => {
    assert.equal(videos.industryOf("Architect"), "architecture");
    assert.equal(videos.industryOf("Custom home builder"), "architecture");
    assert.equal(videos.industryOf("Roofer"), null);
    assert.ok(["va000000000", "vb000000000"].includes((await videos.pickVideo("architecture", "smith-architects-1a2b3"))!.id));
    const old = { ...demo.templateContent(demo.factsFor({ lead_number: "9", company: "Smith Architects", category: "Architect", address: "", phone: "", email: "", website: "", google_maps: "", review_count: "", review_rating: "" } as never, null)) };
    assert.match((await demo.liveContent(old, "smith-architects-1a2b3", undefined, false)).hero_video?.src || "", /\/video\/v[ab]0+\.mp4/, "no Rebuild needed");
    const base = { industry: "architecture" as const, status: "ready" as const, error: "", width: 1, height: 1, seconds: 1, bytes: 1, added_at: "" };
    const { readStored, writeStored } = await import("../app/lib/files.ts");
    const list = JSON.parse(await readStored("demos/hero-videos.json") || "[]");
    await writeStored("demos/hero-videos.json", JSON.stringify([...list, { ...base, id: "vd000000000", name: "D" }]));
    assert.equal((await videos.pickVideo("architecture", "smith-architects-1a2b3"))!.id, "vd000000000", "their own video wins");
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
