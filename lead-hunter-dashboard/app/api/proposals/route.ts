// Outreach drafts: list, create from evidence, regenerate, and save edits. Nothing is ever sent here.
import { allOpportunities, allProposals, database, getResearchData, listProspects, researchBriefs, researchTexts, reviewerName } from "../../lib/db";
import { cachedRows, known, readOnce } from "../../lib/row-cache";
import { demosBySlug } from "../../lib/demo-site";
import { isDemoEvidence } from "../../lib/website-email";
import { isRunning, readResearchJob } from "../../lib/research-runner";
import { usableEmails } from "../../lib/email-quality";
import { scannedEmails } from "../../lib/contact-enrichment-run";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { isGeneralKey, isServiceId, polishOutreach } from "../../lib/outreach";
import { pipeline } from "../../follow-up-store";
import {
  approvalBlocker, contentHash, evidenceCurrent, isApprovedForOutreach, isLanguage, isOfferId, outreachEvidence,
  prepareDraft, priceString, saveDraftEdits, saveNewDraft, type Proposal,
} from "../../proposal-store";
import { setting } from "../../lib/settings";
import { onlyService } from "../../lib/business-profile";

/**
 * Reads everything the list needs in a few queries, before each business is looked at (one by
 * one this was several queries and the full website texts per business, up to five times over).
 * Full texts are only loaded where a quote has to be found in them.
 */
async function preload(leads: Record<string, string>[], drafts: Record<string, Proposal>): Promise<Set<string>> {
  const [opportunities, briefs, reviews, demos, only] = await Promise.all([
    allOpportunities(), researchBriefs(), cachedRows<{ lead_number: string }>("reviews", "lead_number"), demosBySlug(), onlyService()]);
  const quoted = new Set(leads.filter(lead => {
    const found = opportunities[lead.lead_number] || [], draft = drafts[lead.lead_number];
    if (found.some(o => (!only || o.service === only) && o.evidence.some(e => e.quote))) return true;
    return Boolean(draft && !isDemoEvidence(draft.evidence_hash) && !(isServiceId(draft.service_id) && isGeneralKey(lead, draft.evidence_hash)));
  }).map(lead => lead.lead_number));
  const research = new Map(briefs.map(row => [row.lead_number, row.data]));
  for (const row of await researchTexts(quoted)) research.set(row.lead_number, row.data);
  const review = new Map(reviews.map(row => [row.lead_number, row]));
  for (const lead of leads) {
    const id = lead.lead_number, text = research.get(id);
    known(`prospect:${id}`, lead);
    known(`proposal:${id}`, drafts[id] || null);
    known(`opportunities:${id}`, opportunities[id] || []);
    known(`review:${id}`, review.get(id) || null);
    known(`research:${id}`, text ? JSON.parse(text) : null);
  }
  for (const demo of demos) known(`demo:${demo.slug}`, demo);
  // Businesses with anything to show in the pipeline; the rest are simply not contacted yet.
  return new Set((await database().all<{ lead_number: string }>("SELECT lead_number FROM send_log WHERE status = 'sent' UNION SELECT lead_number FROM replies")).map(row => row.lead_number));
}

async function stageOf(leadNumber: string, active: Set<string>) {
  if (!active.has(leadNumber)) return { stage: "not_contacted" as const, due_at: "", interested: false };
  const state = await pipeline(leadNumber);
  return { stage: state.stage, due_at: state.due_at, interested: state.interested };
}

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  return readOnce(list);
}

