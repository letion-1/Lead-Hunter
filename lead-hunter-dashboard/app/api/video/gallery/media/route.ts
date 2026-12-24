// A gallery item's file, or one of the reference photos or sounds it was made with. Hosted,
// the browser is sent to a private link that expires, so a page full of pictures and videos
// loads straight from storage; direct=1 sends the bytes from here (for reusing them).
import { readAsset } from "../../../../video-gallery";
import { mediaType, readMedia, signedMediaUrl } from "../../../../lib/files";
import { isLocalRequest, localOnly } from "../../../../lib/local-request";
import { mediaResponse } from "../../../../lib/media-response";

const LINK_SECONDS = 3 * 3600;

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const params = new URL(request.url).searchParams;
  const asset = await readAsset(Number(params.get("asset")));
  const file = params.get("file") || asset?.file || "";
  if (!asset || ![asset.file, asset.details.sound, ...asset.details.photos].includes(file)) return new Response("Not found", { status: 404 });
  const name = file.split("/").pop() || "file";
  const download = params.get("download") === "1";
  const link = params.get("direct") === "1" ? null : await signedMediaUrl(file, LINK_SECONDS).catch(() => null);
  if (link) return new Response(null, { status: 302, headers: { Location: download ? `${link}&download=${encodeURIComponent(name)}` : link,
    "Cache-Control": download ? "no-store" : `private, max-age=${LINK_SECONDS - 3600}` } });
  const data = await readMedia(file);
  if (!data) return new Response("Not found", { status: 404 });
  const headers: Record<string, string> = { "Content-Type": mediaType(file), "Cache-Control": "private, max-age=86400" };
  if (download) headers["Content-Disposition"] = `attachment; filename="${name}"`;
  return mediaResponse(request, data, headers);
}
