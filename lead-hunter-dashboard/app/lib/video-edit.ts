// Finishing a Video studio ad with ffmpeg, on the worker (or locally): put the clips
// together in order, then add captions and music. Text goes to ffmpeg through files, so
// nothing a person types is ever part of a command line.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Caption } from "./video-captions";
import { cube, vignetteAngle, type Grade } from "./video-grade";

/** "song": a music video. The artist's song plays from where the video starts in it, in place of the clips' sound. */
export type Sound = "clip" | "music" | "both" | "none" | "song";

const FONTS = [
  process.env.VIDEO_FONT || "", process.env.SOCIAL_FONT || "",
  "C:\\Windows\\Fonts\\segoeuib.ttf", "C:\\Windows\\Fonts\\arialbd.ttf",
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/Library/Fonts/Arial Bold.ttf", "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
];

export const ffmpegPath = () => process.env.FFMPEG || "ffmpeg";
export function ffprobePath(): string {
  if (process.env.FFPROBE) return process.env.FFPROBE;
  const ffmpeg = ffmpegPath();
  return ffmpeg === "ffmpeg" ? "ffprobe" : path.join(path.dirname(ffmpeg), path.basename(ffmpeg).replace(/ffmpeg/i, "ffprobe"));
}
export const fontFile = () => FONTS.find(f => f && existsSync(f)) || "";

function run(command: string, args: string[], cwd?: string): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(command, args, { cwd, windowsHide: true, maxBuffer: 32 * 1024 * 1024, timeout: 20 * 60_000 }, (error, stdout, stderr) => {
      if (error) {
        const missing = (error as NodeJS.ErrnoException).code === "ENOENT";
        reject(new Error(missing ? `${path.basename(command)} was not found on the worker. Install ffmpeg (winget install Gyan.FFmpeg) or set FFMPEG.`
          : `ffmpeg failed: ${String(stderr || error.message).trim().slice(-600)}`));
      } else resolve(String(stdout));
    });
  });
}

export async function probe(file: string): Promise<{ duration: number; width: number; height: number; audio: boolean }> {
  const out = JSON.parse(await run(ffprobePath(), ["-v", "error", "-show_entries", "format=duration:stream=codec_type,width,height", "-of", "json", file])) as {
    format?: { duration?: string }; streams?: { codec_type?: string; width?: number; height?: number }[];
  };
  const video = out.streams?.find(s => s.codec_type === "video");
  return { duration: Number(out.format?.duration) || 0, width: video?.width || 0, height: video?.height || 0, audio: Boolean(out.streams?.some(s => s.codec_type === "audio")) };
}

/**
 * A piece of a song as a WAV, for a clip to lip-sync to. Made on the worker, where ffmpeg
 * is. Not an MP3: those start with about 25 ms of silence that some players do not skip,
 * and the lips would follow it late.
 */
