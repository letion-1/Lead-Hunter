// Upload a music track for a video (MP3, M4A or WAV, up to 4 MB: the hosted dashboard
// cannot take larger uploads). Use music you have the rights to.
import { saveMusic } from "../../../video-store";
import { isLocalWrite, localOnly } from "../../../lib/local-request";

const MAX = 4 * 1024 * 1024;

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  try {
    const form = await request.formData();
    const id = Number(form.get("id"));
    const file = form.get("file");
    if (!Number.isInteger(id) || id < 1 || !(file instanceof File)) return Response.json({ error: "Choose a music file." }, { status: 400 });
    if (file.size > MAX) return Response.json({ error: "The file is larger than 4 MB. Use a shorter or more compressed MP3 (60 seconds is plenty)." }, { status: 413 });
    const outcome = await saveMusic(id, file.name, Buffer.from(await file.arrayBuffer()));
    if ("error" in outcome) return Response.json({ error: outcome.error }, { status: outcome.code });
    return Response.json({ note: outcome.note });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Upload failed" }, { status: 500 });
  }
}
