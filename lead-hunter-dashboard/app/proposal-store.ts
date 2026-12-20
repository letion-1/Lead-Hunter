import { createHash } from "node:crypto";
import {
  addApprovalEvent, getProposal, getProspect, getResearchData, getReview, opportunitiesFor, saveReview, tx, now, writeProposal,
  type Lead, type ProposalRow,
} from "./lib/db";
import {
  composeOutreach, currentEvidenceKeys, defaultLanguage, draftingEvidence, isServiceId, lockedEvidence, type Draft,
  type Evidence, type ServiceId,
} from "./lib/outreach";
import { emailLink, focusService, onlyService, ownPitch, servicePage, signatureWebsite } from "./lib/business-profile";
import { setting } from "./lib/settings";
import { contentHash as demoHash, demoBySlug } from "./lib/demo-site";
import { isDemoEvidence, parseDemoEvidence } from "./lib/website-email";

export type { Lead } from "./lib/db";
export type EvidencePage = { url: string; excerpt: string };
export type Research = {
  company?: string;
  ai_status?: string;
  evidence_status?: string;
  updated_at?: string;
  pages?: EvidencePage[];
  source_url?: string;
  source_quote?: string;
  potential_opportunity?: string;
  discovery_question?: string;
};
export type Language = "en" | "de";
/** Phase 4 outreach drafts use the five services; older internal proposals used the legacy ids. */
export type LegacyOfferId = "receptionist" | "quotation" | "crm" | "platform" | "custom";
export type OfferId = ServiceId | LegacyOfferId;
export type Proposal = ProposalRow & { service_id: OfferId; language: Language };

export const offers: Record<OfferId, { en: string; de: string; legacy?: true }> = {
  ai_receptionist: { en: "AI Receptionist", de: "KI-Telefonassistenz" },
  ai_automation: { en: "AI Workflow Automation", de: "KI-Prozessautomatisierung" },
  ai_video_marketing: { en: "AI Video Marketing", de: "KI-Videomarketing" },
  web_development: { en: "Website Development", de: "Webentwicklung" },
  custom_app: { en: "Custom App", de: "Individuelle Software" },
  receptionist: { en: "AI Receptionist & Appointment Intake (older proposal)", de: "KI-Telefonassistenz", legacy: true },
  quotation: { en: "Enquiry & Quotation Automation (older proposal)", de: "Anfrage- und Angebotserfassung", legacy: true },
  crm: { en: "CRM & Customer Follow-up Workflow (older proposal)", de: "CRM- und Nachfassprozess", legacy: true },
  platform: { en: "Integrated Operations Platform (older proposal)", de: "Integrierte Betriebsplattform", legacy: true },
  custom: { en: "Custom Multi-system Solution (older proposal)", de: "Individuelle Systemintegration", legacy: true },
};

export function isOfferId(value: unknown): value is OfferId {
  return typeof value === "string" && Object.hasOwn(offers, value);
}
export function isLanguage(value: unknown): value is Language {
  return value === "en" || value === "de";
}
export async function readResearch(number: string): Promise<Research | null> {
  return getResearchData<Research>(number);
}
export async function readDraft(number: string): Promise<Proposal | null> {
  return (await getProposal(number)) as Proposal | null;
}

// ------------------------------------------------------------ evidence
const compact = (value: string) => value.replace(/\s+/g, " ").trim().toLocaleLowerCase();

/** Older (Phase 2) evidence: one AI quotation, verified on a stored page. */
export function verifiedEvidence(research: Research | null): boolean {
  if (!research || research.ai_status !== "ai_review_required") return false;
  const url = research.source_url || "";
  const quote = (research.source_quote || "").replace(/\s+/g, " ").trim();
  if (!url || !quote || quote.split(/\s+/).length < 6 || quote.split(/\s+/).length > 20) return false;
  return (research.pages || []).some(page =>
    page.url === url && compact(page.excerpt || "").includes(compact(quote))
  );
}
export function evidenceHash(research: Research): string {
  return createHash("sha256").update(JSON.stringify([
    research.source_url || "", research.source_quote || "", research.updated_at || "",
  ])).digest("hex");
}

/**
 * Evidence a new outreach draft can open with, best opportunity first. With "Only pitch" set
 * (My business), only that service is ever offered, whatever else fits the prospect.
 */
export async function outreachEvidence(leadNumber: string, service?: ServiceId): Promise<Evidence[]> {
  const lead = await getProspect(leadNumber);
  if (!lead) return [];
  const only = await onlyService();
  if (only && service && service !== only) return [];
  const research = await readResearch(leadNumber), opps = await opportunitiesFor(leadNumber);
  return only ? lockedEvidence(lead, research, opps, only) : draftingEvidence(lead, research, opps, service);
}

