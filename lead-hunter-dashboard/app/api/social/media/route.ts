// Serves a post's rendered image or video to the Social page for preview.
import { readMedia } from "../../../lib/files";
import { isLocalRequest, localOnly } from "../../../lib/local-request";
import { mediaResponse } from "../../../lib/media-response";
import { mediaState, readPost } from "../../../social-store";

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const post = await readPost(Number(new URL(request.url).searchParams.get("id")));
  if (!post || (await mediaState(post)).state !== "ready") return new Response("Not found", { status: 404 });
  const data = await readMedia(`social/${post.media_path}`);
  if (!data) return new Response("Not found", { status: 404 });
  const image = post.media_path.endsWith(".png");
  return mediaResponse(request, data, {
    "Content-Type": image ? "image/png" : "video/mp4", "Cache-Control": "no-store",
    "Content-Disposition": `inline; filename="${image ? "card.png" : "short.mp4"}"` });
}
