// Video studio: presets, prices, the price confirmation, stills, clips and finishing with
// ffmpeg (OpenRouter is faked; ffmpeg is real when it is installed).
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-video-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");

const db = await import("../app/lib/db.ts");
const ai = await import("../app/lib/video-ai.ts");
const presets = await import("../app/lib/video-presets.ts");
const captions = await import("../app/lib/video-captions.ts");
const edit = await import("../app/lib/video-edit.ts");
const store = await import("../app/video-store.ts");
const upscale = await import("../app/video-upscale.ts");
const mp4 = await import("../app/lib/mp4.ts");
const gallery = await import("../app/video-gallery.ts");
const files = await import("../app/lib/files.ts");
const connector = await import("../app/lib/studio-connector.ts");
const mcpRoute = await import("../app/api/mcp/[[...key]]/route.ts");

const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); execFileSync("ffprobe", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("fake picture data")]);
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** A real little MP4 (colour bars with a tone), made with ffmpeg; a fake one without ffmpeg. */
function sampleClip(seconds: number, sound = true): Buffer {
  if (!hasFfmpeg) return Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from("ftypisom"), Buffer.alloc(2000)]);
  const out = path.join(folder, `sample-${seconds}-${sound}.mp4`);
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", `testsrc=size=360x640:rate=24:duration=${seconds}`,
    ...(sound ? ["-f", "lavfi", "-i", `sine=frequency=440:duration=${seconds}`] : []), "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", ...(sound ? ["-c:a", "aac"] : []), "-shortest", out], { stdio: "ignore" });
  return readFileSync(out);
}

const MODELS = { data: [
  { id: "bytedance/seedance-2.5", name: "Seedance 2.5", supported_resolutions: ["480p", "720p", "1080p"], supported_durations: [-1, 4, 5, 6, 10, 30],
    supported_frame_images: ["first_frame", "last_frame"], generate_audio: true,
    pricing_skus: { video_tokens: 0.0000107, video_tokens_1080p: 0.0000117, video_tokens_without_audio: 0.0000107 } },
  { id: "google/veo-3.1-fast", name: "Veo", supported_resolutions: ["720p", "1080p"], supported_durations: [4, 6, 8], supported_frame_images: ["first_frame"],
    generate_audio: true, pricing_skus: { duration_seconds_with_audio: "0.12", duration_seconds_with_audio_720p: "0.10" } },
  { id: "black-forest-labs/flux-video-upscale", pricing_skus: { cents_per_megapixel_second_precise: "3.5", cents_per_megapixel_second_creative: "5" } },
  { id: "alibaba/happywan", name: "HappyWan", supported_resolutions: ["480p", "720p", "1080p"], supported_durations: [2, 5, 10, 45], supported_frame_images: ["first_frame", "last_frame"], generate_audio: true,
    pricing_skus: { duration_seconds_480p: "0.05", duration_seconds_720p: "0.1", duration_seconds_1080p: "0.2", input_video_seconds_480p: "0.05" } },
  { id: "someone/text-only", name: "Text only", supported_frame_images: [], pricing_skus: { video_tokens: 0.000001 } },
] };

function fakeOpenRouter(opts: { clip?: Buffer; failVideo?: boolean } = {}) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  let jobs = 0;
  const polls = new Map<string, number>();
  const fn = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const body = init.body && typeof init.body === "string" ? JSON.parse(init.body) as Record<string, unknown> : {};
    calls.push({ url, body });
    if (url.endsWith("/videos/models")) return json(MODELS);
    if (url.endsWith("/api/v1/images")) return json({ data: [{ b64_json: PNG.toString("base64") }] });
    if (url.endsWith("/api/v1/chat/completions") && body.modalities) return json({ choices: [{ message: { images: [{ type: "image_url",
      image_url: { url: `data:image/png;base64,${PNG.toString("base64")}` } }] } }] });
    if (url.endsWith("/api/v1/chat/completions")) return json({ choices: [{ message: { content: JSON.stringify({ title: "Agent ad",
      shots: [{ beat: "A bright flat at sunrise", camera: "crane_up", seconds: 5, caption: "Ihr neues Zuhause" }, { beat: "Keys handed over", camera: "nope", seconds: 99, caption: "" }] }) } }] });
    if (url.endsWith("/api/v1/videos") && init.method === "POST") return json({ id: `job${++jobs}`, polling_url: `/api/v1/videos/job${jobs}`, status: "pending" }, 202);
    const content = /\/videos\/(job\d+)\/content/.exec(url);
    if (content) return new Response(new Uint8Array(opts.clip || sampleClip(4)), { status: 200 });
    const poll = /\/videos\/(job\d+)$/.exec(url);
    if (poll) {
      const n = (polls.get(poll[1]) || 0) + 1;
      polls.set(poll[1], n);
      if (opts.failVideo) return json({ id: poll[1], status: "failed", error: "content policy" });
      return json(n < 2 ? { id: poll[1], status: "in_progress" } : { id: poll[1], status: "completed", unsigned_urls: ["x"], usage: { cost: 0.93 } });
    }
    return json({ error: "unexpected" }, 404);
  }) as unknown as typeof fetch;
  return { fn, calls };
}

async function waitIdle(id: number, ms = 60000) {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const project = await store.readProject(id);
    if (project && !store.busy(project)) return project;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error("still busy");
}

