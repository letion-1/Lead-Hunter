// Serves a Video studio picture, clip, music track or finished video to the page. Only
// files the project itself lists. Supports byte ranges, so videos can be scrubbed.
import { projectHasFile, readProject } from "../../../video-store";
import { mediaType, readMedia, signedMediaUrl } from "../../../lib/files";
import { isLocalRequest, localOnly } from "../../../lib/local-request";

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const params = new URL(request.url).searchParams;
  const project = await readProject(Number(params.get("id")));
  const file = String(params.get("file") || "");
  if (!project || !projectHasFile(project, file)) return new Response("Not found", { status: 404 });
  // Upscaled videos and uploaded ones are too large to pass through the hosted dashboard, so storage sends them.
  const link = /\/(up|own)-[^/]+$/.test(file) ? await signedMediaUrl(file) : null;
  if (link) {
    const name = params.get("download") === "1" ? `&download=${file.split("/").pop()}` : "";
    return new Response(null, { status: 302, headers: { Location: link + name, "Cache-Control": "private, max-age=3600" } });
  }
  const data = await readMedia(file);
  if (!data) return new Response("Not found", { status: 404 });
  const headers: Record<string, string> = { "Content-Type": mediaType(file), "Cache-Control": "private, max-age=86400", "Accept-Ranges": "bytes" };
  if (params.get("download") === "1") headers["Content-Disposition"] = `attachment; filename="${file.split("/").pop()}"`;
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") || "");
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, data.length - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
    if (start > end || start >= data.length) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${data.length}` } });
    return new Response(new Uint8Array(data.subarray(start, end + 1)), { status: 206, headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${data.length}` } });
  }
  return new Response(new Uint8Array(data), { headers });
}