/** True while the evidence the draft was written from is still found in the latest research. */
export async function evidenceCurrent(proposal: Proposal | null): Promise<boolean> {
  if (!proposal) return false;
  // A website email links a demo: it holds while that exact demo is still published.
  if (isDemoEvidence(proposal.evidence_hash)) return demoStillPublished(proposal.lead_number, proposal.evidence_hash);
  const research = await readResearch(proposal.lead_number);
  if (!isServiceId(proposal.service_id)) {
    return Boolean(research && verifiedEvidence(research) && proposal.evidence_hash === evidenceHash(research));
  }
  const lead = await getProspect(proposal.lead_number);
  return Boolean(lead && currentEvidenceKeys(lead, research, (await opportunitiesFor(proposal.lead_number))).has(proposal.evidence_hash));
}

/** True while the demo a website email links is published, belongs to this business and is unchanged. */
export async function demoStillPublished(leadNumber: string, evidence: string): Promise<boolean> {
  const key = parseDemoEvidence(evidence);
  if (!key) return false;
  const demo = await demoBySlug(key.slug);
  return Boolean(demo && demo.lead_number === leadNumber && demo.status === "APPROVED" &&
    demo.approved_hash === demoHash(demo.content) && demo.approved_hash === key.hash);
}

export function priceString(value: string): string {
  if (value === "") return "";
  if (!/^(0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(value)) throw new Error("Enter a valid EUR amount (up to 9999999.99), or leave it blank.");
  return value;
}

/** Who signs outreach drafts. */
export function senderName(): string {
  return (setting("OUTREACH_SENDER_NAME") || "").trim().slice(0, 80);
}

// ------------------------------------------------------------ draft workflow
// Every function below re-reads the current state inside one transaction, so a
// decision is always made on the latest data.

type Outcome = { code: number; error: string } | { code: 200; proposal: Proposal };
const fail = (code: number, error: string): Outcome => ({ code, error });

/** Hash of exactly what a human approves. Any change to it voids the approval. */
export function contentHash(p: Pick<Proposal, "title" | "body" | "price_eur" | "service_id" | "language" | "evidence_hash">): string {
  return createHash("sha256").update(JSON.stringify([
    p.title, p.body, p.price_eur, p.service_id, p.language, p.evidence_hash,
  ])).digest("hex");
}

/**
 * True only when a human approved this exact content and its evidence still holds.
 * A future sender must call this immediately before sending.
 */
export async function isApprovedForOutreach(proposal: Proposal | null): Promise<boolean> {
  return Boolean(proposal && proposal.status === "APPROVED" && proposal.approved_hash &&
    proposal.approved_hash === contentHash(proposal) && (await evidenceCurrent(proposal)));
}

export type Prepared = { code: 200; lead: Lead; service: ServiceId; language: Language; draft: Draft } |
  { code: number; error: string };

/** Compose a rules-based draft from the best verified evidence (nothing is saved yet). */
export async function prepareDraft(leadNumber: string, service?: ServiceId, language?: Language): Promise<Prepared> {
  const lead = await getProspect(leadNumber);
  if (!lead) return { code: 404, error: "Lead not found" };
  if (lead.human_decision === "REJECTED") return { code: 409, error: "This prospect was rejected in review." };
  const only = await onlyService();
  if (only && service && service !== only) {
    return { code: 409, error: `Emails are set to pitch only ${offers[only].en}. To write about another service, change "Only pitch" in Settings > My business.` };
  }
  const found = await outreachEvidence(leadNumber, service);
  const focus = service ? null : await focusService();
  const evidence = (focus && found.find(item => item.service === focus)) || found[0];
  if (!evidence) {
    return { code: 409, error: service
      ? "No verified evidence supports this service yet. Pick another service or research the prospect again."
      : "Research this prospect first: Lead Hunter needs something specific from their website, listing or X post to open the email with." };
  }
  const lang = language || defaultLanguage(lead);
  const offer = evidence.signal === "no_website" ? "" : await ownPitch(evidence.service, lang);
  // Every email links the same examples page (the lead service's) and signs off with the homepage.
  return { code: 200, lead, service: evidence.service, language: lang,
    draft: composeOutreach(lead, evidence, lang, senderName(), offer,
      (await emailLink()) || (await servicePage(evidence.service)), await signatureWebsite()) };
}

/** Save a new draft. `replace` overwrites an unapproved draft (for example after choosing another service). */
export async function saveNewDraft(leadNumber: string, service: ServiceId, language: Language, draft: Draft,
  replace = false): Promise<Outcome> {
  return tx(async db => {
    const lead = await getProspect(leadNumber);
    if (!lead) return fail(404, "Lead not found");
    const prior = await readDraft(leadNumber);
    if (prior && !replace) return fail(409, "A draft already exists for this business. Edit it instead of overwriting it.");
    if (prior?.status === "APPROVED") return fail(409, "Withdraw the approval before replacing an approved draft.");
    const stamp = now();
    const proposal: Proposal = {
      lead_number: leadNumber, company: (lead.company || "").trim(), status: "DRAFT", service_id: service, language,
      price_eur: "", title: draft.title, body: draft.body, reviewer_notes: prior?.reviewer_notes || "",
      source_url: draft.source_url, source_quote: draft.source_quote, evidence_hash: draft.evidence_hash,
      approved_hash: "", approved_by: "", approved_at: "", created_at: prior?.created_at || stamp, updated_at: stamp,
    };
    await writeProposal(db, proposal);
    return { code: 200, proposal };
  });
}

/** Compose and save a rules-based draft in one step. */
export async function createDraft(leadNumber: string, service?: ServiceId, language?: Language, replace = false): Promise<Outcome> {
  const prepared = await prepareDraft(leadNumber, service, language);
  if ("error" in prepared) return prepared;
  return await saveNewDraft(leadNumber, prepared.service, prepared.language, prepared.draft, replace);
}

export type DraftEdits = Pick<Proposal, "title" | "body" | "reviewer_notes" | "price_eur" | "service_id" | "language">;

export async function saveDraftEdits(leadNumber: string, edits: DraftEdits, actor: string): Promise<Outcome> {
  return tx(async db => {
    const prior = await readDraft(leadNumber);
    if (!prior) return fail(404, "Create a draft before saving edits.");
    if (!(await evidenceCurrent(prior))) {
      return fail(409, "The evidence behind this draft is no longer found in the latest research. Create a new draft from the current evidence.");
    }
    const stamp = now();
    const next: Proposal = { ...prior, ...edits, updated_at: stamp };
    if (prior.status === "APPROVED" && contentHash(next) !== prior.approved_hash) {
      next.status = "DRAFT";
      next.approved_hash = ""; next.approved_by = ""; next.approved_at = "";
      await addApprovalEvent(db, {
        lead_number: leadNumber, action: "INVALIDATED", actor,
        reason: "Draft edited after approval", content_hash: contentHash(next), created_at: stamp,
      });
    }
    await writeProposal(db, next);
    return { code: 200, proposal: next };
  });
}

/** Why a draft cannot be approved yet, or null when it can. */
export async function approvalBlocker(leadNumber: string): Promise<string | null> {
  const proposal = await readDraft(leadNumber);
  if (!proposal) return "Create and review a draft first.";
  if (proposal.status === "APPROVED") return "This draft is already approved.";
  // Approving a draft also shortlists the prospect; only a rejected one is refused.
  if ((await getReview(leadNumber))?.decision === "REJECTED") return "This prospect was rejected in review. Change that on Prospects first if you want to email them.";
  if (!(await evidenceCurrent(proposal))) {
    return isDemoEvidence(proposal.evidence_hash)
      ? "The demo website this email links was changed or unpublished. Publish the demo on Websites, then write the email again."
      : "The evidence behind this draft changed or is no longer found. Create a new draft before approving.";
  }
  return null;
}

export async function approveDraft(leadNumber: string, expectedHash: string, actor: string, reason: string): Promise<Outcome> {
  return tx(async db => {
    const blocker = await approvalBlocker(leadNumber);
    if (blocker) return fail(409, blocker);
    const proposal = (await readDraft(leadNumber)) as Proposal;
    const hash = contentHash(proposal);
    if (hash !== expectedHash) return fail(409, "The draft changed since you opened it. Reload and review it again.");
    const stamp = now();
    // Approving outreach is the decision to contact them, so the prospect moves to the shortlist.
    const review = await getReview(leadNumber);
    if (review?.decision !== "SHORTLIST") await saveReview(leadNumber, "SHORTLIST", review?.notes || "", actor);
    const next: Proposal = { ...proposal, status: "APPROVED", approved_hash: hash, approved_by: actor, approved_at: stamp };
    await writeProposal(db, next);
    await addApprovalEvent(db, { lead_number: leadNumber, action: "APPROVED", actor, reason, content_hash: hash, created_at: stamp });
    return { code: 200, proposal: next };
  });
}

export async function revokeApproval(leadNumber: string, actor: string, reason: string): Promise<Outcome> {
  return tx(async db => {
    const proposal = await readDraft(leadNumber);
    if (!proposal) return fail(404, "No draft for this prospect.");
    if (proposal.status !== "APPROVED") return fail(409, "This draft is not approved.");
    const stamp = now();
    const next: Proposal = { ...proposal, status: "DRAFT", approved_hash: "", approved_by: "", approved_at: "" };
    await writeProposal(db, next);
    await addApprovalEvent(db, {
      lead_number: leadNumber, action: "REVOKED", actor, reason, content_hash: contentHash(proposal), created_at: stamp,
    });
    return { code: 200, proposal: next };
  });
}

/** Moving a prospect off the shortlist withdraws any outreach approval it had. */
export async function revokeIfRejected(leadNumber: string, decision: string, actor: string): Promise<void> {
  if (decision === "SHORTLIST") return;
  const proposal = await readDraft(leadNumber);
  if (proposal?.status === "APPROVED") await revokeApproval(leadNumber, actor, `Review decision changed to ${decision}`);
}
