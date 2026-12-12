// Prospects page, with several leads ticked: pick them for drafting, reject them, or delete them.
// POST /api/leads/bulk  { action: "draft" | "reject" | "delete", lead_numbers: string[] }
// "draft" shortlists them (they show under "Picked on Prospects" in Outreach) and starts
// website research for the ones not researched yet, so a draft can open with evidence.
// Nothing is written to or sent to anyone.
import { deleteProspects, getProspect, getResearchData, reviewerName, saveReview } from "../../../lib/db";
import { startResearch } from "../../../lib/research-runner";
import { setting } from "../../../lib/settings";
import { isLocalWrite, localOnly, readJsonObject } from "../../../lib/local-request";
import { revokeIfRejected } from "../../../proposal-store";

const LEAD_ID = /^(?:[0-9]{1,5}|imp-[a-f0-9]{24})$/;
const MAX = 500;

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  try {
    const input = await readJsonObject(request, 40000);
    if (!input) return Response.json({ error: "Invalid request." }, { status: 400 });
    const action = String(input.action ?? "");
    const leads = Array.isArray(input.lead_numbers) ? input.lead_numbers.map(String) : [];
    if (!["draft", "reject", "delete"].includes(action) || !leads.length || leads.length > MAX || leads.some(id => !LEAD_ID.test(id))) {
      return Response.json({ error: `Pick between 1 and ${MAX} leads.` }, { status: 400 });
    }
    const actor = reviewerName();
    if (action === "delete") {
      const result = await deleteProspects(leads, actor);
      return Response.json({ ok: true, ...result });
    }
    if (action === "draft") {
      const picked: string[] = [];
      const unresearched: string[] = [];
      for (const id of new Set(leads)) {
        const lead = await getProspect(id);
        if (!lead) continue;
        if (lead.human_decision !== "SHORTLIST") await saveReview(id, "SHORTLIST", lead.reviewer_notes || "", actor);
        picked.push(id);
        if (!(await getResearchData(id))) unresearched.push(id);
      }
      const research = unresearched.length
        ? await startResearch({ limit: unresearched.length, ai: Boolean(setting("OPENROUTER_API_KEY")), leads: unresearched,
          queue: true, onlyNew: true })
        : "none";
      return Response.json({ ok: true, picked: picked.length,
        researching: research === "started" || research === "queued" ? unresearched.length : 0, research });
    }
    let rejected = 0;
    for (const id of new Set(leads)) {
      const lead = await getProspect(id);
      if (!lead) continue;
      await saveReview(id, "REJECTED", lead.reviewer_notes || "", actor);
      await revokeIfRejected(id, "REJECTED", actor);
      rejected++;
    }
    return Response.json({ ok: true, rejected });
  } catch (error) {
    console.error("Bulk lead action failed:", error);
    return Response.json({ error: "Could not update the selected leads." }, { status: 500 });
  }
}
