// "Use my own" under Upscale: add a finished video from your computer (MP4 or MOV, up to 50 MB and 60 s).
// JSON { id, size } gives a link to upload to; JSON { id, file, name } checks what arrived.
// Local mode has no storage service: there the file itself is posted as a form.
import { isLocalWrite, localOnly, readJsonObject } from "../../../lib/local-request";
import { MAX_BYTES, ownVideoLink, saveOwnVideo } from "../../../video-upscale";

export const maxDuration = 60;

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  try {
    if ((request.headers.get("content-type") || "").startsWith("multipart/form-data")) {
      const form = await request.formData();
      const id = Number(form.get("id"));
      const file = form.get("file");
      if (!Number.isInteger(id) || id < 1 || !(file instanceof File)) return Response.json({ error: "Choose a video." }, { status: 400 });
      if (file.size > MAX_BYTES) return Response.json({ error: "The video is larger than 50 MB. Export it a little smaller first." }, { status: 413 });
      return answer(await saveOwnVideo(id, file.name, "", Buffer.from(await file.arrayBuffer())));
    }
    const body = await readJsonObject(request, 2000);
    const id = Number(body?.id);
    if (!body || !Number.isInteger(id) || id < 1) return Response.json({ error: "Choose a video." }, { status: 400 });
    if (typeof body.file === "string") return answer(await saveOwnVideo(id, String(body.name || ""), body.file));
    return answer(await ownVideoLink(id, Number(body.size) || 0));
  } catch (error) {
    console.error("Upload of a video to upscale failed", error);
    return Response.json({ error: error instanceof Error ? error.message : "Upload failed" }, { status: 500 });
  }
}

const answer = ({ code, ...rest }: { code: number; error?: string }) => Response.json(rest, { status: code });
