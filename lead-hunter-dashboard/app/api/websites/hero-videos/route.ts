// Websites service: your own hero videos for demo websites of one industry (real estate).
// GET lists them. POST JSON { size } gives an upload link; { id, industry, name } adds what
// arrived; { action: "remove", id } removes one. Locally the file itself is posted as a form.
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../../lib/local-request";
import { addVideo, INDUSTRIES, refreshVideos, MAX_UPLOAD, posterRel, remakeOldVideos, remakeVideo, removeVideo, videoUploadLink } from "../../../lib/demo-videos";
import { allDemos } from "../../../lib/demo-site";
import { readMedia, signedMediaUrl } from "../../../lib/files";

export const maxDuration = 60;
const noStore = { "Cache-Control": "no-store" };

/** How many demos use each video. */
async function usage(): Promise<Record<string, number>> {
  const out: Record<string, number> = {};
  for (const row of Object.values(await allDemos())) {
    if (row.video) out[row.video] = (out[row.video] || 0) + 1;
  }
  return out;
}

async function list() {
  await remakeOldVideos().catch(error => console.error("Hero video check failed", error));
  const used = await usage();
  return Response.json({ videos: (await refreshVideos()).filter(v => !v.hidden).map(v => ({ ...v, used: used[v.id] || 0 })),
    industries: Object.entries(INDUSTRIES).map(([id, i]) => ({ id, label: i.label })) }, { headers: noStore });
}

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  // ?still=<id>: the still of one video, to see it in the list.
  const still = new URL(request.url).searchParams.get("still") || "";
  if (still) {
    if (!/^v[a-f0-9]{10}$/.test(still)) return new Response("Not found", { status: 404 });
    const signed = await signedMediaUrl(posterRel(still), 3600);
    if (signed) return new Response(null, { status: 302, headers: { Location: signed, "Cache-Control": "private, max-age=600" } });
    const data = await readMedia(posterRel(still));
    return data ? new Response(new Uint8Array(data), { headers: { "Content-Type": "image/jpeg", "Cache-Control": "private, max-age=600" } }) : new Response("Not found", { status: 404 });
  }
  return list();
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  try {
    if ((request.headers.get("content-type") || "").startsWith("multipart/form-data")) {
      const form = await request.formData();
      const file = form.get("file");
      if (!(file instanceof File)) return Response.json({ error: "Choose a video." }, { status: 400 });
      if (file.size > MAX_UPLOAD) return Response.json({ error: "The video is larger than 50 MB. Export a shorter or smaller copy first." }, { status: 413 });
      const { id } = await videoUploadLink(file.size);
      await addVideo(id, String(form.get("industry") || ""), file.name, Buffer.from(await file.arrayBuffer()));
      return list();
    }
    const body = await readJsonObject(request, 2000);
    if (!body) return Response.json({ error: "Choose a video." }, { status: 400 });
    if (body.action === "remove") { await removeVideo(String(body.id || ""), (await usage())[String(body.id || "")] || 0); return list(); }
    if (body.action === "remake") { await remakeVideo(String(body.id || ""), body.full === true); return list(); }
    if (typeof body.id === "string") { await addVideo(body.id, String(body.industry || ""), String(body.name || "")); return list(); }
    return Response.json(await videoUploadLink(Number(body.size) || 0), { headers: noStore });
  } catch (error) {
    return Response.json({ error: (error instanceof Error ? error.message : "Upload failed").slice(0, 300) }, { status: 409 });
  }
}
