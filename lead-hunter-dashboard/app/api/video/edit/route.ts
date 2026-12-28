// Uploads for the Editing studio: your own video (MP4 or MOV, up to 50 MB and 3 minutes), or
// the voice on its own for closer lip sync.
// JSON { kind, id, name, size } gives a link to upload to; JSON { id, file, name } checks what arrived.
// Local mode has no storage service: there the file itself is posted as a form.
import { isLocalWrite, localOnly, readJsonObject } from "../../../lib/local-request";
import { uploadLink, acceptUpload } from "../../../video-editor";

export const maxDuration = 60;

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  try {
    if ((request.headers.get("content-type") || "").startsWith("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) return Response.json({ error: "Choose a file." }, { status: 400 });
      return answer(await acceptUpload(Number(form.get("id")), String(form.get("as") || ""), file.name, Buffer.from(await file.arrayBuffer())));
    }
    const body = await readJsonObject(request, 2000);
    if (!body) return Response.json({ error: "Choose a file." }, { status: 400 });
    if (typeof body.file === "string") return answer(await acceptUpload(Number(body.id), body.file, String(body.name || "")));
    return answer(await uploadLink(body.kind === "voice" ? "voice" : "video", Number(body.id) || 0, String(body.name || ""), Number(body.size) || 0));
  } catch (error) {
    console.error("Upload to the Editing studio failed", error);
    return Response.json({ error: error instanceof Error ? error.message : "Upload failed" }, { status: 500 });
  }
}

const answer = ({ code, ...rest }: { code: number; error?: string }) => Response.json(rest, { status: code });