export async function cutSong(song: string, start: number, seconds: number): Promise<Buffer> {
  const work = await mkdtemp(path.join(tmpdir(), "lh-song-"));
  try {
    const out = path.join(work, "piece.wav");
    await run(ffmpegPath(), ["-y", "-ss", Math.max(0, start).toFixed(3), "-t", Math.max(0.5, seconds).toFixed(3), "-i", path.resolve(song),
      "-vn", "-ac", "2", "-ar", "44100", "-c:a", "pcm_s16le", out]);
    return await readFile(out);
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

const ENCODE = ["-c:v", "libx264", "-preset", "medium", "-crf", "18", "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart"];

/**
 * Join clips in order into one MP4 of the given size (each clip is scaled to fit, centred,
 * 24 fps). Clips without sound get silence, so the sound stays in step with the pictures.
 * With `seconds`, each clip is cut (or its last frame held) to exactly that length, so a
 * music video's later clips do not drift away from the song.
 * Returns where each clip starts and ends, for captions.
 */
export async function stitch(clips: string[], output: string, size: { width: number; height: number }, seconds?: number[]): Promise<{ start: number; end: number }[]> {
  if (!clips.length) throw new Error("There are no clips to put together.");
  const info = (await Promise.all(clips.map(probe))).map((clip, n) => ({ ...clip, duration: seconds?.[n] || clip.duration }));
  const exact = (n: number) => seconds?.[n] ? `,tpad=stop_mode=clone:stop_duration=1,trim=0:${seconds[n].toFixed(3)},setpts=PTS-STARTPTS` : "";
  const args: string[] = ["-y"];
  for (const clip of clips) args.push("-i", clip);
  info.forEach(clip => { if (!clip.audio) args.push("-f", "lavfi", "-t", clip.duration.toFixed(3), "-i", "anullsrc=r=48000:cl=stereo"); });
  let silent = clips.length;
  const parts: string[] = [];
  const inputs: string[] = [];
  info.forEach((clip, n) => {
    const { width: w, height: h } = size;
    parts.push(`[${n}:v]scale=${w}:${h}:force_original_aspect_ratio=decrease,pad=${w}:${h}:(ow-iw)/2:(oh-ih)/2:color=black,setsar=1,fps=24,format=yuv420p${exact(n)}[v${n}]`);
    const audio = clip.audio ? `${n}:a` : `${silent++}:a`;
    parts.push(`[${audio}]aresample=48000,aformat=channel_layouts=stereo${seconds?.[n] ? ",apad" : ""},atrim=0:${clip.duration.toFixed(3)},asetpts=PTS-STARTPTS[a${n}]`);
    inputs.push(`[v${n}][a${n}]`);
  });
  parts.push(`${inputs.join("")}concat=n=${clips.length}:v=1:a=1[v][a]`);
  args.push("-filter_complex", parts.join(";"), "-map", "[v]", "-map", "[a]", ...ENCODE, output);
  await run(ffmpegPath(), args);
  let at = 0;
  return info.map(clip => { const span = { start: at, end: at + clip.duration }; at += clip.duration; return span; });
}

function wrap(text: string, width: number): string[] {
  const words = text.replace(/\s+/g, " ").trim().split(" ").filter(Boolean);
  const lines: string[] = [];
  let line = "";
  for (const word of words) {
    if (line && (line + " " + word).length > width) { lines.push(line); line = word; } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines;
}

/**
 * Captions (white on a soft dark box, lower third, each only while its shot plays) and the
 * sound: the clips' own sound, a music track, both (music quieter under the clip sound), or none.
 * A voice-over is spoken on top of that, with everything else turned down under it.
 */
export async function finish(input: string, output: string,
  opts: { captions: Caption[]; music?: string; sound: Sound; musicVolume?: number; song?: { file: string; start: number }; voice?: string }): Promise<void> {
  const info = await probe(input);
  const captions = opts.captions.filter(c => c.text.trim());
  const work = await mkdtemp(path.join(tmpdir(), "lh-video-"));
  try {
    const filters: string[] = [];
    if (captions.length) {
      const font = fontFile();
      if (!font) throw new Error("No bold font was found on the worker for captions. Set VIDEO_FONT to a .ttf file.");
      await copyFile(font, path.join(work, "font.ttf"));
      const size = Math.round(Math.min(info.width, info.height) * 0.055);
      const perLine = Math.max(14, Math.round(info.width / (size * 0.58)));
      let n = 0;
      for (const caption of captions) {
        const lines = wrap(caption.text, perLine);
        const top = Math.round(info.height * 0.78 - (lines.length - 1) * size * 1.3);
        for (const [index, line] of lines.entries()) {
          const file = `c${n++}.txt`;
          await writeFile(path.join(work, file), line, "utf8");
          filters.push(`drawtext=fontfile=font.ttf:textfile=${file}:expansion=none:fontsize=${size}:fontcolor=white:` +
            `box=1:boxcolor=black@0.45:boxborderw=${Math.round(size * 0.35)}:x=(w-text_w)/2:y=${top + Math.round(index * size * 1.3)}:` +
            `enable='between(t,${(caption.start + 0.15).toFixed(2)},${(caption.end - 0.1).toFixed(2)})'`);
        }
      }
    }
    const args = ["-y", "-i", path.resolve(input)];
    const music = opts.music && (opts.sound === "music" || opts.sound === "both") ? path.resolve(opts.music) : "";
    if (music) args.push("-stream_loop", "-1", "-i", music);
    const song = opts.sound === "song" && opts.song ? opts.song : null;
    if (song) args.push("-ss", Math.max(0, song.start).toFixed(3), "-i", path.resolve(song.file));
    const graph: string[] = [`[0:v]${filters.length ? filters.join(",") : "null"}[v]`];
    const fadeOut = Math.max(0, info.duration - 1.5).toFixed(2);
    const volume = Math.min(1, Math.max(0.05, opts.musicVolume ?? 0.8));
    let audio = "";
    if (song) { graph.push(`[1:a]aresample=48000,afade=t=out:st=${fadeOut}:d=1.5[a]`); audio = "[a]"; }
    else if (opts.sound === "clip") audio = "0:a";
    else if (music && opts.sound === "music") { graph.push(`[1:a]volume=${volume},afade=t=out:st=${fadeOut}:d=1.5[a]`); audio = "[a]"; }
    else if (music && opts.sound === "both") {
      graph.push(`[1:a]volume=${(volume * 0.4).toFixed(2)},afade=t=out:st=${fadeOut}:d=1.5[m]`, `[0:a][m]amix=inputs=2:duration=first:normalize=0[a]`);
      audio = "[a]";
    } else if (opts.sound === "both") audio = "0:a"; // no music file: keep the clip sound
    if (opts.voice) {
      const input = args.filter(a => a === "-i").length;
      args.push("-i", path.resolve(opts.voice));
      graph.push(`[${input}:a]aresample=48000,aformat=channel_layouts=stereo,apad[said]`);
      if (audio) graph.push(`${audio.startsWith("[") ? audio : `[${audio}]`}aresample=48000,volume=0.3[under]`, "[under][said]amix=inputs=2:duration=first:normalize=0,alimiter=limit=0.95:level=false[heard]");
      audio = audio ? "[heard]" : "[said]";
    }
    args.push("-filter_complex", graph.join(";"), "-map", "[v]");
    if (audio) args.push("-map", audio); else args.push("-an");
    args.push("-t", info.duration.toFixed(3), ...ENCODE, path.resolve(output));
    await run(ffmpegPath(), args, work);
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

/** The picture of one video with the sound of another, both copied as they are. */
export async function withSoundOf(picture: string, sound: string, output: string): Promise<void> {
  await run(ffmpegPath(), ["-y", "-i", path.resolve(picture), "-i", path.resolve(sound), "-map", "0:v:0", "-map", "1:a:0?", "-c", "copy", "-movflags", "+faststart", path.resolve(output)]);
}

/** A copy of a video that stays under `bytes`. */
export async function shrinkTo(input: string, output: string, seconds: number, bytes: number): Promise<void> {
  // 8% for the container and for how far the encoder may miss the rate; 256 kbit/s for the sound.
  const rate = Math.max(500, Math.floor(bytes * 8 * 0.92 / Math.max(1, seconds) / 1000) - 256);
  await run(ffmpegPath(), ["-y", "-i", path.resolve(input), "-c:v", "libx264", "-preset", "medium", "-b:v", `${rate}k`, "-maxrate", `${Math.round(rate * 1.4)}k`, "-bufsize", `${rate * 2}k`,
    "-pix_fmt", "yuv420p", "-c:a", "aac", "-b:a", "256k", "-movflags", "+faststart", path.resolve(output)]);
}

// ------------------------------------------------------------------ Editing studio (video-editor.ts)
// Every edit encodes the picture again, so these use a higher quality than a finished video.
const PICTURE = ["-c:v", "libx264", "-preset", "medium", "-crf", "16", "-pix_fmt", "yuv420p", "-movflags", "+faststart"];
const SOUND = ["-c:a", "aac", "-b:a", "256k"];
/** Sound as it is where an MP4 can hold it (a phone's MOV may carry other kinds). */
async function sameSound(file: string): Promise<string[]> {
  const codec = (await run(ffprobePath(), ["-v", "error", "-select_streams", "a:0", "-show_entries", "stream=codec_name", "-of", "csv=p=0", file])).trim();
  return ["aac", "mp3"].includes(codec) ? ["-c:a", "copy"] : SOUND;
}
async function frameRate(file: string): Promise<number> {
  const [a, b] = (await run(ffprobePath(), ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=avg_frame_rate", "-of", "csv=p=0", file])).trim().split("/").map(Number);
  return a > 0 && b > 0 ? a / b : 24;
}

/** The picture of one part of a video, starting exactly on a frame. Returns the time of that frame. */
export async function cutPicture(input: string, output: string, start: number, end: number): Promise<number> {
  const rate = await frameRate(input);
  const from = Math.floor(start * rate + 0.01) / rate;
  await run(ffmpegPath(), ["-y", "-i", path.resolve(input), "-an", "-vf", `trim=start=${Math.max(0, from - 0.25 / rate).toFixed(5)}:end=${end.toFixed(5)},setpts=PTS-STARTPTS`,
    ...PICTURE, path.resolve(output)]);
  return from;
}

/** How long the old and the new picture blend at each end of a fixed part. */
const BLEND = 0.08;
/**
 * Lay `patch` (which starts at `at` in the video) over the video from `start` to `end`. The
 * patch is a little longer than that part; what is outside only serves to blend in and out.
 * The sound stays as it is.
 */
export async function patchPicture(input: string, patch: string, output: string,
  opts: { at: number; start: number; end: number; seconds: number; width: number; height: number }): Promise<void> {
  const { at, start, end, seconds, width, height } = opts;
  const { duration } = await probe(patch);
  if (at + duration < end - 0.15) throw new Error("The lip-sync service returned a shorter video than it was sent, so it was not used.");
  const fades: string[] = [];
  if (start > 0.01) { const from = Math.max(at, start - BLEND); fades.push(`fade=t=in:st=${from.toFixed(3)}:d=${Math.max(0.01, start - from).toFixed(3)}:alpha=1`); }
  if (end < seconds - 0.05) fades.push(`fade=t=out:st=${end.toFixed(3)}:d=${BLEND}:alpha=1`);
  await run(ffmpegPath(), ["-y", "-i", path.resolve(input), "-i", path.resolve(patch), "-filter_complex",
    `[1:v]scale=${width}:${height},setsar=1,format=yuva420p,setpts=PTS-STARTPTS+${at.toFixed(5)}/TB${fades.length ? `,${fades.join(",")}` : ""}[p];[0:v]setsar=1[b];[b][p]overlay=eof_action=pass,format=yuv420p[v]`,
    "-map", "[v]", "-map", "0:a:0?", ...PICTURE, ...await sameSound(input), path.resolve(output)]);
}

export type Span = { start: number; end: number };
/** Keep only these parts of a video, joined. A tiny fade at each join avoids a click. */
export async function keepParts(input: string, output: string, spans: Span[]): Promise<void> {
  const { audio } = await probe(input);
  const parts = spans.flatMap(({ start, end }, n) => [
    `[0:v]trim=${start.toFixed(3)}:${end.toFixed(3)},setpts=PTS-STARTPTS[v${n}]`, ...(audio ? [soundPart(start, end, n)] : [])]);
  parts.push(`${spans.map((_, n) => `[v${n}]${audio ? `[a${n}]` : ""}`).join("")}concat=n=${spans.length}:v=1:a=${audio ? 1 : 0}[v]${audio ? "[a]" : ""}`);
  await run(ffmpegPath(), ["-y", "-i", path.resolve(input), "-filter_complex", parts.join(";"), "-map", "[v]", ...(audio ? ["-map", "[a]", ...SOUND] : []), ...PICTURE, path.resolve(output)]);
}
const soundPart = (start: number, end: number, n: number) =>
  `[0:a]atrim=${start.toFixed(3)}:${end.toFixed(3)},asetpts=PTS-STARTPTS,afade=t=in:d=0.01,afade=t=out:st=${Math.max(0, end - start - 0.01).toFixed(3)}:d=0.01[a${n}]`;
/** The same parts of a sound file, as an M4A. */
export async function keepSound(input: string, output: string, spans: Span[]): Promise<void> {
  const parts = spans.map(({ start, end }, n) => soundPart(start, end, n));
  parts.push(`${spans.map((_, n) => `[a${n}]`).join("")}concat=n=${spans.length}:v=0:a=1[a]`);
  await run(ffmpegPath(), ["-y", "-i", path.resolve(input), "-filter_complex", parts.join(";"), "-map", "[a]", "-vn", ...SOUND, path.resolve(output)]);
}

/** What a video looks and sounds like: 0 to 255 for the picture, LUFS for the sound (null = none). */
export type Look = { average: number; dark: number; bright: number; colour: number; loudness: number | null };
export async function measure(file: string): Promise<Look> {
  const out = await run(ffmpegPath(), ["-v", "error", "-i", path.resolve(file), "-an", "-vf", "fps=2,scale=320:-2,format=yuv420p,signalstats,metadata=print:file=-", "-f", "null", "-"]);
  const mean = (key: string) => {
    const found = [...out.matchAll(new RegExp(`signalstats\\.${key}=([\\d.]+)`, "g"))].map(m => Number(m[1]));
    return found.length ? found.reduce((sum, n) => sum + n, 0) / found.length : 0;
  };
  let loudness: number | null = null;
  if ((await probe(file)).audio) {
    const heard = await run(ffmpegPath(), ["-v", "error", "-i", path.resolve(file), "-vn", "-af", "ebur128=metadata=1,ametadata=print:key=lavfi.r128.I:file=-", "-f", "null", "-"]);
    const last = Number([...heard.matchAll(/r128\.I=(-?[\d.]+)/g)].at(-1)?.[1]);
    if (Number.isFinite(last) && last > -60) loudness = last;
  }
  return { average: mean("YAVG"), dark: mean("YLOW"), bright: mean("YHIGH"), colour: mean("SATAVG"), loudness };
}

export type Correction = { gamma: number; contrast: number; saturation: number; gain: number; done: string[] };
const between = (n: number, low: number, high: number) => Math.round(Math.min(high, Math.max(low, n)) * 100) / 100;
/** Gentle corrections, only where something is clearly off: a dark or colourful look may be meant that way. */
export function correction(look: Look): Correction {
  const out: Correction = { gamma: 1, contrast: 1, saturation: 1, gain: 0, done: [] };
  if (look.average > 0 && look.average < 65) { out.gamma = between(1 + (65 - look.average) / 100, 1.05, 1.3); out.done.push("brighter"); }
  else if (look.average > 175) { out.gamma = between(1 - (look.average - 175) / 150, 0.8, 0.95); out.done.push("less washed out"); }
  const range = look.bright - look.dark;
  if (range > 0 && range < 110) { out.contrast = between(1 + (110 - range) / 300, 1.03, 1.18); out.done.push("more contrast"); }
  // Below 3 it is black and white.
  if (look.colour > 3 && look.colour < 14) { out.saturation = between(1 + (14 - look.colour) / 50, 1.05, 1.2); out.done.push("stronger colors"); }
  if (look.loudness !== null && look.loudness < -16) { out.gain = between(-14 - look.loudness, 2, 20); out.done.push("louder"); }
  return out;
}
export async function applyCorrection(input: string, output: string, c: Correction): Promise<void> {
  const look = c.gamma !== 1 || c.contrast !== 1 || c.saturation !== 1;
  await run(ffmpegPath(), ["-y", "-i", path.resolve(input), "-map", "0:v:0", "-map", "0:a:0?",
    ...(look ? ["-vf", `eq=gamma=${c.gamma}:contrast=${c.contrast}:saturation=${c.saturation}`, ...PICTURE] : ["-c:v", "copy", "-movflags", "+faststart"]),
    ...(c.gain ? ["-af", `volume=${c.gain}dB,alimiter=limit=0.89:level=false`, ...SOUND] : await sameSound(input)), path.resolve(output)]);
}

/** Colour a video (or only a part of it) with a look from video-grade.ts. The sound stays as it is. */
export async function applyGrade(input: string, output: string, grade: Grade, part?: Span): Promise<void> {
  const work = await mkdtemp(path.join(tmpdir(), "lh-grade-"));
  try {
    await writeFile(path.join(work, "look.cube"), cube(grade), "utf8");
    const only = part ? `:enable='between(t,${part.start.toFixed(3)},${(part.end - 0.001).toFixed(3)})'` : "";
    const { matrix, range } = await colours(input);
    // Named both ways, so the trip through RGB does not shift colours that the look leaves alone.
    const filters = [`scale=in_color_matrix=${matrix}:in_range=${range}:out_range=pc:flags=accurate_rnd+full_chroma_int`, "format=gbrp", `lut3d=file=look.cube:interp=tetrahedral${only}`];
    if (vignetteAngle(grade) > 0.001) filters.push(`vignette=angle=${vignetteAngle(grade).toFixed(4)}${only}`);
    filters.push(`scale=out_color_matrix=${matrix}:out_range=${range}:flags=accurate_rnd+full_chroma_int`, "format=yuv420p");
    // The trip through RGB drops the label players read the colours by.
    if (matrix === "bt709") filters.push("setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709");
    const grain = Math.round(grade.grain * grade.strength * 22);
    if (grain) filters.push(`noise=c0s=${grain}:c0f=t${only}`);
    await run(ffmpegPath(), ["-y", "-i", path.resolve(input), "-map", "0:v:0", "-map", "0:a:0?", "-vf", filters.join(","), ...PICTURE, ...await sameSound(input), path.resolve(output)], work);
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}
/** How a video turns its colours into numbers. Untagged ones are read the way ffmpeg does. */
async function colours(file: string): Promise<{ matrix: "bt709" | "bt601"; range: "tv" | "pc" }> {
  const said = await run(ffprobePath(), ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=color_space,color_range", "-of", "default=nw=1", file]);
  return { matrix: /color_space=(bt709|bt2020)/.test(said) ? "bt709" : "bt601", range: /color_range=pc/.test(said) ? "pc" : "tv" };
}

/** A few small stills spread over a video, for the AI to look at. */
export async function stills(input: string, seconds: number, count = 4): Promise<Buffer[]> {
  const work = await mkdtemp(path.join(tmpdir(), "lh-look-"));
  try {
    return await Promise.all(Array.from({ length: count }, async (_, n) => {
      const out = path.join(work, `${n}.jpg`);
      await run(ffmpegPath(), ["-y", "-ss", (seconds * (n + 0.5) / count).toFixed(2), "-i", path.resolve(input), "-frames:v", "1", "-vf", "scale=512:512:force_original_aspect_ratio=decrease", "-q:v", "4", out]);
      return readFile(out);
    }));
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}
