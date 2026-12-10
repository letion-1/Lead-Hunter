// Draft outreach for the top-ranked prospects in one go. Drafts only: nothing is sent,
// and each draft still needs a shortlist decision and a human approval.
import { rankedProspects } from "../../lib/db";
import { isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { focusService } from "../../lib/business-profile";
import { polishOutreach } from "../../lib/outreach";
import { prepareDraft, readDraft, saveNewDraft } from "../../proposal-store";
import { setting } from "../../lib/settings";

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 300);
  const limit = Number(body?.limit);
  if (!body || !Number.isInteger(limit) || limit < 1 || limit > 30 || typeof body.ai !== "boolean") {
    return Response.json({ error: "Choose how many drafts (1 to 30) and whether to use AI wording." }, { status: 400 });
  }
  const key = setting("OPENROUTER_API_KEY");
  if (body.ai && !key) {
    return Response.json({ error: "AI wording needs OPENROUTER_API_KEY in lead-hunter-dashboard/.env.local." }, { status: 409 });
  }
  const created: { lead_number: string; company: string; service: string; polished: boolean }[] = [];
  const skipped: { lead_number: string; company: string; reason: string }[] = [];
  try {
    for (const prospect of (await rankedProspects(100, (await focusService()) || ""))) {
      if (created.length >= limit) break;
      if ((await readDraft(prospect.lead_number))) continue;
      const prepared = await prepareDraft(prospect.lead_number);
      if ("error" in prepared) {
        skipped.push({ lead_number: prospect.lead_number, company: prospect.company, reason: prepared.error });
        continue;
      }
      let { draft } = prepared;
      let polished = false;
      if (body.ai && key) {
        ({ draft, polished } = await polishOutreach(draft, prepared.language, key,
          setting("OPENROUTER_MODEL") || "openai/gpt-4o-mini"));
      }
      const outcome = await saveNewDraft(prospect.lead_number, prepared.service, prepared.language, draft);
      if ("error" in outcome) skipped.push({ lead_number: prospect.lead_number, company: prospect.company, reason: outcome.error });
      else created.push({ lead_number: prospect.lead_number, company: prospect.company, service: prepared.service, polished });
    }
    return Response.json({ ok: true, created, skipped }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Batch drafting failed", error);
    return Response.json({ error: "Could not create the drafts", created, skipped }, { status: 500 });
  }
}
