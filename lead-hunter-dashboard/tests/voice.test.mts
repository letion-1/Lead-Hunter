// The Voice tab: accents, the price confirmation, the sound file, and a voice laid over a
// finished video (OpenRouter is faked; ffmpeg is real when it is installed).
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-voice-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");
const db = await import("../app/lib/db.ts");
const store = await import("../app/video-store.ts");
const voices = await import("../app/video-voice.ts");
const presets = await import("../app/lib/voice-presets.ts");
const edit = await import("../app/lib/video-edit.ts");
const files = await import("../app/lib/files.ts");
const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();

function fakeSpeech(opts: { seconds?: number; status?: number; price?: string } = {}) {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  const fn = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, body: init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {} });
    if (url.includes("/models?output_modalities=speech")) return new Response(JSON.stringify({ data: [{ id: "google/gemini-3.8-flash-tts", pricing: { completion: opts.price ?? "0.000009" } }] }));
    if (opts.status) return new Response(JSON.stringify({ error: { message: "no credit" } }), { status: opts.status });
    return new Response(new Uint8Array(Math.round((opts.seconds ?? 2) * 48000)), { headers: { "Content-Type": "audio/pcm;rate=24000" } });
  }) as unknown as typeof fetch;
  return { fn, calls };
}
const speech = { text: "How far? Welcome to Lagos.", accent: "en-ng", speaker: "Achird", mood: "advert" };
async function make(input = speech, http = fakeSpeech()) {
  const made = await voices.makeVoice(input, (await voices.voiceQuote(input, http.fn)).hash, http.fn);
  assert.ok("voice" in made, JSON.stringify(made));
  return made.voice;
}

