import { readDraft, readLeads, readResearch, verifiedEvidence, evidenceHash, isOfferId, isLanguage, priceString, createProposal, saveDraft, type Proposal } from "../../proposal-store";



function permitted(request: Request): boolean {
  if (process.env.NODE_ENV !== "development") return false;
  const host = request.headers.get("host") || "";
  if (!/^(127\.0\.0\.1|localhost):3001$/.test(host)) return false;
  const origin = request.headers.get("origin");
  try { return !origin || new URL(origin).host === host; } catch { return false; }
}

export async function GET(request: Request) {
  if (!permitted(request)) return Response.json({ error: "Local development only" }, { status: 403 });
  try {
    const leads = await readLeads();
    const records = await Promise.all(leads.map(async lead => {
      const [research, draft] = await Promise.all([readResearch(lead.lead_number), readDraft(lead.lead_number)]);
      const eligible = verifiedEvidence(research);
      return {
        lead_number: lead.lead_number,
        company: lead.company,
        website: lead.website || "",
        ai_status: research?.ai_status || lead.ai_status || "not_analyzed",
        source_url: eligible ? research?.source_url || "" : "",
        source_quote: eligible ? research?.source_quote || "" : "",
        potential_opportunity: eligible ? research?.potential_opportunity || "" : "",
        eligible,
        draft: draft || null,
        stale: Boolean(draft && (!eligible || !research || draft.evidence_hash !== evidenceHash(research))),
      };
    }));
    return Response.json({ records }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Proposal listing failed", error);
    return Response.json({ error: "Could not load proposal data" }, { status: 500 });
  }
}

const MAX_BODY = 8500;
let writeQueue: Promise<unknown> = Promise.resolve();
export async function POST(request: Request) {
  if (!permitted(request) || request.headers.get("x-intrigue-local") !== "1") {
    return Response.json({ error: "Local development only" }, { status: 403 });
  }
  let body: Record<string, unknown>;
  try {
    const raw = await request.text();
    if (raw.length > 15000) return Response.json({ error: "Request too large" }, { status: 413 });
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Invalid JSON object");
    body = parsed as Record<string, unknown>;
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const leadNumber = body.lead_number;
  if (typeof leadNumber !== "string" || !/^(?:[0-9]{1,5}|imp-[a-f0-9]{24})$/.test(leadNumber)) {
    return Response.json({ error: "Invalid lead selection" }, { status: 400 });
  }
  const action = body.action;
  if (action !== "create" && action !== "save") return Response.json({ error: "Invalid action" }, { status: 400 });

  const task = writeQueue.then(async () => {
    const leads = await readLeads();
    const lead = leads.find(item => item.lead_number === leadNumber);
    if (!lead) return { code: 404, error: "Lead not found" };
    const research = await readResearch(leadNumber);
    if (!verifiedEvidence(research) || !research) {
      return { code: 409, error: "Research needs a verified source quotation before a proposal can be drafted." };
    }
    const prior = await readDraft(leadNumber);
    if (action === "create") {
      if (prior) return { code: 409, error: "A draft already exists for this business. Edit it instead of overwriting it." };
      if (!isOfferId(body.service_id) || !isLanguage(body.language)) {
        return { code: 400, error: "Choose a valid service and language" };
      }
      const proposal = createProposal(lead, research, body.service_id, body.language);
      await saveDraft(proposal);
      return { code: 200, proposal };
    }
    if (!prior) return { code: 404, error: "Create a draft before saving edits." };
    if (prior.evidence_hash !== evidenceHash(research)) {
      return { code: 409, error: "Research has changed since this draft was created. Preserve the draft and review the new evidence before updating." };
    }
    if (typeof body.title !== "string" || body.title.trim().length < 3 || body.title.length > 200 ||
      typeof body.text !== "string" || body.text.trim().length < 20 || body.text.length > MAX_BODY ||
      typeof body.reviewer_notes !== "string" || body.reviewer_notes.length > 2000 ||
      typeof body.price_eur !== "string" || !isOfferId(body.service_id) || !isLanguage(body.language)) {
      return { code: 400, error: "Invalid proposal fields or length" };
    }
    let amount = "";
    try { amount = priceString(body.price_eur.trim()); }
    catch (error) { return { code: 400, error: error instanceof Error ? error.message : "Invalid price" }; }
    const proposal: Proposal = {
      ...prior,
      title: body.title.trim(), body: body.text, reviewer_notes: body.reviewer_notes,
      price_eur: amount, language: body.language, service_id: body.service_id,
      updated_at: new Date().toISOString(),
      status: "DRAFT", contact_permission: "NOT_ASSESSED_DO_NOT_SEND",
    };
    await saveDraft(proposal);
    return { code: 200, proposal };
  });
  writeQueue = task.then(() => undefined, () => undefined);
  try {
    const outcome = await task;
    if ("error" in outcome) return Response.json({ error: outcome.error }, { status: outcome.code });
    return Response.json({ ok: true, proposal: outcome.proposal }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Proposal save failed", error);
    return Response.json({ error: "Could not save proposal" }, { status: 500 });
  }
}

