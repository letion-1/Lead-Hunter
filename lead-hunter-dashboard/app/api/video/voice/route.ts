// The Voice tab: list voices, price one, make one (needs the confirmed price and an owner or
// admin), or lay one over a video. Deleting goes through /api/video like every studio item.
import { addVoiceOver, listVoices, makeVoice, voiceQuote } from "../../../video-voice";
import { adminOnly, isAdmin, isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../../lib/local-request";

export const maxDuration = 300;

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  return Response.json({ voices: await listVoices() }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 40000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
  try {
    if (body.action === "quote") return Response.json({ quote: await voiceQuote(body) });
    if (body.action === "make") {
      if (body.confirm !== true || typeof body.quote_hash !== "string") return Response.json({ error: "Confirm the price first." }, { status: 400 });
      if (!isAdmin()) return adminOnly();
      const made = await makeVoice(body, body.quote_hash);
      return "error" in made ? Response.json({ error: made.error }, { status: made.code }) : Response.json({ voice: made.voice });
    }
    if (body.action === "use") {
      const outcome = await addVoiceOver(Number(body.voice), Number(body.project));
      return "error" in outcome ? Response.json({ error: outcome.error }, { status: outcome.code }) : Response.json({ note: outcome.note });
    }
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    console.error("Voice request failed", error);
    return Response.json({ error: error instanceof Error ? error.message : "Request failed" }, { status: 500 });
  }
}