const realFetch = globalThis.fetch;
beforeEach(() => {
  db.openSqlite().exec("DELETE FROM video_projects; DELETE FROM video_events; DELETE FROM video_assets;");
  Object.assign(process.env, { OPENROUTER_API_KEY: "k", VIDEO_STUDIO_ENABLED: "1", VIDEO_MAX_SPEND_USD: "15" });
  globalThis.fetch = realFetch;
  (globalThis as { __videoModels?: { at: number } }).__videoModels!.at = 0;
  (globalThis as { __videoModels?: { models: unknown[] } }).__videoModels!.models = [];
});
after(() => { globalThis.fetch = realFetch; db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

describe("Video studio", () => {
  test("presets build prompts with one camera move, the style and no on-screen text", () => {
    const still = presets.stillPrompt("A red sports car in a garage.", "luxury", "9:16");
    assert.match(still, /red sports car/);
    assert.match(still, /gold highlights/);
    assert.match(still, /vertical 9:16/);
    assert.match(still, /No words, letters/);
    const motion = presets.motionPrompt("The car door opens.", "orbit", "luxury");
    assert.match(motion, /orbits slowly/);
    assert.match(motion, /no on-screen text/);
    assert.equal(presets.camera("unknown").id, "push_in");
    assert.ok(presets.RECIPES.every(r => r.shots.every(s => presets.CAMERA.some(c => c.id === s.camera))));
  });

  test("prices: Seedance per video token, Veo per second, upscaling per megapixel-second", async () => {
    assert.deepEqual(ai.dimensions("720p", "9:16"), { width: 720, height: 1280 });
    assert.deepEqual(ai.dimensions("1080p", "16:9"), { width: 1920, height: 1080 });
    assert.deepEqual(ai.dimensions("720p", "1:1"), { width: 720, height: 720 });
    const { models, upscale, live } = await ai.videoModels(fakeOpenRouter().fn);
    assert.equal(live, true);
    assert.equal(models[0].id, "bytedance/seedance-2.5"); // recommended first
    assert.ok(!models.some(m => m.id === "someone/text-only"), "models that cannot start from a picture are left out");
    const seedance = models.find(m => m.id === "bytedance/seedance-2.5")!;
    // 720 x 1280 x 24 fps x 5 s / 1024 = 108,000 tokens x $0.0000107 = $1.156
    assert.equal(ai.clipCost(seedance, { seconds: 5, resolution: "720p", aspect: "9:16", audio: true }), 1.16);
    assert.equal(ai.clipCost(seedance, { seconds: 5, resolution: "1080p", aspect: "16:9", audio: true }), 2.85);
    const veo = models.find(m => m.id === "google/veo-3.1-fast")!;
    assert.equal(ai.clipCost(veo, { seconds: 8, resolution: "720p", aspect: "16:9", audio: true }), 0.8);
    assert.equal(ai.clipCost(veo, { seconds: 8, resolution: "1080p", aspect: "16:9", audio: true }), 0.96);
    assert.equal(ai.clipCost({ ...veo, pricing: { weird: 1 } }, { seconds: 8, resolution: "720p", aspect: "16:9", audio: true }), null);
    // 1440 x 2560 output = 3.69 MP x 15 s x 3.5 cents = $1.94
    assert.equal(ai.upscaleCost(upscale, 720, 1280, 15), 1.94);
    // Without a live answer the fallback list is used.
    const offline = await ai.videoModels((async () => json({}, 500)) as unknown as typeof fetch);
    (globalThis as { __videoModels?: { at: number } }).__videoModels!.at = 0;
    assert.ok(offline.models.length > 0);
  });

  test("a recipe makes shots; edits are kept within limits", async () => {
    const project = await store.createProject({ recipe: "real_estate_tour", style: "real_estate" });
    assert.equal(project.shots.length, 4);
    assert.equal(project.settings.aspect, "16:9");
    assert.equal(project.title, "Property tour");
    const next = store.applyEdits(project, { title: "  Villa  ", settings: { aspect: "9:16", resolution: "4K", style: "nope", sound: "both", model: "bad model!" },
      shots: [{ id: project.shots[1].id, seconds: 99, camera: "zzz" }, { beat: "New closing shot" }] });
    assert.equal(next.title, "Villa");
    assert.equal(next.settings.aspect, "9:16");
    assert.equal(next.settings.resolution, "720p");
    assert.equal(next.settings.style, "real_estate");
    assert.equal(next.settings.model, project.settings.model);
    assert.equal(next.shots.length, 2);
    assert.equal(next.shots[0].seconds, 30);
    assert.equal(next.shots[0].camera, "push_in");
    assert.equal(next.shots[1].beat, "New closing shot");
  });

  test("nothing runs while the studio is off, without the exact price, or above the limit", async () => {
    const { fn } = fakeOpenRouter();
    const project = await store.createProject({ recipe: "product_hero" });
    process.env.VIDEO_STUDIO_ENABLED = "";
    assert.equal(store.studioEnabled(), true, "on by default");
    process.env.VIDEO_STUDIO_ENABLED = "0";
    const off = await store.quote(project, "stills", [], fn);
    assert.match(String(off.blocker), /switched off/);
    assert.equal(off.total_usd, 0.12);
    const refused = await store.startRun(project.id, "stills", [], off.hash, fn);
    assert.equal(refused.code, 409);
    process.env.VIDEO_STUDIO_ENABLED = "1";
    const wrong = await store.startRun(project.id, "stills", [], "0".repeat(64), fn);
    assert.match("error" in wrong ? wrong.error : "", /price or the shots changed/);
    const clips = await store.quote(project, "clips", [], fn);
    assert.match(String(clips.blocker), /needs its picture first/);
    process.env.VIDEO_MAX_SPEND_USD = "0.5";
    const pricey = await store.quote(project, "stills", [], fn);
    assert.equal(pricey.blocker, null, "12 cents is under the limit");
    process.env.VIDEO_MAX_SPEND_USD = "15";
    assert.equal((await store.readProject(project.id))!.shots.every(s => s.still.state === "none"), true);
  });

  test("the AI storyboard writes shots; unknown cameras and lengths are fixed", async () => {
    const project = await store.createProject({ brief: "Instagram ad for an estate agent in Cologne" });
    const planned = await store.storyboard(project.id, fakeOpenRouter().fn);
    assert.equal(planned.title, "Agent ad");
    assert.equal(planned.shots.length, 2);
    assert.equal(planned.shots[0].camera, "crane_up");
    assert.equal(planned.shots[1].camera, "push_in");
    assert.equal(planned.shots[1].seconds, 30);
  });

  test("pictures, then clips from the pictures, with real costs recorded", async () => {
    const fake = fakeOpenRouter();
    globalThis.fetch = fake.fn;
    let project = await store.createProject({ recipe: "social_hook", style: "ugc" });
    const priced = await store.quote(project, "stills", [], fake.fn);
    assert.equal(priced.blocker, null);
    const started = await store.startRun(project.id, "stills", [], priced.hash, fake.fn);
    assert.equal(started.code, 200);
    project = await waitIdle(project.id);
    assert.ok(project.shots.every(s => s.still.state === "ready" && existsSync(files.diskPath(s.still.file))));
    assert.equal(project.spent_usd, 0.08);
    const imageCall = fake.calls.find(c => c.url.endsWith("/images"))!;
    assert.equal(imageCall.body.aspect_ratio, "9:16");
    assert.match(String(imageCall.body.prompt), /phone video look/);

    // Shot 1 is 4 s, shot 2 is 6 s on Seedance 2.5 at 720p vertical.
    const clipQuote = await store.quote(project, "clips", [], fake.fn);
    assert.equal(clipQuote.blocker, null);
    assert.equal(clipQuote.total_usd, Math.round((0.93 + 1.39) * 100) / 100);
    const result = await store.runVideoJob({ id: project.id, action: "clips", shots: clipQuote.shots }, { http: fake.fn, every: 1 });
    assert.ok(result);
    project = (await store.readProject(project.id))!;
    assert.ok(project.shots.every(s => s.clip.state === "ready" && s.clip.cost === 0.93));
    assert.equal(project.spent_usd, Math.round((0.08 + 0.93 * 2) * 100) / 100);
    // Both clips are asked for at the same time, in no fixed order.
    const submit = fake.calls.find(c => c.url.endsWith("/api/v1/videos") && c.body.duration === 4)!;
    assert.equal(submit.body.model, "bytedance/seedance-2.5");
    assert.equal(submit.body.resolution, "720p");
    assert.equal(submit.body.aspect_ratio, "9:16");
    assert.equal(submit.body.duration, 4);
    assert.equal(submit.body.generate_audio, true);
    assert.match(String((submit.body.frame_images as { image_url: { url: string } }[])[0].image_url.url), /^data:image\/png;base64,/);
    assert.match(String(submit.body.prompt), /whip pan/);

    // A new picture marks the clip as made from an older picture.
    await store.runVideoJob({ id: project.id, action: "stills", shots: [project.shots[0].id] }, { http: fake.fn });
    project = (await store.readProject(project.id))!;
    assert.match(project.shots[0].clip.error, /older picture/);
    const events = await store.events(project.id);
    assert.ok(events.some(e => e.action === "CONFIRMED"));
    assert.ok(events.some(e => e.action === "DONE" && e.cost_usd === 0.93));
  });

  test("a refused video is shown on the shot and costs nothing", async () => {
    const fake = fakeOpenRouter({ failVideo: true });
    const project = await store.createProject({});
    await store.runVideoJob({ id: project.id, action: "stills", shots: [project.shots[0].id] }, { http: fake.fn });
    await store.runVideoJob({ id: project.id, action: "clips", shots: [project.shots[0].id] }, { http: fake.fn, every: 1 });
    const after = (await store.readProject(project.id))!;
    assert.equal(after.shots[0].clip.state, "failed");
    assert.match(after.shots[0].clip.error, /content policy/);
    assert.equal(after.spent_usd, 0.04);
  });

  test("a clip that was paid for before the worker stopped is picked up, not bought again", async () => {
    const fake = fakeOpenRouter();
    const project = await store.createProject({});
    const shot = project.shots[0].id;
    const submits = () => fake.calls.filter(c => c.url.endsWith("/api/v1/videos")).length;
    await store.runVideoJob({ id: project.id, action: "stills", shots: [shot] }, { http: fake.fn });
    // The clip is made at the service, but the first download is refused by a server error.
    const broken = (async (url: string, init?: RequestInit) => /\/content/.test(String(url)) ? new Response("", { status: 503 }) : fake.fn(url, init)) as unknown as typeof fetch;
    await store.runVideoJob({ id: project.id, action: "clips", shots: [shot] }, { http: broken, every: 1 });
    let after = (await store.readProject(project.id))!;
    assert.equal(after.shots[0].clip.state, "failed");
    assert.equal(after.shots[0].clip.job?.id, "job1");
    await store.runVideoJob({ id: project.id, action: "clips", shots: [shot] }, { http: fake.fn, every: 1 });
    after = (await store.readProject(project.id))!;
    assert.equal(after.shots[0].clip.state, "ready");
    assert.equal(after.shots[0].clip.job, undefined);
    assert.equal(submits(), 1, "the paid clip was fetched, no second one was ordered");
    assert.equal(after.spent_usd.toFixed(2), "0.97");
    // Asking for the clip again after it is saved is a new clip, and so is a changed shot.
    await store.runVideoJob({ id: project.id, action: "clips", shots: [shot] }, { http: broken, every: 1 });
    assert.equal(submits(), 2);
    await store.saveProject(project.id, { shots: [{ id: shot, seconds: 7 }] });
    await store.runVideoJob({ id: project.id, action: "clips", shots: [shot] }, { http: fake.fn, every: 1 });
    assert.equal(submits(), 3);
  });

  test("a job whose step was finished or started again meanwhile makes and charges nothing", async () => {
    const fake = fakeOpenRouter();
    const project = await store.createProject({});
    await store.runVideoJob({ id: project.id, action: "stills", shots: [project.shots[0].id], started: "2026-01-01T00:00:00.000Z" }, { http: fake.fn });
    assert.equal(fake.calls.length, 0);
    assert.equal((await store.readProject(project.id))!.spent_usd, 0);
  });

  test("music files are recognised by their bytes", () => {
    assert.equal(store.musicKind(Buffer.from("ID3\u0004rest")), "mp3");
    assert.equal(store.musicKind(Buffer.concat([Buffer.from([0, 0, 0, 20]), Buffer.from("ftypM4A ")])), "m4a");
    assert.equal(store.musicKind(Buffer.from("RIFF\u0000\u0000\u0000\u0000WAVEfmt ")), "wav");
    assert.equal(store.musicKind(Buffer.from("<html>")), "");
  });

  test("finishing joins the clips, adds captions and music", { skip: !hasFfmpeg && "ffmpeg is not installed" }, async () => {
    const fake = fakeOpenRouter({ clip: sampleClip(4) });
    let project = await store.createProject({ recipe: "social_hook" });
    await store.saveProject(project.id, { settings: { resolution: "480p" } });
    await store.runVideoJob({ id: project.id, action: "stills", shots: project.shots.map(s => s.id) }, { http: fake.fn });
    await store.runVideoJob({ id: project.id, action: "clips", shots: project.shots.map(s => s.id) }, { http: fake.fn, every: 1 });
    // Replace the second clip with a silent one: the join must still keep sound in step.
    project = (await store.readProject(project.id))!;
    const { writeFileSync } = await import("node:fs");
    writeFileSync(files.diskPath(project.shots[1].clip.file), sampleClip(3, false));
    const music = path.join(folder, "music.wav");
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=frequency=220:duration=3", music], { stdio: "ignore" });
    const saved = await store.saveMusic(project.id, "track.wav", readFileSync(music));
    assert.equal(saved.code, 200);
    const finishQuote = await store.quote((await store.readProject(project.id))!, "finish", [], fake.fn);
    assert.equal(finishQuote.blocker, null);
    assert.equal(finishQuote.total_usd, 0);
    await store.runVideoJob({ id: project.id, action: "finish" }, { http: fake.fn });
    project = (await store.readProject(project.id))!;
    assert.equal(project.finish.state, "ready", project.finish.error);
    const info = await edit.probe(files.diskPath(project.finish.file));
    assert.equal(info.width, 480);
    assert.equal(info.height, 854);
    assert.ok(info.audio);
    assert.ok(Math.abs(info.duration - 7) < 0.3, `duration ${info.duration}`);
    assert.equal(project.finish.seconds, 7);
    const videos = await store.finishedVideos();
    assert.equal(videos[0].file, project.finish.file);
    assert.ok(store.projectHasFile(project, project.finish.file));
    assert.ok(!store.projectHasFile(project, "video/abcdefabcdef/other.mp4"));
  });

  test("music video captions are the shot's lyrics, one line at a time", () => {
    const beat = 'The artist raps to the camera. The "OPEN" sign glows. He raps: "On god, on God I had a vision I was famous. Momma proud and the fridge is full of pastries."';
    assert.equal(captions.quotedLyrics(beat), "On god, on God I had a vision I was famous\nMomma proud and the fridge is full of pastries");
    assert.equal(captions.quotedLyrics('He sings: “The come up is a struggle, but we will always make it in the end”'), "The come up is a struggle\nbut we will always make it in the end");
    assert.equal(captions.quotedLyrics('A neon sign says "OPEN".'), "");
    assert.equal(captions.shotCaption({ beat, caption: " My  line \n\n two " }, true), "My line\ntwo");
    assert.equal(captions.shotCaption({ beat, caption: "" }, false), "");
    const timed = captions.timedCaptions("one\na much longer second line", 10, 20);
    assert.equal(timed[0].start, 10);
    assert.equal(timed[0].end, timed[1].start);
    assert.equal(timed[1].end, 20);
    assert.ok(timed[1].end - timed[1].start > timed[0].end - timed[0].start);
    assert.deepEqual(captions.timedCaptions("", 0, 5), []);
  });

  test("music video: a song and face photos; shots fill the song back to back", async () => {
    let project = await store.createProject({ recipe: "music_promo" });
    assert.equal(project.shots.length, 3);
    assert.equal(project.settings.sound, "song");
    assert.equal(project.settings.captions, false);
    assert.equal(project.settings.style, "house_party");
    // A 60 s WAV: 44100 Hz, 16-bit stereo = 176400 bytes a second.
    const header = Buffer.alloc(44);
    header.write("RIFF", 0); header.write("WAVE", 8); header.write("fmt ", 12); header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20); header.writeUInt16LE(2, 22); header.writeUInt32LE(44100, 24); header.writeUInt32LE(176400, 28);
    header.write("data", 36); header.writeUInt32LE(176400 * 60, 40);
    assert.equal(store.wavSeconds(Buffer.concat([header, Buffer.alloc(1000)])), 1000 / 176400);
    assert.equal(store.wavSeconds(Buffer.concat([header, Buffer.alloc(176400 * 2)])), 2);
    const song = await store.saveSong(project.id, "On Gad.wav", Buffer.concat([header, Buffer.alloc(100)]), 162.2);
    assert.equal(song.code, 200);
    project = (await store.readProject(project.id))!;
    assert.equal(project.settings.song_name, "On Gad");
    assert.equal(project.settings.song_seconds, 162.2);
    assert.equal(store.isMusicVideo(project), true);

    // Pictures need a face first.
    assert.match(String((await store.quote(project, "stills")).blocker), /photo of your face/);
    assert.equal((await store.saveFace(project.id, Buffer.from("not a photo"))).code, 400);
    assert.equal((await store.saveFace(project.id, PNG)).code, 200);
    project = (await store.readProject(project.id))!;
    assert.equal(project.settings.faces.length, 1);
    assert.equal((await store.quote(project, "stills")).blocker, null);

    // Start at the hook; the shots run back to back from there.
    await store.saveProject(project.id, { settings: { song_start: 42.5 } });
    project = (await store.readProject(project.id))!;
    assert.deepEqual(store.songSpans(project), [{ start: 42.5, end: 52.5 }, { start: 52.5, end: 62.5 }, { start: 62.5, end: 72.5 }]);
    assert.equal(store.songLength(project), 30);
    // Removing a face through save works; adding one through save does not.
    await store.saveProject(project.id, { settings: { faces: [...project.settings.faces, "video/abcdefabcdef/face-x.png"] } });
    assert.equal((await store.readProject(project.id))!.settings.faces.length, 1);
    assert.ok(store.projectHasFile(project, project.settings.song) && store.projectHasFile(project, project.settings.faces[0]));
  });

  test("your own picture for a shot replaces the generated one, only in that shot", async () => {
    const made = await store.createProject({ recipe: "music_promo" });
    const [first, second] = made.shots;
    assert.equal((await store.saveShotPicture(made.id, "nope", PNG)).code, 404);
    assert.equal((await store.saveShotPicture(made.id, first.id, Buffer.from("not a picture"))).code, 400);
    const saved = await store.saveShotPicture(made.id, second.id, PNG);
    assert.equal(saved.code, 200);
    assert.match(String((saved as { note?: string }).note), /shot 2/);
    const project = (await store.readProject(made.id))!;
    assert.equal(project.shots[0].still.state, "none");
    assert.equal(project.shots[1].still.state, "ready");
    assert.ok(store.projectHasFile(project, project.shots[1].still.file));
    // It counts as the shot's picture: animating asks for no new one.
    assert.doesNotMatch(String((await store.quote(project, "clips", [second.id])).blocker), /picture/i);
    assert.match(String((await store.quote(project, "clips", [first.id])).blocker), /picture/i);
  });

  test("up to 10 reference photos: all are sent, and a model that takes fewer says so before paying", async () => {
    const fake = fakeOpenRouter();
    const made = await store.createQuick({ kind: "image", prompt: "@image1 with the chain from @image10", image_model: "google/gemini-nano-banana-3" });
    for (let n = 0; n < 10; n++) assert.equal((await store.saveFace(made.id, PNG)).code, 200);
    const eleventh = await store.saveFace(made.id, PNG);
    assert.equal(eleventh.code, 409);
    const load = async () => (await store.readProject(made.id))!;
    assert.equal((await load()).settings.faces.length, 10);
    let q = await store.quote(await load(), "stills", [], fake.fn);
    assert.equal(q.blocker, null);
    assert.doesNotMatch(q.note, /photos/);
    await store.runVideoJob({ id: made.id, action: "stills", shots: q.shots }, { http: fake.fn });
    const still = fake.calls.find(c => c.url.endsWith("/chat/completions"))!;
    const content = (still.body.messages as { content: { type: string }[] }[])[0].content;
    assert.equal(content.filter(c => c.type === "image_url").length, 10);

    // The default picture model takes them but follows about 3 well: a warning, not a stop.
    const project = await load();
    q = await store.quote({ ...project, settings: { ...project.settings, image_model: "google/gemini-2.5-flash-image" } }, "stills", project.shots.map(s => s.id), fake.fn);
    assert.equal(q.blocker, null);
    assert.match(q.note, /only about 3 well.*Nano Banana 3/);

    const video = (model: string, photos = 10) => store.quote({ ...project, settings: { ...project.settings, quick: "video", model, resolution: "720p",
      faces: project.settings.faces.slice(0, photos) } }, "clips", [], fake.fn);
    assert.equal((await video("alibaba/happywan")).blocker, null);
    assert.equal((await video("bytedance/seedance-2.5")).blocker, null);
    assert.match(String((await video("google/veo-3.1-fast")).blocker), /takes up to 3 photos and this has 10\. Remove 7/);
    assert.deepEqual(presets.photoLimit("bytedance/seedance-2.0"), { most: 9 });
    assert.equal(presets.photoLimit("someone/new-model"), null);
    assert.match(presets.openingFromReference(10), /reference images 2 to 11/);
  });

  test("planned music video shots last exactly as long as the song piece", () => {
    const shot = (seconds: number) => ({ id: `s${seconds}`, beat: "b", camera: "push_in", seconds, caption: "", still_prompt: "",
      still: { file: "", state: "none", error: "", cost: 0, prompt: "", started: "" }, clip: { file: "", state: "none", error: "", cost: 0, prompt: "", started: "" } }) as never;
    const short = [shot(10), shot(8)];
    store.fitToSong(short, 30);
    assert.equal(short.reduce((n: number, s: { seconds: number }) => n + s.seconds, 0), 30);
    const long = [shot(10), shot(10), shot(10), shot(10)];
    store.fitToSong(long, 32);
    assert.equal(long.reduce((n: number, s: { seconds: number }) => n + s.seconds, 0), 32);
    assert.ok(long.every((s: { seconds: number }) => s.seconds >= 4 && s.seconds <= 10));
  });

  test("music video stills use the face; clips get the face and their part of the song; the finish plays the song",
    { skip: !hasFfmpeg && "ffmpeg is not installed" }, async () => {
    const fake = fakeOpenRouter({ clip: sampleClip(4) });
    let project = await store.createProject({ recipe: "music_promo" });
    const songFile = path.join(folder, "song.wav");
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=frequency=330:duration=20", songFile], { stdio: "ignore" });
    await store.saveSong(project.id, "Send It.wav", readFileSync(songFile), 0);
    await store.saveFace(project.id, PNG);
    project = (await store.readProject(project.id))!;
    assert.ok(Math.abs(project.settings.song_seconds - 20) < 0.1, `song ${project.settings.song_seconds}`);
    await store.saveProject(project.id, { settings: { song_start: 6, resolution: "480p" },
      shots: project.shots.map(s => ({ id: s.id, seconds: 4 })) });
    project = (await store.readProject(project.id))!;

    await store.runVideoJob({ id: project.id, action: "stills", shots: project.shots.map(s => s.id) }, { http: fake.fn });
    const still = fake.calls.find(c => c.url.endsWith("/chat/completions") && c.body.modalities)!;
    assert.deepEqual(still.body.image_config, { aspect_ratio: "9:16" });
    const content = (still.body.messages as { content: { type: string; image_url?: { url: string } }[] }[])[0].content;
    assert.equal(content.filter(c => c.type === "image_url").length, 1);
    assert.ok(!fake.calls.some(c => c.url.endsWith("/api/v1/images")));

    const clipQuote = await store.quote((await store.readProject(project.id))!, "clips", [], fake.fn);
    assert.equal(clipQuote.blocker, null);
    assert.match(clipQuote.note, /lip-synced/);
    // A model that cannot take the song is stopped before it costs anything.
    await store.saveProject(project.id, { settings: { model: "google/veo-3.1-fast", resolution: "720p" } });
    assert.match(String((await store.quote((await store.readProject(project.id))!, "clips", [], fake.fn)).blocker), /cannot follow a song/);
    // HappyWan follows a song and has a price per second for each quality: 3 clips of 4 s.
    await store.saveProject(project.id, { settings: { model: "alibaba/happywan", resolution: "720p" } });
    const happy = await store.quote((await store.readProject(project.id))!, "clips", [], fake.fn);
    assert.equal(happy.blocker, null);
    assert.equal(happy.total_usd, 1.2);
    await store.saveProject(project.id, { settings: { model: project.settings.model, resolution: "480p" } });
    const shared: { file: string; url: string; seconds?: number; duration: number }[] = [];
    const link = async (file: string, seconds?: number) => {
      const url = `https://storage.test/${file}`;
      shared.push({ file, url, seconds, duration: (await edit.probe(files.diskPath(file))).duration });
      return url;
    };
    // Without shared storage nothing is sent, so nothing is charged.
    await store.runVideoJob({ id: project.id, action: "clips", shots: clipQuote.shots.slice(0, 1) }, { http: fake.fn, every: 1 });
    assert.match((await store.readProject(project.id))!.shots[0].clip.error, /could not be shared/);
    assert.ok(!fake.calls.some(c => c.url.endsWith("/api/v1/videos")));
    await store.runVideoJob({ id: project.id, action: "clips", shots: clipQuote.shots }, { http: fake.fn, every: 1, link });
    project = (await store.readProject(project.id))!;
    assert.deepEqual(project.shots.map(s => s.clip.song_at), [6, 10, 14]);
    const submits = fake.calls.filter(c => c.url.endsWith("/api/v1/videos"));
    assert.equal(submits.length, 3);
    for (const submit of submits) {
      const refs = submit.body.input_references as { type: string; image_url?: { url: string }; audio_url?: { url: string } }[];
      // The still, then the face. No first frame: OpenRouter would drop the song and the photos.
      assert.equal(refs.filter(r => r.type === "image_url").length, 2);
      const audio = refs.find(r => r.type === "audio_url")!;
      // A private link (OpenRouter refuses sound inside the request), to a 4 s piece that is deleted afterwards.
      const sent = shared.find(x => x.url === audio.audio_url!.url)!;
      assert.match(sent.url, /^https:\/\/storage\.test\/.*-voice-.*\.wav$/);
      assert.equal(sent.seconds, 3600);
      assert.ok(Math.abs(sent.duration - 4) < 0.15);
      assert.equal(existsSync(files.diskPath(sent.file)), false);
      assert.match(String(submit.body.prompt), /^The video opens on the picture in reference image 1.*face is the one in reference image 2\..*reference audio/);
      assert.equal(submit.body.frame_images, undefined);
    }

    // Captions ticked with nothing to show: the price check says so.
    await store.saveProject(project.id, { settings: { captions: true } });
    let check = await store.quote((await store.readProject(project.id))!, "finish", [], fake.fn);
    assert.match(check.note, /No captions will show/);
    assert.doesNotMatch(check.lines[0].label, /captions/);
    await store.saveProject(project.id, { shots: project.shots.map((s, n) => ({ id: s.id, caption: n === 1 ? "First line\nSecond line" : "" })) });
    check = await store.quote((await store.readProject(project.id))!, "finish", [], fake.fn);
    assert.match(check.note, /shot 1, 3/);
    assert.match(check.lines[0].label, /captions/);

    // The finished video is as long as the shots and plays the song.
    await store.runVideoJob({ id: project.id, action: "finish" }, { http: fake.fn });
    project = (await store.readProject(project.id))!;
    assert.equal(project.finish.state, "ready", project.finish.error);
    const info = await edit.probe(files.diskPath(project.finish.file));
    assert.ok(info.audio);
    assert.ok(Math.abs(info.duration - 12) < 0.3, `duration ${info.duration}`);
    // The words are really in the picture: dark caption box in shot 2, untouched test card in shot 1.
    const row = (at: number) => execFileSync("ffmpeg", ["-v", "error", "-ss", String(at), "-i", files.diskPath(project.finish.file), "-frames:v", "1",
      "-vf", "crop=100:20:190:664,scale=1:1", "-f", "rawvideo", "-pix_fmt", "gray", "-"])[0];
    assert.notEqual(row(5), row(1));

    // Moving the start makes the lip sync wrong: finishing is blocked until the clips are made again.
    await store.saveProject(project.id, { settings: { song_start: 8 } });
    assert.match(String((await store.quote((await store.readProject(project.id))!, "finish", [], fake.fn)).blocker), /another part of the song/);
  });

  test("vocals only: the clips follow the voice, the finished video keeps the song", { skip: !hasFfmpeg && "ffmpeg is not installed" }, async () => {
    const fake = fakeOpenRouter({ clip: sampleClip(4) });
    const project = await store.createProject({ recipe: "music_promo" });
    const tone = (name: string, source: string) => {
      const file = path.join(folder, name);
      execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", source, "-ar", "44100", "-ac", "2", file], { stdio: "ignore" });
      return readFileSync(file);
    };
    const loud = tone("full.wav", "sine=frequency=330:duration=14");
    const silent = tone("voice.wav", "anullsrc=duration=14");
    assert.equal((await store.saveVocals(project.id, "Voice.wav", silent, 0)).code, 409);
    await store.saveSong(project.id, "Song.wav", loud, 0);
    await store.saveFace(project.id, PNG);
    const short = await store.saveVocals(project.id, "Voice.wav", tone("short.wav", "anullsrc=duration=9"), 0);
    assert.match("error" in short ? short.error : "", /exactly the same song/);
    assert.equal((await store.saveVocals(project.id, "Voice.wav", silent, 0)).code, 200);
    await store.saveProject(project.id, { settings: { resolution: "480p" }, shots: project.shots.map(s => ({ id: s.id, seconds: 4 })) });
    let now = (await store.readProject(project.id))!;
    assert.ok(store.projectHasFile(now, now.settings.vocals));
    await store.runVideoJob({ id: project.id, action: "stills", shots: now.shots.map(s => s.id) }, { http: fake.fn });

    const sent: Buffer[] = [];
    const link = async (file: string) => { sent.push(readFileSync(files.diskPath(file))); return `https://storage.test/${file}`; };
    const clips = async () => { sent.length = 0; await store.runVideoJob({ id: project.id, action: "clips", shots: [now.shots[1].id] }, { http: fake.fn, every: 1, link }); };
    const hasSound = (wav: Buffer) => wav.subarray(200).some(b => b !== 0);
    await clips();
    assert.equal(sent.length, 1);
    assert.equal(hasSound(sent[0]), false, "the clip follows the vocals file");
    // The gallery remembers the voice, where it starts and every photo, without the sentences quick create adds itself.
    const kept = (await gallery.listAssets({ kind: "clip" })).assets[0];
    const after = (await store.readProject(project.id))!;
    assert.deepEqual([kept.details.sound, kept.details.sound_start], [after.settings.vocals, after.shots[1].clip.song_at]);
    assert.deepEqual(kept.details.photos, [after.shots[1].still.file, ...after.settings.faces]);
    assert.ok(!kept.prompt.includes(presets.LIP_SYNC) && !kept.prompt.startsWith("The video opens on"));
    assert.match(kept.prompt, /@image2/);

    // An MP3 the online dashboard could not measure is still caught before anything is paid.
    const paid = fake.calls.filter(c => c.url.endsWith("/api/v1/videos")).length;
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "sine=duration=9", path.join(folder, "short.mp3")], { stdio: "ignore" });
    assert.equal((await store.saveVocals(project.id, "Short.mp3", readFileSync(path.join(folder, "short.mp3")), 0)).code, 200);
    await clips();
    assert.match((await store.readProject(project.id))!.shots[1].clip.error, /exactly the same song.*Nothing was charged/);
    assert.equal(fake.calls.filter(c => c.url.endsWith("/api/v1/videos")).length, paid);

    // Without vocals the clips follow the song again, and the vocals file is gone.
    now = (await store.readProject(project.id))!;
    const old = now.settings.vocals;
    await store.saveProject(project.id, { settings: { vocals: "" } });
    assert.equal(existsSync(files.diskPath(old)), false);
    await clips();
    assert.equal(hasSound(sent[0]), true);

    // A new song drops the old song's vocals.
    await store.saveVocals(project.id, "Voice.wav", silent, 0);
    await store.saveSong(project.id, "Other.wav", loud, 0);
    assert.equal((await store.readProject(project.id))!.settings.vocals, "");
  });

  test("joining a music video keeps every clip exactly as long as its part of the song", { skip: !hasFfmpeg && "ffmpeg is not installed" }, async () => {
    const files = [4.3, 3.8].map((seconds, n) => {
      const file = path.join(folder, `drift-${n}.mp4`);
      execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", `testsrc=size=180x320:rate=24:duration=${seconds}`, "-pix_fmt", "yuv420p", file], { stdio: "ignore" });
      return file;
    });
    const out = path.join(folder, "drift-out.mp4");
    const spans = await edit.stitch(files, out, { width: 180, height: 320 }, [4, 4]);
    assert.deepEqual(spans, [{ start: 0, end: 4 }, { start: 4, end: 8 }]);
    assert.ok(Math.abs((await edit.probe(out)).duration - 8) < 0.06);
  });

  test("quick create: a picture from a chosen model, and a video straight from photos and cut audio", async () => {
    const fake = fakeOpenRouter();
    // Picture: the chosen model, through chat completions, with the photo.
    let pic = await store.createQuick({ kind: "image", prompt: "A man in a cream suit on a rooftop", aspect: "4:3", image_model: "openai/gpt-image-1" });
    assert.equal(pic.settings.quick, "image");
    assert.equal(pic.shots.length, 1);
    await store.saveFace(pic.id, PNG);
    pic = (await store.readProject(pic.id))!;
    const picQuote = await store.quote(pic, "stills", [], fake.fn);
    assert.equal(picQuote.blocker, null);
    await store.runVideoJob({ id: pic.id, action: "stills", shots: picQuote.shots }, { http: fake.fn });
    pic = (await store.readProject(pic.id))!;
    assert.equal(pic.shots[0].still.state, "ready", pic.shots[0].still.error);
    const still = fake.calls.find(c => c.url.endsWith("/chat/completions") && c.body.modalities)!;
    assert.equal(still.body.model, "openai/gpt-image-1");
    assert.deepEqual(still.body.image_config, { aspect_ratio: "4:3" });
    assert.match(JSON.stringify(still.body.messages), /cream suit/);

    // Video: no picture step; the first photo is the first frame, the second a reference, the audio is sent as cut.
    let vid = await store.createQuick({ kind: "video", prompt: "He raps to the crowd", aspect: "9:16", seconds: 6, resolution: "480p", first_frame: true });
    assert.equal(vid.settings.resolution, "480p");
    assert.match(String((await store.quote(vid, "clips", [], fake.fn)).blocker), /photo the video starts from/);
    await store.saveFace(vid.id, PNG);
    await store.saveFace(vid.id, PNG);
    const header = Buffer.alloc(44);
    header.write("RIFF", 0); header.write("WAVE", 8); header.write("fmt ", 12); header.writeUInt32LE(16, 16);
    header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22); header.writeUInt32LE(8000, 24); header.writeUInt32LE(16000, 28);
    header.write("data", 36); header.writeUInt32LE(16000 * 6, 40);
    await store.saveSong(vid.id, "Push Song.wav", Buffer.concat([header, Buffer.alloc(16000 * 6)]), 0);
    vid = (await store.readProject(vid.id))!;
    assert.equal(vid.settings.song_cut, true);
    assert.equal(vid.settings.song_seconds, 6);
    const vidQuote = await store.quote(vid, "clips", [], fake.fn);
    assert.equal(vidQuote.blocker, null);
    assert.match(vidQuote.note, /Lip-synced/);
    await store.runVideoJob({ id: vid.id, action: "clips", shots: vidQuote.shots }, { http: fake.fn, every: 1, link: async file => `https://storage.test/${file}` });
    vid = (await store.readProject(vid.id))!;
    assert.equal(vid.shots[0].clip.state, "ready", vid.shots[0].clip.error);
    const submit = fake.calls.filter(c => c.url.endsWith("/api/v1/videos")).at(-1)!;
    assert.equal(submit.body.duration, 6);
    assert.match(String(submit.body.prompt), /^The video opens on the picture in reference image 1.*He raps to the crowd/);
    assert.equal(submit.body.frame_images, undefined);
    const refs = submit.body.input_references as { type: string; audio_url?: { url: string } }[];
    assert.equal(refs.filter(r => r.type === "image_url").length, 2);
    assert.equal(refs.find(r => r.type === "audio_url")!.audio_url!.url, `https://storage.test/${vid.settings.song}`);
    assert.ok(existsSync(files.diskPath(vid.settings.song)));

    // Without photos or audio: a plain text-to-video, no frame.
    const plain = await store.createQuick({ kind: "video", prompt: "Waves at night", seconds: 5 });
    await store.runVideoJob({ id: plain.id, action: "clips", shots: plain.shots.map(s => s.id) }, { http: fake.fn, every: 1 });
    const last = fake.calls.filter(c => c.url.endsWith("/api/v1/videos")).at(-1)!;
    assert.equal(last.body.frame_images, undefined);
    assert.equal(last.body.input_references, undefined);
    assert.equal((await store.readProject(plain.id))!.shots[0].clip.state, "ready");
  });

  test("quick create: @image tags point at the photos in order", async () => {
    const fake = fakeOpenRouter();
    let vid = await store.createQuick({ kind: "video", prompt: "@image1 raps wearing the chain from @image3", seconds: 5, first_frame: true });
    await store.saveFace(vid.id, PNG);
    await store.saveFace(vid.id, PNG);
    vid = (await store.readProject(vid.id))!;
    assert.match(String((await store.quote(vid, "clips", [], fake.fn)).blocker), /mentions @image3, but there are 2 photos/);
    await store.saveFace(vid.id, PNG);
    vid = (await store.readProject(vid.id))!;
    assert.equal((await store.quote(vid, "clips", [], fake.fn)).blocker, null);
    // More than one photo: all of them are references, in order (a first frame would switch them off).
    assert.equal(store.withReferences(vid.shots[0].beat, vid), "the person or thing in reference image 1 raps wearing the chain from the person or thing in reference image 3");
    await store.runVideoJob({ id: vid.id, action: "clips", shots: vid.shots.map(s => s.id) }, { http: fake.fn, every: 1 });
    const submit = fake.calls.filter(c => c.url.endsWith("/api/v1/videos")).at(-1)!;
    assert.match(String(submit.body.prompt), /reference image 3/);
    assert.equal((submit.body.input_references as unknown[]).length, 3);
    assert.equal(submit.body.frame_images, undefined);

    // One photo and no song: that photo is the exact first frame.
    const one = await store.createQuick({ kind: "video", prompt: "@image1 waves", seconds: 5, first_frame: true });
    await store.saveFace(one.id, PNG);
    await store.runVideoJob({ id: one.id, action: "clips", shots: one.shots.map(s => s.id) }, { http: fake.fn, every: 1 });
    const framed = fake.calls.filter(c => c.url.endsWith("/api/v1/videos")).at(-1)!;
    assert.match(String(framed.body.prompt), /^the first frame waves/);
    assert.ok(framed.body.frame_images);
    assert.equal(framed.body.input_references, undefined);

    const pic = await store.createQuick({ kind: "image", prompt: "@IMAGE2 next to @image1" });
    await store.saveFace(pic.id, PNG);
    await store.saveFace(pic.id, PNG);
    assert.equal(store.withReferences(pic.shots[0].beat, (await store.readProject(pic.id))!),
      "the person or thing in attached image 2 next to the person or thing in attached image 1");
    assert.deepEqual(store.mentionedImages("@image1 and @image1 and @image4"), [1, 4]);
  });

  test("gallery: replaced pictures and clips are kept, can go back into a shot, and outlive their project", async () => {
    const fake = fakeOpenRouter();
    const made = await store.createProject({ recipe: "social_hook", title: "Hook" });
    const [first, second] = made.shots;
    const run = async (action: string) => { await store.runVideoJob({ id: made.id, action, shots: [first.id] }, { http: fake.fn, every: 1 }); return (await store.readProject(made.id))!; };
    const old = (await run("stills")).shots[0].still.file;
    const oldClip = (await run("clips")).shots[0].clip.file;
    const redone = await run("stills");
    assert.notEqual(redone.shots[0].still.file, old);
    assert.ok(existsSync(files.diskPath(old)), "the replaced picture is kept");

    let { assets, total } = await gallery.listAssets();
    assert.equal(total, 3);
    assert.equal(new Set(assets.map(a => a.file)).size, 3);
    const clip = assets.find(a => a.kind === "clip")!;
    assert.deepEqual([clip.file, clip.exact, clip.cost_usd, clip.shot_number, clip.details.model], [oldClip, true, 0.93, 1, "bytedance/seedance-2.5"]);
    assert.deepEqual(clip.details.photos, [old], "it remembers the picture it was made from");
    assert.equal(clip.details.first_frame, true);
    assert.deepEqual((await gallery.listAssets({ kind: "clip", search: "hook" })).assets.map(a => a.id), [clip.id]);
    assert.equal((await gallery.listAssets({ search: "nothing like this" })).total, 0);

    // Back into a shot, free; the picture it replaces is still in the gallery.
    const picture = assets.find(a => a.file === old)!;
    const calls = fake.calls.length;
    assert.equal((await store.putInShot(picture.id, made.id, second.id)).code, 200);
    assert.equal((await store.putInShot(picture.id, made.id, first.id)).code, 200);
    assert.equal((await store.putInShot(clip.id, made.id, second.id)).code, 409, "shot 2 has another length");
    let project = (await store.readProject(made.id))!;
    assert.deepEqual(project.shots.map(s => s.still.file), [old, old]);
    assert.ok(existsSync(files.diskPath(redone.shots[0].still.file)));
    assert.equal(fake.calls.length, calls);
    assert.equal(project.spent_usd, redone.spent_usd);

    // In use: not deleted. Not in use: really gone, except a file something else still needs.
    assert.equal((await store.deleteGeneration(picture.id)).code, 409);
    const spare = assets.find(a => a.file === redone.shots[0].still.file)!;
    assert.equal((await store.deleteGeneration(spare.id)).code, 200);
    assert.equal(existsSync(files.diskPath(spare.file)), false);

    // The AI plans new shots, then the video is deleted: what was made stays.
    globalThis.fetch = fake.fn;
    await store.saveProject(made.id, { brief: "An ad for an agent" });
    await store.storyboard(made.id, fake.fn);
    project = (await store.readProject(made.id))!;
    assert.ok(project.shots.every(s => !s.still.file));
    assert.equal((await store.removeProject(made.id, true)).code, 200);
    ({ assets, total } = await gallery.listAssets());
    assert.equal(total, 2);
    assert.ok(assets.every(a => existsSync(files.diskPath(a.file))));
    // The clip still needs the picture it started from; when both are gone, so are the files.
    await store.deleteGeneration(picture.id);
    assert.ok(existsSync(files.diskPath(old)));
    await store.deleteGeneration(clip.id);
    assert.ok(!existsSync(files.diskPath(old)) && !existsSync(files.diskPath(oldClip)));
  });

  test("gallery: work from before it existed is added once; uploads are not generations; quick items delete for good", async () => {
    const fake = fakeOpenRouter();
    const quick = await store.createQuick({ kind: "image", prompt: "@image1 on a rooftop", image_model: "google/gemini-nano-banana-3" });
    await store.saveFace(quick.id, PNG);
    await store.runVideoJob({ id: quick.id, action: "stills", shots: [quick.shots[0].id] }, { http: fake.fn });
    const own = await store.createProject({ title: "Mine" });
    await store.saveShotPicture(own.id, own.shots[0].id, PNG);
    db.openSqlite().exec("DELETE FROM video_assets;");
    await gallery.keepGenerations(await store.allProjects());
    await gallery.keepGenerations(await store.allProjects());
    const { assets } = await gallery.listAssets();
    assert.equal(assets.length, 1);
    assert.equal(assets[0].exact, false);
    assert.equal(assets[0].prompt, "@image1 on a rooftop", "the prompt as it was written, with its photo tags");
    assert.equal(assets[0].details.model, "google/gemini-nano-banana-3");
    const face = assets[0].details.photos[0];
    assert.ok(existsSync(files.diskPath(face)));

    // Another video uses it: it stays until that video lets go of it.
    assert.equal((await store.putInShot(assets[0].id, own.id, own.shots[0].id)).code, 200);
    assert.equal((await store.deleteGeneration(assets[0].id)).code, 409);
    await store.saveShotPicture(own.id, own.shots[0].id, PNG);
    assert.equal((await store.deleteGeneration(assets[0].id)).code, 200);
    assert.equal(await store.readProject(quick.id), null);
    assert.ok(!existsSync(files.diskPath(face)) && !existsSync(files.diskPath(assets[0].file)));
    assert.equal((await gallery.listAssets()).total, 0);
  });

  test("the studio page still lists older videos after many quick items", async () => {
    const video = await store.createProject({ title: "Old video" });
    for (let n = 0; n < 31; n++) await store.createQuick({ kind: "image", prompt: `Picture ${n}` });
    const shown = await store.studioProjects();
    assert.equal(shown.length, 31);
    assert.ok(shown.some(p => p.id === video.id));
  });

  test("connector (MCP): key check, tools, price first, then generate with the exact quote", async () => {
    const fake = fakeOpenRouter();
    globalThis.fetch = fake.fn;
    const key = "lhk-test-0123456789abcdefghij";
    process.env.VIDEO_CONNECTOR_KEY = key;
    try {
      const post = (body: unknown, opts: { bearer?: string; path?: string[] } = {}) => mcpRoute.POST(new Request("http://x/api/mcp", {
        method: "POST", headers: { "Content-Type": "application/json", ...(opts.bearer ? { Authorization: `Bearer ${opts.bearer}` } : {}) }, body: JSON.stringify(body),
      }), { params: Promise.resolve({ key: opts.path }) });
      assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" })).status, 401);
      assert.equal((await post({ jsonrpc: "2.0", id: 1, method: "tools/list" }, { bearer: "lhk-test-wrong-key-0000000000" })).status, 401);
      const init = await (await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } }, { path: [key] })).json();
      assert.equal(init.result.protocolVersion, "2025-03-26");
      assert.equal((await post({ jsonrpc: "2.0", method: "notifications/initialized" }, { bearer: key })).status, 202);
      const tools = await (await post({ jsonrpc: "2.0", id: 2, method: "tools/list" }, { bearer: key })).json();
      assert.ok(tools.result.tools.some((t: { name: string }) => t.name === "create_video"));

      const call = async (name: string, args: object) => (await (await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name, arguments: args } }, { bearer: key })).json()).result;
      const info = JSON.parse((await call("studio_info", {})).content[0].text);
      assert.ok(info.video_models.length && info.presets.length);
      const priced = await call("create_picture", { prompt: "@image1 on a rooftop", photos: [`data:image/png;base64,${PNG.toString("base64")}`], aspect: "1:1" });
      assert.ok(!priced.isError, priced.content[0].text);
      const offer = JSON.parse(priced.content[0].text);
      assert.equal(offer.price_usd, 0.04);
      // Nothing was made yet.
      assert.equal((await store.readProject(offer.id))!.shots[0].still.state, "none");
      const wrong = await call("generate", { id: offer.id, quote_hash: "0".repeat(64) });
      assert.ok(wrong.isError);
      const started = await call("generate", { id: offer.id, quote_hash: offer.quote_hash });
      assert.ok(!started.isError, started.content[0].text);
      const done = await waitIdle(offer.id);
      assert.equal(done.shots[0].still.state, "ready", done.shots[0].still.error);
      const result = JSON.parse((await call("get_result", { id: offer.id })).content[0].text);
      assert.match(result.shots[0].picture_url, /\/api\/video\/media\?id=/);

      // A tag without a photo is refused and leaves nothing behind.
      const before = (await store.listProjects()).length;
      const refused = await call("create_video", { prompt: "@image2 dances", photos: [`data:image/png;base64,${PNG.toString("base64")}`] });
      assert.ok(refused.isError);
      assert.match(refused.content[0].text, /@image2/);
      assert.equal((await store.listProjects()).length, before);
      // Local addresses are not fetched.
      const local = await call("create_video", { prompt: "x", photos: ["https://127.0.0.1/a.png"] });
      assert.ok(local.isError);
      assert.match(local.content[0].text, /public https/);
      assert.equal(connector.TOOLS.length, 10);
    } finally {
      delete process.env.VIDEO_CONNECTOR_KEY;
    }
  });

  test("the length and size of a video are read from the file, also for phone videos saved lying down", { skip: !hasFfmpeg && "ffmpeg is not installed" }, () => {
    const info = mp4.videoInfo(sampleClip(4))!;
    assert.deepEqual([info.width, info.height], [360, 640]);
    assert.ok(Math.abs(info.seconds - 4) < 0.1);
    const flat = path.join(folder, "flat.mp4"), turned = path.join(folder, "turned.mp4");
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=size=640x360:rate=24:duration=1", "-pix_fmt", "yuv420p", flat], { stdio: "ignore" });
    execFileSync("ffmpeg", ["-y", "-display_rotation", "90", "-i", flat, "-c", "copy", turned], { stdio: "ignore" });
    assert.deepEqual([mp4.videoInfo(readFileSync(flat))!.width, mp4.videoInfo(readFileSync(turned))!.width], [640, 360]);
    assert.equal(mp4.videoInfo(PNG), null);
    assert.equal(mp4.videoInfo(sampleClip(4).subarray(0, 60)), null);
  });

  test("upscale: your own video, priced from the file, keeps its sound and is paid once", { skip: !hasFfmpeg && "ffmpeg is not installed" }, async () => {
    const project = await store.createProject({ title: "Own" });
    const refused = await upscale.saveOwnVideo(project.id, "x.mp4", "", PNG);
    assert.equal(refused.code, 400);
    // Only a file uploaded for this project counts.
    assert.equal((await upscale.saveOwnVideo(project.id, "x.mp4", "video/abcdefabcdef/own-1.mp4")).code, 400);
    assert.match((await store.quote(project, "upscale", ["final"], fakeOpenRouter().fn)).blocker!, /Finish the video first/);
    assert.match((await store.quote(project, "upscale", ["own"], fakeOpenRouter().fn)).blocker!, /Add your own video/);

    assert.equal((await upscale.saveOwnVideo(project.id, "PUSH promo.mp4", "", sampleClip(5))).code, 200);
    const ready = (await store.readProject(project.id))!;
    assert.equal(ready.finish.state, "none");
    assert.equal(ready.finish.up!.own!.name, "PUSH promo.mp4");
    assert.ok(store.projectHasFile(ready, ready.finish.up!.own!.file));

    // 720x1280 for 5 s at 3.5 cents per megapixel-second.
    const silent = path.join(folder, "up.mp4");
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=size=720x1280:rate=24:duration=5", "-pix_fmt", "yuv420p", "-preset", "ultrafast", silent], { stdio: "ignore" });
    const fake = fakeOpenRouter({ clip: readFileSync(silent) });
    globalThis.fetch = fake.fn;
    const q = await store.quote(ready, "upscale", ["own"], fake.fn);
    assert.equal(q.blocker, null);
    assert.equal(q.total_usd, ai.upscaleCost({ cents_per_megapixel_second_precise: 3.5 }, 360, 640, ready.finish.up!.own!.seconds));
    assert.match(q.lines[0].label, /360x640 to 720x1280/);
    assert.equal((await store.startRun(project.id, "upscale", ["own"], "0".repeat(64), fake.fn)).code, 409);

    // The answer gets lost after paying: the job stays known, and trying again does not buy a second one.
    const broken = (async (url: string, init?: RequestInit) => /\/content/.test(String(url)) ? new Response("", { status: 503 }) : fake.fn(url, init)) as unknown as typeof fetch;
    await upscale.upscaleVideo(ready, "own", broken, 5);
    const failed = (await store.readProject(project.id))!;
    assert.equal(failed.finish.up!.state, "failed");
    assert.ok(failed.finish.up!.job);
    assert.equal(failed.spent_usd, 0);

    const again = await store.quote(failed, "upscale", ["own"], fake.fn);
    assert.equal((await store.startRun(project.id, "upscale", ["own"], again.hash, fake.fn)).code, 200);
    const done = await waitIdle(project.id);
    const up = done.finish.up!;
    assert.equal(up.state, "ready", up.error);
    assert.equal(up.job, undefined);
    assert.equal(done.spent_usd, 0.93);
    assert.deepEqual([up.width, up.height, up.from], [720, 1280, "own"]);
    const probed = await edit.probe(files.diskPath(up.file));
    assert.deepEqual([probed.width, probed.audio], [720, true]);
    assert.ok(Math.abs(probed.duration - 5) < 0.15);
    const bought = fake.calls.filter(c => c.url.endsWith("/api/v1/videos"));
    assert.equal(bought.length, 1);
    assert.equal(bought[0].body.model, "black-forest-labs/flux-video-upscale");
    assert.equal(bought[0].body.upscale_factor, 2);
    assert.equal(bought[0].body.creativity, 0);

    // Paid for, so it stays in the gallery when the project goes; the uploaded original does not.
    await store.removeProject(project.id, true);
    assert.ok(existsSync(files.diskPath(up.file)) && !existsSync(files.diskPath(up.own!.file)));
    const kept = (await gallery.assetsOf(project.id)).find(a => a.file === up.file)!;
    assert.ok(kept.details.upscaled && kept.kind === "video");
    assert.equal((await store.deleteGeneration(kept.id)).code, 200);
    assert.ok(!existsSync(files.diskPath(up.file)));
  });

  test("upscale: limits are checked before paying; the finished video keeps its upscaled copy", { skip: !hasFfmpeg && "ffmpeg is not installed" }, async () => {
    const project = await store.createProject({ title: "Limits" });
    const long = path.join(folder, "long.mp4");
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=size=64x64:rate=5:duration=70", "-pix_fmt", "yuv420p", long], { stdio: "ignore" });
    const refused = await upscale.saveOwnVideo(project.id, "long.mp4", "", readFileSync(long));
    assert.equal(refused.code, 400);
    assert.match("error" in refused ? refused.error : "", /up to 60 s/);
    assert.equal((await upscale.ownVideoLink(project.id, 60_000_000)).code, 413);
    assert.deepEqual(await upscale.ownVideoLink(project.id, 1000).then(r => "url" in r && r.url), null);

    const file = `video/${project.batch}/final-a.mp4`;
    mkdirSync(path.dirname(files.diskPath(file)), { recursive: true });
    (await import("node:fs")).writeFileSync(files.diskPath(file), sampleClip(4));
    const finish = { state: "ready", error: "", file, cost: 0, seconds: 4, upscaled: false, started: "" } as const;
    const q = await store.quote({ ...project, finish }, "upscale", ["final"], fakeOpenRouter().fn);
    assert.equal(q.blocker, null);
    assert.match(q.lines[0].label, /the finished video from 360x640/);
    assert.match((await store.quote({ ...project, finish: { ...finish, upscaled: true } }, "upscale", ["final"], fakeOpenRouter().fn)).blocker!, /already upscaled/);
    process.env.VIDEO_MAX_SPEND_USD = "0.5";
    const large = { file, name: "big", seconds: 55, width: 720, height: 1280 };
    const dear = await store.quote({ ...project, finish: { ...finish, up: { ...upscale.BLANK_UPSCALE, own: large } } }, "upscale", ["own"], fakeOpenRouter().fn);
    assert.equal(dear.total_usd, 7.1);
    assert.match(dear.blocker!, /more than your limit/);

    const small = path.join(folder, "small.mp4");
    const noisy = path.join(folder, "noisy.mp4");
    execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=size=360x640:rate=24:duration=6,noise=alls=60:allf=t", "-pix_fmt", "yuv420p", "-crf", "10", "-preset", "ultrafast", noisy], { stdio: "ignore" });
    await edit.shrinkTo(noisy, small, 6, 1_000_000);
    assert.ok(readFileSync(noisy).length > 2_000_000 && readFileSync(small).length < 1_000_000, String(readFileSync(small).length));
  });

  test("a video from an ad starts with the ad's chosen pictures", async () => {
    db.openSqlite().exec("DELETE FROM ad_campaigns;");
    const plan = { name: "x", ads: [{ id: "a1", angle: "Speed", primary_text: "Neue Objekte brauchen Videos.", headline: "Videos für Makler", description: "KI-Videos", cta: "CONTACT_US",
      images: [{ file: "ads/abcdef123456/a1-1.png", prompt: "A bright living room", selected: true, state: "ready", error: "", hash: "" },
        { file: "ads/abcdef123456/a1-2.png", prompt: "An agent", selected: false, state: "ready", error: "", hash: "" },
        { file: "ads/abcdef123456/a1-3.png", prompt: "A house at dusk", selected: true, state: "ready", error: "", hash: "" }] }] };
    for (const image of plan.ads[0].images) {
      mkdirSync(path.dirname(files.diskPath(image.file)), { recursive: true });
      (await import("node:fs")).writeFileSync(files.diskPath(image.file), PNG);
    }
    const row = await db.database().get<{ id: number }>(`INSERT INTO ad_campaigns (batch, status, website, plan, created_at, updated_at)
      VALUES ('abcdef123456', 'DRAFT', 'https://intriguestudios.de/ai', ?, ?, ?) RETURNING id`, [JSON.stringify(plan), db.now(), db.now()]);
    const project = await store.fromAd(Number(row?.id), "a1");
    assert.equal(project.source, `ad:${row?.id}:a1`);
    assert.equal(project.settings.aspect, "1:1");
    assert.equal(project.shots.length, 2);
    assert.ok(project.shots.every(s => s.still.state === "ready" && s.still.file.startsWith(`video/${project.batch}/`)));
    assert.equal(project.shots[0].caption, "Videos für Makler");
    assert.equal(project.shots[1].caption, "Get in touch");
    assert.equal(project.brief, "Neue Objekte brauchen Videos.");
  });
});