beforeEach(() => {
  db.openSqlite().exec("DELETE FROM video_projects; DELETE FROM video_events; DELETE FROM video_assets;");
  Object.assign(process.env, { OPENROUTER_API_KEY: "k", VIDEO_STUDIO_ENABLED: "1", VIDEO_MAX_SPEND_USD: "15" });
});
after(() => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

describe("Voice tab", () => {
  test("the accents asked for are there, each with its own id and description", () => {
    for (const id of ["en-ng", "pcm-ng", "en-ke", "sw-ke", "sw-tz"]) assert.ok(presets.accent(id), id);
    assert.equal(new Set(presets.ACCENTS.map(a => a.id)).size, presets.ACCENTS.length);
    assert.match(presets.accent("en-ng")!.how, /Nigerian accent/);
    assert.equal(presets.accent("sw-ke")!.write, "Swahili");
  });

  test("a voice is made only at the confirmed price, with the accent as instructions and only the text spoken", async () => {
    const http = fakeSpeech({ seconds: 2 });
    assert.equal((await voices.makeVoice(speech, "0".repeat(64), http.fn)).code, 409);
    assert.ok(!http.calls.some(c => c.url.endsWith("/audio/speech")), "nothing is bought without the right price");
    const voice = await make(speech, http);
    const sent = http.calls.find(c => c.url.endsWith("/audio/speech"))!.body;
    assert.equal(sent.input, speech.text);
    assert.equal(sent.voice, "Achird");
    assert.match(String(sent.instructions), /Nigerian accent.*radio advert/s);
    assert.equal(voice.seconds, 2);
    assert.equal(voice.cost, 0.01);
    const data = (await files.readMedia(voice.file))!;
    assert.equal(store.musicKind(data), "wav");
    assert.equal(store.wavSeconds(data), 2);
    assert.deepEqual((await voices.listVoices()).map(v => v.id), [voice.id]);
    assert.equal((await store.studioProjects()).length, 0, "voices do not show up as videos");
    assert.equal((await store.listProjects()).length, 0);
  });

  test("the price follows OpenRouter's, and falls back to the higher list price", async () => {
    const long = { ...speech, text: "a".repeat(1980) }; // 180 s
    assert.equal((await voices.voiceQuote(long, fakeSpeech().fn)).total_usd, 0.05);
    assert.equal((await voices.voiceQuote(long, (async () => { throw new Error("offline"); }) as unknown as typeof fetch)).total_usd, 0.09);
  });

  test("says what is missing, and a refusal leaves nothing behind", async () => {
    const http = fakeSpeech();
    assert.match((await voices.voiceQuote({ ...speech, text: " " }, http.fn)).blocker!, /Write what/);
    assert.match((await voices.voiceQuote({ ...speech, text: "a".repeat(2001) }, http.fn)).blocker!, /2000 fit/);
    assert.match((await voices.voiceQuote({ ...speech, accent: "xx" }, http.fn)).blocker!, /Pick an accent/);
    delete process.env.OPENROUTER_API_KEY;
    assert.match((await voices.voiceQuote(speech, http.fn)).blocker!, /OpenRouter key/);
    process.env.OPENROUTER_API_KEY = "k";
    const refused = fakeSpeech({ status: 402 });
    await assert.rejects(voices.makeVoice(speech, (await voices.voiceQuote(speech, refused.fn)).hash, refused.fn), /402: no credit/);
    const silent = fakeSpeech({ seconds: 0 });
    await assert.rejects(voices.makeVoice(speech, (await voices.voiceQuote(speech, silent.fn)).hash, silent.fn), /no sound/);
    assert.equal((await voices.listVoices()).length, 0);
  });

  test("a voice-over goes into a video, survives deleting the voice, and is freed when removed", async () => {
    const voice = await make();
    const project = await store.createProject({ recipe: "product_hero" });
    assert.equal((await voices.addVoiceOver(voice.id, project.id)).code, 200);
    let now = (await store.readProject(project.id))!;
    assert.equal(now.settings.voice, voice.file);
    assert.ok(store.projectHasFile(now, voice.file));
    await store.removeProject(voice.id);
    assert.ok(existsSync(files.diskPath(voice.file)), "the video still uses it");
    await store.saveProject(project.id, { settings: { voice: "" } });
    now = (await store.readProject(project.id))!;
    assert.equal(now.settings.voice, "");
    assert.ok(!existsSync(files.diskPath(voice.file)));
  });

  test("the finished video has the voice on top of a quieter clip sound", { skip: !hasFfmpeg && "ffmpeg is not installed" }, async () => {
    const at = (name: string) => path.join(folder, name);
    const ffmpeg = (...args: string[]) => execFileSync("ffmpeg", ["-v", "error", "-y", ...args]);
    ffmpeg("-f", "lavfi", "-i", "testsrc=size=180x320:rate=24:duration=3", "-f", "lavfi", "-i", "sine=frequency=300:duration=3", "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", "-c:a", "aac", "-ac", "2", at("in.mp4"));
    ffmpeg("-f", "lavfi", "-i", "sine=frequency=3000:sample_rate=24000:duration=1.5", at("voice.wav"));
    // How loud one tone is in a part of the video (dB).
    const loud = (file: string, hz: number, from: number) => {
      const out = execFileSync("ffmpeg", ["-v", "error", "-ss", String(from), "-t", "1", "-i", file, "-af", `bandpass=f=${hz}:w=100,astats=metadata=1:reset=0,ametadata=print:key=lavfi.astats.Overall.RMS_level:file=-`, "-f", "null", "-"]).toString();
      const level = [...out.matchAll(/RMS_level=(\S+)/g)].at(-1)![1];
      return level === "-inf" ? -100 : Number(level);
    };
    for (const sound of ["clip", "none"] as const) {
      await edit.finish(at("in.mp4"), at(`${sound}.mp4`), { captions: [], sound, voice: at("voice.wav") });
      const { duration, audio } = await edit.probe(at(`${sound}.mp4`));
      assert.ok(audio && Math.abs(duration - 3) < 0.15, `${sound}: ${duration}`);
      assert.ok(loud(at(`${sound}.mp4`), 3000, 0.2) > loud(at(`${sound}.mp4`), 3000, 1.9) + 20, `${sound}: the voice is heard, then ends`);
    }
    const drop = loud(at("in.mp4"), 300, 0.2) - loud(at("clip.mp4"), 300, 0.2);
    assert.ok(drop > 8 && drop < 13, `the clip sound is turned down by ${drop} dB`);
    assert.ok(loud(at("clip.mp4"), 300, 0.2) > loud(at("none.mp4"), 300, 0.2) + 10);
  });
});