async function list(): Promise<Response> {
  try {
    const drafts = (await allProposals()) as Record<string, Proposal>;
    // Emails found with "Find email" on Prospects count too (older scans were only kept there).
    const scanned = await scannedEmails();
    const leads = (await listProspects()).filter(lead => lead.human_decision !== "REJECTED");
    const active = await preload(leads, drafts);
    const records = await Promise.all(leads.map(async lead => {
      const evidence = await outreachEvidence(lead.lead_number);
      const draft = drafts[lead.lead_number] || null;
      return {
        lead_number: lead.lead_number,
        company: lead.company,
        website: lead.website || "",
        // The best usable address (website-software addresses the scan picked up are skipped).
        email: usableEmails([lead.email, lead.emails, ...(scanned.get(lead.lead_number) || [])].filter(Boolean).join("; "), lead.website)[0] || "",
        human_decision: lead.human_decision,
        eligible: evidence.length > 0,
        // Researched but nothing usable found, as opposed to not researched yet.
        researched: evidence.length > 0 || Boolean(await getResearchData(lead.lead_number)),
        // Services that verified evidence supports, best first; the first one is the suggestion.
        services: [...new Set(evidence.map(e => e.service))],
        evidence: evidence[0] || null,
        draft,
        content_hash: draft ? contentHash(draft) : "",
        approved: (await isApprovedForOutreach(draft)),
        approval_blocker: draft ? (await approvalBlocker(lead.lead_number)) : null,
        stale: Boolean(draft && !(await evidenceCurrent(draft))),
        ...await stageOf(lead.lead_number, active),
      };
    }));
    const job = await readResearchJob();
    const research = isRunning(job) && job
      ? { running: true, queued: Boolean(job.queued), done: job.done || 0, total: job.total || 0 }
      : { running: false, queued: false, done: 0, total: 0 };
    return Response.json({ records, research, aiConfigured: Boolean(setting("OPENROUTER_API_KEY")), onlyService: (await onlyService()) || "" },
      { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Draft listing failed", error);
    return Response.json({ error: "Could not load outreach drafts" }, { status: 500 });
  }
}

const MAX_BODY = 8500;

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 15000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });

  const leadNumber = body.lead_number;
  if (typeof leadNumber !== "string" || !/^(?:[0-9]{1,5}|imp-[a-f0-9]{24})$/.test(leadNumber)) {
    return Response.json({ error: "Invalid lead selection" }, { status: 400 });
  }
  const action = body.action;
  if (action !== "create" && action !== "regenerate" && action !== "save") {
    return Response.json({ error: "Invalid action" }, { status: 400 });
  }

  try {
    let outcome;
    if (action === "create" || action === "regenerate") {
      if ((body.service_id !== undefined && !isServiceId(body.service_id)) ||
        (body.language !== undefined && !isLanguage(body.language))) {
        return Response.json({ error: "Choose a valid service and language" }, { status: 400 });
      }
      const prepared = await prepareDraft(leadNumber, body.service_id as never, body.language as never);
      if ("error" in prepared) return Response.json({ error: prepared.error }, { status: prepared.code });
      let draft = prepared.draft;
      let polished = false;
      const key = setting("OPENROUTER_API_KEY");
      if (body.ai === true) {
        if (!key) return Response.json({ error: "AI wording needs OPENROUTER_API_KEY in lead-hunter-dashboard/.env.local." }, { status: 409 });
        ({ draft, polished } = await polishOutreach(draft, prepared.language, key,
          setting("OPENROUTER_MODEL") || "openai/gpt-4o-mini"));
      }
      outcome = await saveNewDraft(leadNumber, prepared.service, prepared.language, draft, action === "regenerate");
      if (!("error" in outcome)) {
        return Response.json({ ok: true, proposal: outcome.proposal, polished }, { headers: { "Cache-Control": "no-store" } });
      }
    } else {
      if (typeof body.title !== "string" || body.title.trim().length < 3 || body.title.length > 200 ||
        typeof body.text !== "string" || body.text.trim().length < 20 || body.text.length > MAX_BODY ||
        typeof body.reviewer_notes !== "string" || body.reviewer_notes.length > 2000 ||
        typeof body.price_eur !== "string" || !isOfferId(body.service_id) || !isLanguage(body.language)) {
        return Response.json({ error: "Invalid draft fields or length" }, { status: 400 });
      }
      let amount = "";
      try { amount = priceString(body.price_eur.trim()); }
      catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Invalid price" }, { status: 400 }); }
      outcome = await saveDraftEdits(leadNumber, {
        title: body.title.trim(), body: body.text, reviewer_notes: body.reviewer_notes,
        price_eur: amount, service_id: body.service_id, language: body.language,
      }, reviewerName());
    }
    if ("error" in outcome) return Response.json({ error: outcome.error }, { status: outcome.code });
    return Response.json({ ok: true, proposal: outcome.proposal }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Draft save failed", error);
    return Response.json({ error: "Could not save the draft" }, { status: 500 });
  }
}
