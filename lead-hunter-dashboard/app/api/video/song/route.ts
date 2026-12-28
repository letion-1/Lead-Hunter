// Upload the song for a music video (MP3, M4A or WAV). The whole track is kept, so each
// shot can be lip-synced to its own part of it. Running on your own PC the file can be up
// to 150 MB (a full WAV is fine); a hosted dashboard takes at most 4 MB, so use an MP3 there.
// With part = "vocals" the file is the same song with only the voice in it, for the lips to follow.
// Use only music you have the rights to.
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { saveSong, saveVocals } from "../../../video-store";
import { isLocalWrite, localOnly } from "../../../lib/local-request";
import { hostedMode } from "../../../lib/tenant";
import { probe } from "../../../lib/video-edit";

export const maxDuration = 120;
const LOCAL_MAX = 150 * 1024 * 1024;
const HOSTED_MAX = 4 * 1024 * 1024;

/** The song's length from ffprobe, when ffmpeg is on this machine (0 otherwise). */
async function seconds(name: string, data: Buffer): Promise<number> {
  const work = await mkdtemp(path.join(tmpdir(), "lh-song-up-"));
  try {
    const file = path.join(work, `song${path.extname(name).toLowerCase().replace(/[^.a-z0-9]/g, "") || ".mp3"}`);
    await writeFile(file, data);
    return (await probe(file)).duration;
  } catch {
    return 0;
  } finally {
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  try {
    const form = await request.formData();
    const id = Number(form.get("id"));
    const file = form.get("file");
    if (!Number.isInteger(id) || id < 1 || !(file instanceof File)) return Response.json({ error: "Choose the song file." }, { status: 400 });
    const max = hostedMode() ? HOSTED_MAX : LOCAL_MAX;
    if (file.size > max) return Response.json({ error: hostedMode()
      ? "The online dashboard takes songs up to 4 MB. Export the song as a 128 kbps MP3, or add it from Lead Hunter on your own PC."
      : "The song is larger than 150 MB. Export it as an MP3 or a 16-bit WAV." }, { status: 413 });
    const data = Buffer.from(await file.arrayBuffer());
    const outcome = await (form.get("part") === "vocals" ? saveVocals : saveSong)(id, file.name, data, await seconds(file.name, data));
    if ("error" in outcome) return Response.json({ error: outcome.error }, { status: outcome.code });
    return Response.json({ note: outcome.note });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Upload failed" }, { status: 500 });
  }
}
