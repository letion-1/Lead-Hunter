// Outreach with several leads ticked: write their drafts, or approve the drafts the person
// has read. Approval pins each draft's exact text (the hash the page showed). Nothing is sent here.
import { reviewerName } from "../../../lib/db";
import { isLocalWrite, localOnly, readJsonObject } from "../../../lib/local-request";
import { approveDraft, createDraft, readDraft } from "../../../proposal-store";

export const maxDuration = 60;
const LEAD_ID = /^(?:[0-9]{1,5}|imp-[a-f0-9]{24})$/;

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 120000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
  const results: { lead_number: string; ok: boolean; error?: string }[] = [];
  try {
    if (body.action === "write") {
      const leads = Array.isArray(body.lead_numbers) ? body.lead_numbers.map(String) : [];
      if (!leads.length || leads.length > 300 || leads.some(id => !LEAD_ID.test(id))) return Response.json({ error: "Pick between 1 and 300 leads." }, { status: 400 });
      for (const lead of new Set(leads)) {
        if (await readDraft(lead)) { results.push({ lead_number: lead, ok: true }); continue; }   // keep drafts already written or edited
        const outcome = await createDraft(lead);
        results.push("error" in outcome ? { lead_number: lead, ok: false, error: outcome.error } : { lead_number: lead, ok: true });
      }
    } else if (body.action === "approve") {
      const items = Array.isArray(body.items) ? body.items as { lead_number: string; content_hash: string }[] : [];
      if (body.confirm !== true || !items.length || items.length > 300 || items.some(item => !item || !LEAD_ID.test(String(item.lead_number)) ||
        !/^[a-f0-9]{64}$/.test(String(item.content_hash)))) {
        return Response.json({ error: "Approval must be confirmed for the drafts you reviewed." }, { status: 400 });
      }
      for (const item of items) {
        const outcome = await approveDraft(item.lead_number, item.content_hash, reviewerName(), "Approved with Approve selected");
        results.push("error" in outcome ? { lead_number: item.lead_number, ok: false, error: outcome.error } : { lead_number: item.lead_number, ok: true });
      }
    } else {
      return Response.json({ error: "Unknown action" }, { status: 400 });
    }
    return Response.json({ ok: true, done: results.filter(r => r.ok).length, failed: results.filter(r => !r.ok), results });
  } catch (error) {
    console.error("Bulk outreach action failed", error);
    return Response.json({ error: "Could not finish. Some drafts may already be done; reload to see them.", results }, { status: 500 });
  }
}
