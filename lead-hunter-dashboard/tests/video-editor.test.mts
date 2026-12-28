// The Editing studio: fixing lips in one part, cutting, moods, auto-correct, undo and what is
// charged (fal.ai and OpenRouter are faked; ffmpeg is real when it is installed).
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-editor-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");

const db = await import("../app/lib/db.ts");
const edit = await import("../app/lib/video-edit.ts");
const grading = await import("../app/lib/video-grade.ts");
const files = await import("../app/lib/files.ts");
const store = await import("../app/video-store.ts");
const editor = await import("../app/video-editor.ts");
const gallery = await import("../app/video-gallery.ts");
type Project = Awaited<ReturnType<typeof store.createProject>>;

const hasFfmpeg = (() => { try { execFileSync("ffmpeg", ["-version"], { stdio: "ignore" }); return true; } catch { return false; } })();
const real = { skip: !hasFfmpeg && "ffmpeg is not installed" };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function make(name: string, picture: string, seconds: number, sound = "sine=frequency=440"): Buffer {
  const out = path.join(folder, name);
  execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", `${picture}${picture.includes("=") ? ":" : "="}size=360x640:rate=24:duration=${seconds}`, ...(sound ? ["-f", "lavfi", "-i", `${sound}:duration=${seconds}`] : []),
    "-pix_fmt", "yuv420p", "-c:v", "libx264", "-preset", "ultrafast", ...(sound ? ["-c:a", "aac"] : []), out], { stdio: "ignore" });
  return readFileSync(out);
}
/** The average colour of one frame. */
function colour(file: string, at: number): number[] {
  return [...execFileSync("ffmpeg", ["-v", "error", "-ss", String(at), "-i", files.diskPath(file), "-frames:v", "1", "-vf", "scale=1:1:flags=area", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"])];
}
const near = (a: number[], b: number[], by = 12) => a.every((n, i) => Math.abs(n - b[i]) <= by);

/** fal.ai: returns a video of the given colour, as long as the part that was sent. */
function fakeFal(opts: { fail?: string; lose?: boolean } = {}) {
  const calls: { url: string; body: Record<string, unknown>; auth: string }[] = [];
  const state = { ...opts };
  const fn = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    const body = init.body ? JSON.parse(String(init.body)) as Record<string, unknown> : {};
    calls.push({ url, body, auth: new Headers(init.headers).get("authorization") || "" });
    if (url === "https://queue.fal.run/fal-ai/sync-lipsync/v3") {
      const sent = String(body.video_url).replace("https://files.test/", "");
      const { duration } = await edit.probe(files.diskPath(sent));
      make("lips.mp4", "color=red", duration, "");
      const base = "https://queue.fal.run/fal-ai/sync-lipsync/requests/r1";
      return json({ request_id: "r1", status_url: `${base}/status`, response_url: base });
    }
    if (url.endsWith("/status")) return json({ status: "COMPLETED", ...(state.fail ? { error: state.fail } : {}) });
    if (url.endsWith("/requests/r1")) return json({ video: { url: "https://v3.fal.media/files/out.mp4" } });
    if (url.startsWith("https://v3.fal.media/")) return state.lose ? new Response("", { status: 404 }) : new Response(new Uint8Array(readFileSync(path.join(folder, "lips.mp4"))));
    return json({}, 404);
  }) as unknown as typeof fetch;
  return { fn, calls, state };
}
const link = async (file: string) => { assert.ok(existsSync(files.diskPath(file)), file); return `https://files.test/${file}`; };

async function open(video: Buffer, name = "My clip.mp4"): Promise<Project> {
  const target = await editor.uploadLink("video", 0, name, video.length);
  assert.ok("id" in target && target.url === null);
  const outcome = await editor.acceptUpload(target.id, target.file, name, video);
  assert.ok("project" in outcome, JSON.stringify(outcome));
  return outcome.project;
}
/** Confirm a step's price and do it, as the worker would. */
async function run(id: number, step: Parameters<typeof editor.editQuote>[1], shots: string[], http?: typeof fetch) {
  const project = (await store.readProject(id))!;
  const quote = await store.quote(project, step, shots);
  assert.equal(quote.blocker, null);
  await store.runVideoJob({ id, action: step, shots: quote.shots }, { http, every: 1, link });
  return { quote, project: (await store.readProject(id))! };
}
const now = (project: Project) => { const e = editor.editOf(project); return e.versions[e.current]; };

beforeEach(() => {
  db.openSqlite().exec("DELETE FROM video_projects; DELETE FROM video_events; DELETE FROM video_assets;");
  Object.assign(process.env, { FAL_KEY: "fal-key", OPENROUTER_API_KEY: "k", VIDEO_STUDIO_ENABLED: "1", VIDEO_MAX_SPEND_USD: "15" });
});
after(() => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

describe("Editing studio", () => {
  test("a short part is sent with some video around it, never outside the video", () => {
    assert.deepEqual(editor.windowAround({ start: 10, end: 11 }, 30), { start: 9, end: 12 });
    assert.deepEqual(editor.windowAround({ start: 0, end: 1 }, 30), { start: 0, end: 3 });
    assert.deepEqual(editor.windowAround({ start: 29.5, end: 30 }, 30), { start: 27, end: 30 });
    assert.deepEqual(editor.windowAround({ start: 5, end: 15 }, 30), { start: 4.5, end: 15.5 });
    assert.deepEqual(editor.windowAround({ start: 0.5, end: 1 }, 2), { start: 0, end: 2 });
  });

  test("fixing the lips of one second changes only that second, keeps the sound, and is charged once", real, async () => {
    const { id } = await open(make("blue.mp4", "color=blue", 8));
    const fal = fakeFal();
    const { quote, project } = await run(id, "lips", ["4", "5"], fal.fn);
    assert.equal(quote.total_usd, 0.4); // 3 s are sent, at $8 a minute
    const e = editor.editOf(project);
    assert.equal(e.state, "ready", e.error);
    assert.deepEqual([e.versions.length, e.current, now(project).label], [2, 1, "Lips 0:04.0–0:05.0"]);
    assert.equal(project.spent_usd, 0.4);
    const { file } = now(project);
    const blue = colour(file, 1);
    assert.ok(blue[2] > 200 && blue[0] < 40, String(blue));
    for (const at of [0.1, 3.5, 3.85, 5.2, 7.5]) assert.ok(near(colour(file, at), blue), `${at}: ${colour(file, at)}`);
    for (const at of [4.05, 4.5, 4.9]) assert.ok(colour(file, at)[0] > 200, `${at}: ${colour(file, at)}`);
    const [was, is] = await Promise.all([edit.probe(files.diskPath(e.versions[0].file)), edit.probe(files.diskPath(file))]);
    assert.ok(is.audio && Math.abs(is.duration - was.duration) < 0.05);
    assert.ok(fal.calls.filter(c => c.url.startsWith("https://queue.fal.run/")).every(c => c.auth === "Key fal-key"));
    assert.ok(fal.calls.filter(c => !c.url.startsWith("https://queue.fal.run/")).every(c => !c.auth), "the key only goes to fal.ai");
    // What was sent is gone again; the paid result is in the gallery.
    for (const sent of [fal.calls[0].body.video_url, fal.calls[0].body.audio_url]) assert.ok(!existsSync(files.diskPath(String(sent).replace("https://files.test/", ""))));
    assert.equal((await gallery.listAssets()).assets[0].file, file);

    const undone = await editor.moveEdit(id, -1);
    assert.ok("project" in undone && now(undone.project).label === "Original");
    const redone = await editor.moveEdit(id, 1);
    assert.ok("project" in redone && now(redone.project).file === file);
  });

  test("the lips at the very start and end of a video are fixed up to the edge", real, async () => {
    const { id } = await open(make("edge.mp4", "color=blue", 4));
    await run(id, "lips", ["0", "0.5"], fakeFal().fn);
    const { project } = await run(id, "lips", ["3.5", "4"], fakeFal().fn);
    const { file } = now(project);
    assert.ok(colour(file, 0)[0] > 200 && colour(file, 3.9)[0] > 200 && colour(file, 2)[0] < 40);
  });

  test("a paid fix that was lost on the way is picked up; a refused one costs nothing and is sent anew", real, async () => {
    const { id } = await open(make("again.mp4", "color=blue", 5));
    const fal = fakeFal();
    let down = true;
    const flaky = (async (url: string, init?: RequestInit) => {
      if (down && String(url).endsWith("/status")) { await store.change(id, () => undefined); throw new TypeError("fetch failed"); }
      return fal.fn(url, init);
    }) as unknown as typeof fetch;
    const lost = store.runVideoJob({ id, action: "lips", shots: ["1", "2"] }, { http: flaky, every: 1, link });
    // The job is remembered while the service cannot be reached, as after a worker that stopped.
    while (!editor.editOf((await store.readProject(id))!).job) await new Promise(resolve => setTimeout(resolve, 20));
    down = false;
    await lost;
    assert.equal(editor.editOf((await store.readProject(id))!).state, "ready");
    assert.equal(fal.calls.filter(c => c.url.endsWith("/v3")).length, 1);

    const refused = fakeFal({ fail: "no face found" });
    const { project } = await run(id, "lips", ["3", "4"], refused.fn);
    assert.equal(editor.editOf(project).state, "failed");
    assert.match(editor.editOf(project).error, /no face found/);
    assert.equal(editor.editOf(project).job, undefined);
    assert.equal(project.spent_usd, 0.4);

    // Stopped after paying: the same part again uses the same job.
    const again = fakeFal();
    const file = now(project).file;
    const { createHash } = await import("node:crypto");
    await store.change(id, p => { p.finish.edit!.job = { id: "r1", status_url: "https://queue.fal.run/fal-ai/sync-lipsync/requests/r1/status", response_url: "https://queue.fal.run/fal-ai/sync-lipsync/requests/r1",
      at: new Date().toISOString(), key: createHash("sha256").update(JSON.stringify([file, null, { start: 1, end: 2 }])).digest("hex") }; });
    make("lips.mp4", "color=red", 3, "");
    const picked = await run(id, "lips", ["1", "2"], again.fn);
    assert.equal(editor.editOf(picked.project).state, "ready", editor.editOf(picked.project).error);
    assert.equal(again.calls.filter(c => c.url.endsWith("/v3")).length, 0);
  });

  test("the lips follow the voice on its own, also after a cut; one of the wrong length is noticed before paying", real, async () => {
    const { id } = await open(make("song.mp4", "color=blue", 8));
    const add = async (seconds: number) => {
      const out = path.join(folder, `voice-${seconds}.wav`);
      execFileSync("ffmpeg", ["-y", "-f", "lavfi", "-i", `sine=frequency=880:duration=${seconds}`, out], { stdio: "ignore" });
      const target = await editor.uploadLink("voice", id, "vocals.wav", 1000);
      assert.ok("file" in target);
      return editor.acceptUpload(id, target.file, "vocals.wav", readFileSync(out));
    };
    assert.equal((await add(20)).code, 200);
    const fal = fakeFal();
    const wrong = await run(id, "lips", ["4", "5"], fal.fn);
    assert.match(editor.editOf(wrong.project).error, /Nothing was charged/);
    assert.equal(fal.calls.length, 0);

    assert.equal((await add(8)).code, 200);
    const cut = await run(id, "cut", ["1", "3"]);
    assert.ok(Math.abs(now(cut.project).seconds - 6) < 0.1);
    const voice = now(cut.project).voice!;
    assert.ok(Math.abs((await edit.probe(files.diskPath(voice.file))).duration - 6) < 0.1);
    assert.equal(cut.quote.total_usd, 0);
    const fixed = await run(id, "lips", ["4", "5"], fal.fn);
    assert.equal(editor.editOf(fixed.project).state, "ready", editor.editOf(fixed.project).error);
    // Undoing the cut brings back the voice of the whole video.
    await editor.moveEdit(id, -2);
    assert.notEqual(now((await store.readProject(id))!).voice!.file, voice.file);
  });

  test("keep only a part; limits and missing keys are said before anything runs", real, async () => {
    const { id } = await open(make("keep.mp4", "testsrc", 6));
    const { project } = await run(id, "keep", ["2", "4.5"]);
    assert.ok(Math.abs(now(project).seconds - 2.5) < 0.1);
    assert.match((await store.quote(project, "cut", ["0", "9"])).blocker!, /whole video/);
    assert.match((await store.quote(project, "lips", ["1", "1.1"])).blocker!, /at least 0.2/);
    assert.match((await store.quote(project, "lips", [])).blocker!, /Pick a part/);
    process.env.FAL_KEY = "";
    assert.match((await store.quote(project, "lips", ["1", "2"])).blocker!, /fal\.ai key/);
    assert.equal((await store.startRun(id, "cut", ["0", "1"], "0".repeat(64))).code, 409);
    assert.equal((await editor.acceptUpload(id, "video/abcdefabcdef/video-1.mp4", "x.mp4")).code, 400);
  });

  test("moods: the page's preview and the finished video show the same colours, only in the picked part", real, async () => {
    const { id } = await open(make("mood.mp4", "color=0xC09070", 4));
    for (const name of ["Cinema", "Black and white", "Golden hour"]) {
      const { grade } = grading.MOODS.find(m => m.name === name)!;
      const look = { ...grade, strength: 0.8, grain: 0, vignette: 0 };
      const { project, quote } = await run(id, "grade", [JSON.stringify({ name, grade: look }), "1", "2"]);
      assert.equal(quote.total_usd, 0);
      assert.equal(now(project).label, `Color: ${name} 0:01.0–0:02.0`, editor.editOf(project).error);
      const before = colour(editor.editOf(project).versions[0].file, 1.5);
      const pixel = Uint8ClampedArray.from([...before, 255]);
      grading.painter(look, 1, 1)(pixel);
      assert.ok(near(colour(now(project).file, 1.5), [...pixel.slice(0, 3)], 6), `${name}: ${colour(now(project).file, 1.5)} / ${pixel}`);
      assert.ok(near(colour(now(project).file, 3), before, 4));
      assert.ok(!near(colour(now(project).file, 1.5), before, 4));
      await editor.moveEdit(id, -1);
    }
    // Looks come from outside, so anything odd is brought within limits.
    const odd = grading.cleanGrade({ light: 99, contrast: "x", shadows: [5, null], strength: "NaN", other: "rm -rf" });
    assert.deepEqual([odd.light, odd.contrast, odd.shadows, odd.strength, "other" in odd], [1, 0, [1, 0, 0], 1, false]);
  });

  test("the AI watches the video and suggests looks for what was asked", real, async () => {
    const { id } = await open(make("scan.mp4", "testsrc", 4));
    const seen: Record<string, unknown>[] = [];
    const ai = (async (_url: string, init: RequestInit) => {
      seen.push(JSON.parse(String(init.body)));
      return json({ choices: [{ message: { content: JSON.stringify({ seen: "Bright colour bars.", looks: [{ name: "Late summer", why: "Warm light suits it.", grade: { warmth: 0.6, light: 7 } }, { name: "Nothing", grade: {} }] }) } }] });
    }) as unknown as typeof fetch;
    const { project } = await run(id, "scan", ["warm and expensive"], ai);
    const e = editor.editOf(project);
    assert.deepEqual([e.state, e.versions.length, e.seen, e.looks!.length], ["ready", 1, "Bright colour bars.", 1]);
    assert.deepEqual([e.looks![0].grade.warmth, e.looks![0].grade.light], [0.6, 1]);
    const content = (seen[0].messages as { content: { type: string; text?: string }[] }[])[1].content;
    assert.equal(content.filter(c => c.type === "image_url").length, 4);
    assert.match(content[0].text!, /warm and expensive/);
  });

  test("auto-correct helps a dark, quiet video and leaves a good one alone", real, async () => {
    const fine = { average: 110, dark: 40, bright: 190, colour: 40, loudness: -13 };
    assert.deepEqual(edit.correction(fine).done, []);
    const { id } = await open(make("dark.mp4", "color=0x202428", 4, "sine=frequency=440"));
    const before = await edit.measure(files.diskPath(now((await store.readProject(id))!).file));
    const { project } = await run(id, "auto", []);
    const e = editor.editOf(project);
    assert.equal(e.state, "ready", e.error);
    assert.match(now(project).label, /Auto-correct: .*brighter/);
    const after = await edit.measure(files.diskPath(now(project).file));
    assert.ok(after.average > before.average + 3, `${before.average} ${after.average}`);
    if (before.loudness !== null) assert.ok(after.loudness! > before.loudness + 5, `${before.loudness} ${after.loudness}`);
  });

  test("a finished studio video opens with its own vocals, and stays when either project goes", real, async () => {
    const source = await store.createProject({ title: "Promo" });
    const base = `video/${source.batch}`;
    const { mkdirSync, writeFileSync } = await import("node:fs");
    mkdirSync(path.dirname(files.diskPath(`${base}/final-a.mp4`)), { recursive: true });
    writeFileSync(files.diskPath(`${base}/final-a.mp4`), make("final.mp4", "testsrc", 5));
    writeFileSync(files.diskPath(`${base}/vocals-a.wav`), "voice");
    await store.change(source.id, p => {
      Object.assign(p.settings, { song: `${base}/song-a.wav`, vocals: `${base}/vocals-a.wav`, vocals_name: "Vocals", sound: "song", song_start: 50 });
      p.finish = { ...p.finish, state: "ready", file: `${base}/final-a.mp4`, seconds: 5 };
      p.shots[0].clip.song_at = 22.9;
    });
    const opened = await editor.createEdit({ project: source.id });
    assert.deepEqual(now(opened).voice, { file: `${base}/vocals-a.wav`, name: "Vocals", whole: false, start: 22.9 });
    assert.equal((await editor.createEdit({ project: source.id })).id, opened.id, "opening it again goes on with the same edit");
    assert.deepEqual((await store.studioProjects()).map(p => p.id).sort(), [source.id, opened.id].sort());
    assert.equal((await store.removeProject(source.id)).code, 200);
    assert.ok(existsSync(files.diskPath(`${base}/final-a.mp4`)) && existsSync(files.diskPath(`${base}/vocals-a.wav`)));

    const { project } = await run(opened.id, "cut", ["1", "2"]).catch(() => ({ project: null }));
    assert.match(editor.editOf(project!).error, /ffmpeg failed/); // "voice" is not a sound file
    await run(opened.id, "grade", [JSON.stringify({ name: "Mono", grade: grading.MOODS[7].grade })]);
    const kept = now((await store.readProject(opened.id))!).file;
    assert.equal((await store.removeProject(opened.id, true)).code, 200);
    assert.ok(existsSync(files.diskPath(kept)) && !existsSync(files.diskPath(`${base}/final-a.mp4`)));
  });

  test("only the original and the newest versions are kept", real, async () => {
    const { id } = await open(make("many.mp4", "testsrc", 1));
    const seen: string[] = [];
    for (let n = 0; n < 8; n++) seen.push(now((await run(id, "grade", [JSON.stringify({ name: `L${n}`, grade: { light: 0.1 } })])).project).file);
    const e = editor.editOf((await store.readProject(id))!);
    assert.deepEqual(e.versions.map(v => v.label), ["Original", ...[2, 3, 4, 5, 6, 7].map(n => `Color: L${n}`)]);
    assert.deepEqual(seen.map(f => existsSync(files.diskPath(f))), [false, false, true, true, true, true, true, true]);
  });
});
