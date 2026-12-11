// Prospects page, with several leads ticked: reject them all, or delete them.
// POST /api/leads/bulk  { action: "reject" | "delete", lead_numbers: string[] }
import { deleteProspects, getProspect, reviewerName, saveReview } from "../../../lib/db";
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
    if (!["reject", "delete"].includes(action) || !leads.length || leads.length > MAX || leads.some(id => !LEAD_ID.test(id))) {
      return Response.json({ error: `Pick between 1 and ${MAX} leads.` }, { status: 400 });
    }
    const actor = reviewerName();
    if (action === "delete") {
      const result = await deleteProspects(leads, actor);
      return Response.json({ ok: true, ...result });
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
