// Finishing a Video studio ad with ffmpeg, on the worker (or locally): put the clips
// together in order, then add captions and music. Text goes to ffmpeg through files, so
// nothing a person types is ever part of a command line.
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { copyFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import type { Caption } from "./video-captions";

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
 */
export async function finish(input: string, output: string,
  opts: { captions: Caption[]; music?: string; sound: Sound; musicVolume?: number; song?: { file: string; start: number } }): Promise<void> {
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
