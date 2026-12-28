// Upload your own picture for one shot, used instead of a generated one (PNG, JPG or WebP, up to 8 MB).
import { saveShotPicture } from "../../../video-store";
import { isLocalWrite, localOnly } from "../../../lib/local-request";

const MAX = 8 * 1024 * 1024;

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  try {
    const form = await request.formData();
    const id = Number(form.get("id"));
    const shot = String(form.get("shot") || "");
    const file = form.get("file");
    if (!Number.isInteger(id) || id < 1 || !shot || !(file instanceof File)) return Response.json({ error: "Choose a picture." }, { status: 400 });
    if (file.size > MAX) return Response.json({ error: "The picture is larger than 8 MB. Use a smaller JPG." }, { status: 413 });
    const outcome = await saveShotPicture(id, shot, Buffer.from(await file.arrayBuffer()));
    if ("error" in outcome) return Response.json({ error: outcome.error }, { status: outcome.code });
    return Response.json({ note: outcome.note });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Upload failed" }, { status: 500 });
  }
}
