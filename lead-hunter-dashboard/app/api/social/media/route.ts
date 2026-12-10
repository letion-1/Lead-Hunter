// Serves a post's rendered image or video to the Social page for preview.
import { readFileSync } from "node:fs";
import { isLocalRequest, localOnly } from "../../../lib/local-request";
import { mediaFile, mediaState, readPost } from "../../../social-store";

export async function GET(request: Request) {
  if (!isLocalRequest(request)) return localOnly();
  const post = readPost(Number(new URL(request.url).searchParams.get("id")));
  if (!post || mediaState(post).state !== "ready") return new Response("Not found", { status: 404 });
  const file = mediaFile(post);
  return new Response(readFileSync(file), { headers: {
    "Content-Type": file.endsWith(".png") ? "image/png" : "video/mp4", "Cache-Control": "no-store",
    "Content-Disposition": `inline; filename="${file.endsWith(".png") ? "card.png" : "short.mp4"}"` } });
}
