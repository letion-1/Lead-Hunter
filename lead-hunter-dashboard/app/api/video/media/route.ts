// Serves a Video studio picture, clip, music track or finished video to the page. Only
// files the project itself lists. Supports byte ranges, so videos can be scrubbed.
import { projectHasFile, readProject } from "../../../video-store";
import { mediaType, readMedia, signedMediaUrl } from "../../../lib/files";
import { isLocalRequest, localOnly } from "../../../lib/local-request";
import { mediaResponse } from "../../../lib/media-response";

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const params = new URL(request.url).searchParams;
  const project = await readProject(Number(params.get("id")));
  const file = String(params.get("file") || "");
  if (!project || !projectHasFile(project, file)) return new Response("Not found", { status: 404 });
  // Videos come straight from storage: through here, every jump in a video downloaded the whole file again
  // (Supabase data traffic), and large ones don't fit through the hosted dashboard at all.
  const long = /\/speech-[^/]+$/.test(file) && project.settings.voice_seconds > 80; // 48 KB a second
  const link = project.finish.edit || long || /\.mp4$/.test(file) || /\/(up|own)-[^/]+$/.test(file) ? await signedMediaUrl(file) : null;
  if (link) {
    const name = params.get("download") === "1" ? `&download=${file.split("/").pop()}` : "";
    return new Response(null, { status: 302, headers: { Location: link + name, "Cache-Control": "private, max-age=3600" } });
  }
  const data = await readMedia(file);
  if (!data) return new Response("Not found", { status: 404 });
  const headers: Record<string, string> = { "Content-Type": mediaType(file), "Cache-Control": "private, max-age=86400" };
  if (params.get("download") === "1") headers["Content-Disposition"] = `attachment; filename="${file.split("/").pop()}"`;
  return mediaResponse(request, data, headers);
}
