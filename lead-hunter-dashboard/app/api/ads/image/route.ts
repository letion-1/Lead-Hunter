// Serves an ad picture to the Ads page for preview. Only files the campaign itself lists.
import { validImageFile, readCampaign } from "../../../ads-store";
import { mediaType, readMedia } from "../../../lib/files";
import { isLocalRequest, localOnly } from "../../../lib/local-request";

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const params = new URL(request.url).searchParams;
  const campaign = await readCampaign(Number(params.get("id")));
  const file = String(params.get("file") || "");
  const listed = campaign?.plan?.ads.some(ad => ad.images.some(image => image.file === file && image.state === "ready"));
  if (!listed || !validImageFile(file)) return new Response("Not found", { status: 404 });
  const data = await readMedia(file);
  if (!data) return new Response("Not found", { status: 404 });
  return new Response(new Uint8Array(data), { headers: { "Content-Type": mediaType(file), "Cache-Control": "private, max-age=86400" } });
}
