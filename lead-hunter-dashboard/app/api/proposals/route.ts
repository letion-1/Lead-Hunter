import { allProposals, allResearchData, listProspects, reviewerName } from "../../lib/db";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import {
  approvalBlocker, contentHash, createDraft, evidenceHash, isApprovedForOutreach, isLanguage, isOfferId,
  priceString, saveDraftEdits, verifiedEvidence, type Proposal, type Research,
} from "../../proposal-store";

export async function GET(request: Request) {
  if (!isLocalRequest(request)) return localOnly();
  try {
    const research = allResearchData<Research>();
    const drafts = allProposals() as Record<string, Proposal>;
    const records = listProspects().map(lead => {
      const found = research[lead.lead_number] || null;
      const draft = drafts[lead.lead_number] || null;
      const eligible = verifiedEvidence(found);
      return {
        lead_number: lead.lead_number,
        company: lead.company,
        website: lead.website || "",
        human_decision: lead.human_decision,
        ai_status: found?.ai_status || lead.ai_status || "not_analyzed",
        source_url: eligible ? found?.source_url || "" : "",
        source_quote: eligible ? found?.source_quote || "" : "",
        potential_opportunity: eligible ? found?.potential_opportunity || "" : "",
        eligible,
        draft,
        content_hash: draft ? contentHash(draft) : "",
        approved: isApprovedForOutreach(draft, found),
        approval_blocker: draft ? approvalBlocker(lead.lead_number) : null,
        stale: Boolean(draft && (!eligible || !found || draft.evidence_hash !== evidenceHash(found))),
      };
    });
    return Response.json({ records }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Proposal listing failed", error);
    return Response.json({ error: "Could not load proposal data" }, { status: 500 });
  }
}

const MAX_BODY = 8500;

export async function POST(request: Request) {
  if (!isLocalWrite(request)) return localOnly();
  const body = await readJsonObject(request, 15000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });

  const leadNumber = body.lead_number;
  if (typeof leadNumber !== "string" || !/^(?:[0-9]{1,5}|imp-[a-f0-9]{24})$/.test(leadNumber)) {
    return Response.json({ error: "Invalid lead selection" }, { status: 400 });
  }
  const action = body.action;
  if (action !== "create" && action !== "save") return Response.json({ error: "Invalid action" }, { status: 400 });

  try {
    let outcome;
    if (action === "create") {
      if (!isOfferId(body.service_id) || !isLanguage(body.language)) {
        return Response.json({ error: "Choose a valid service and language" }, { status: 400 });
      }
      outcome = createDraft(leadNumber, body.service_id, body.language);
    } else {
      if (typeof body.title !== "string" || body.title.trim().length < 3 || body.title.length > 200 ||
        typeof body.text !== "string" || body.text.trim().length < 20 || body.text.length > MAX_BODY ||
        typeof body.reviewer_notes !== "string" || body.reviewer_notes.length > 2000 ||
        typeof body.price_eur !== "string" || !isOfferId(body.service_id) || !isLanguage(body.language)) {
        return Response.json({ error: "Invalid proposal fields or length" }, { status: 400 });
      }
      let amount = "";
      try { amount = priceString(body.price_eur.trim()); }
      catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Invalid price" }, { status: 400 }); }
      outcome = saveDraftEdits(leadNumber, {
        title: body.title.trim(), body: body.text, reviewer_notes: body.reviewer_notes,
        price_eur: amount, service_id: body.service_id, language: body.language,
      }, reviewerName());
    }
    if ("error" in outcome) return Response.json({ error: outcome.error }, { status: outcome.code });
    return Response.json({ ok: true, proposal: outcome.proposal }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Proposal save failed", error);
    return Response.json({ error: "Could not save proposal" }, { status: 500 });
  }
}
