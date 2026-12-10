import { DECISIONS, getProspect, reviewerName, reviewHistory, saveReview, type Decision } from "../../../lib/db";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../../lib/local-request";
import { revokeIfRejected } from "../../../proposal-store";

const LEAD_ID = /^(?:[0-9]{1,5}|imp-[a-f0-9]{24})$/;

/** Review history for one prospect: GET /api/leads/review?lead=<lead_number> */
export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const lead = new URL(request.url).searchParams.get("lead") || "";
  if (!LEAD_ID.test(lead)) return Response.json({ error: "Invalid lead" }, { status: 400 });
  if (!(await getProspect(lead))) return Response.json({ error: "Prospect not found" }, { status: 404 });
  return Response.json({ history: (await reviewHistory(lead)) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  try {
    const input = await readJsonObject(request, 8000);
    if (!input) return Response.json({ error: "Invalid request." }, { status: 400 });

    const leadNumber = String(input.lead_number ?? "");
    const decision = String(input.decision ?? "");
    const notes = String(input.notes ?? "").trim();

    if (!LEAD_ID.test(leadNumber) || !DECISIONS.includes(decision as Decision) || notes.length > 2000) {
      return Response.json({ error: "Invalid decision or notes." }, { status: 400 });
    }
    const lead = await getProspect(leadNumber);
    if (!lead || (input.company !== undefined && lead.company !== String(input.company))) {
      return Response.json({ error: "Prospect not found in current queue." }, { status: 404 });
    }

    const actor = reviewerName();
    const saved = await saveReview(leadNumber, decision as Decision, notes, actor);
    await revokeIfRejected(leadNumber, decision, actor);
    return Response.json({ ok: true, saved, history: (await reviewHistory(leadNumber)) });
  } catch (error) {
    console.error("Review save failed:", error);
    return Response.json({ error: "Could not save review decision." }, { status: 500 });
  }
}
