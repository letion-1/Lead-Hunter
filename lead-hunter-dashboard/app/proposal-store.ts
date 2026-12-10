import { createHash } from "node:crypto";
import {
  addApprovalEvent, getProposal, getProspect, getResearchData, getReview, opportunitiesFor, tx, now, writeProposal,
  type Lead, type ProposalRow,
} from "./lib/db";
import {
  composeOutreach, currentEvidenceKeys, defaultLanguage, draftingEvidence, isServiceId, type Draft,
  type Evidence, type ServiceId,
} from "./lib/outreach";
import { setting } from "./lib/settings";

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
export function readResearch(number: string): Research | null {
  return getResearchData<Research>(number);
}
export function readDraft(number: string): Proposal | null {
  return getProposal(number) as Proposal | null;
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

/** Evidence a new outreach draft can open with, best opportunity first. */
export function outreachEvidence(leadNumber: string, service?: ServiceId): Evidence[] {
  const lead = getProspect(leadNumber);
  return lead ? draftingEvidence(lead, readResearch(leadNumber), opportunitiesFor(leadNumber), service) : [];
}

/** True while the evidence the draft was written from is still found in the latest research. */
export function evidenceCurrent(proposal: Proposal | null): boolean {
  if (!proposal) return false;
  const research = readResearch(proposal.lead_number);
  if (!isServiceId(proposal.service_id)) {
    return Boolean(research && verifiedEvidence(research) && proposal.evidence_hash === evidenceHash(research));
  }
  const lead = getProspect(proposal.lead_number);
  return Boolean(lead && currentEvidenceKeys(lead, research, opportunitiesFor(proposal.lead_number)).has(proposal.evidence_hash));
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
export function isApprovedForOutreach(proposal: Proposal | null): boolean {
  return Boolean(proposal && proposal.status === "APPROVED" && proposal.approved_hash &&
    proposal.approved_hash === contentHash(proposal) && evidenceCurrent(proposal));
}

export type Prepared = { code: 200; lead: Lead; service: ServiceId; language: Language; draft: Draft } |
  { code: number; error: string };

/** Compose a rules-based draft from the best verified evidence (nothing is saved yet). */
export function prepareDraft(leadNumber: string, service?: ServiceId, language?: Language): Prepared {
  const lead = getProspect(leadNumber);
  if (!lead) return { code: 404, error: "Lead not found" };
  if (lead.human_decision === "REJECTED") return { code: 409, error: "This prospect was rejected in review." };
  const evidence = outreachEvidence(leadNumber, service)[0];
  if (!evidence) {
    return { code: 409, error: service
      ? "No verified evidence supports this service yet. Pick another service or research the prospect again."
      : "Research this prospect first: a draft needs verified evidence from its website, listing or X post." };
  }
  const lang = language || defaultLanguage(lead);
  return { code: 200, lead, service: evidence.service, language: lang, draft: composeOutreach(lead, evidence, lang, senderName()) };
}

/** Save a new draft. `replace` overwrites an unapproved draft (for example after choosing another service). */
export function saveNewDraft(leadNumber: string, service: ServiceId, language: Language, draft: Draft,
  replace = false): Outcome {
  return tx(db => {
    const lead = getProspect(leadNumber);
    if (!lead) return fail(404, "Lead not found");
    const prior = readDraft(leadNumber);
    if (prior && !replace) return fail(409, "A draft already exists for this business. Edit it instead of overwriting it.");
    if (prior?.status === "APPROVED") return fail(409, "Withdraw the approval before replacing an approved draft.");
    const stamp = now();
    const proposal: Proposal = {
      lead_number: leadNumber, company: (lead.company || "").trim(), status: "DRAFT", service_id: service, language,
      price_eur: "", title: draft.title, body: draft.body, reviewer_notes: prior?.reviewer_notes || "",
      source_url: draft.source_url, source_quote: draft.source_quote, evidence_hash: draft.evidence_hash,
      approved_hash: "", approved_by: "", approved_at: "", created_at: prior?.created_at || stamp, updated_at: stamp,
    };
    writeProposal(db, proposal);
    return { code: 200, proposal };
  });
}

/** Compose and save a rules-based draft in one step. */
export function createDraft(leadNumber: string, service?: ServiceId, language?: Language, replace = false): Outcome {
  const prepared = prepareDraft(leadNumber, service, language);
  if ("error" in prepared) return prepared;
  return saveNewDraft(leadNumber, prepared.service, prepared.language, prepared.draft, replace);
}

export type DraftEdits = Pick<Proposal, "title" | "body" | "reviewer_notes" | "price_eur" | "service_id" | "language">;

export function saveDraftEdits(leadNumber: string, edits: DraftEdits, actor: string): Outcome {
  return tx(db => {
    const prior = readDraft(leadNumber);
    if (!prior) return fail(404, "Create a draft before saving edits.");
    if (!evidenceCurrent(prior)) {
      return fail(409, "The evidence behind this draft is no longer found in the latest research. Create a new draft from the current evidence.");
    }
    const stamp = now();
    const next: Proposal = { ...prior, ...edits, updated_at: stamp };
    if (prior.status === "APPROVED" && contentHash(next) !== prior.approved_hash) {
      next.status = "DRAFT";
      next.approved_hash = ""; next.approved_by = ""; next.approved_at = "";
      addApprovalEvent(db, {
        lead_number: leadNumber, action: "INVALIDATED", actor,
        reason: "Draft edited after approval", content_hash: contentHash(next), created_at: stamp,
      });
    }
    writeProposal(db, next);
    return { code: 200, proposal: next };
  });
}

/** Why a draft cannot be approved yet, or null when it can. */
export function approvalBlocker(leadNumber: string): string | null {
  const proposal = readDraft(leadNumber);
  if (!proposal) return "Create and review a draft first.";
  if (proposal.status === "APPROVED") return "This draft is already approved.";
  if (getReview(leadNumber)?.decision !== "SHORTLIST") return "Shortlist the prospect in the review queue before approving outreach.";
  if (!evidenceCurrent(proposal)) return "The evidence behind this draft changed or is no longer found. Create a new draft before approving.";
  return null;
}

export function approveDraft(leadNumber: string, expectedHash: string, actor: string, reason: string): Outcome {
  return tx(db => {
    const blocker = approvalBlocker(leadNumber);
    if (blocker) return fail(409, blocker);
    const proposal = readDraft(leadNumber) as Proposal;
    const hash = contentHash(proposal);
    if (hash !== expectedHash) return fail(409, "The draft changed since you opened it. Reload and review it again.");
    const stamp = now();
    const next: Proposal = { ...proposal, status: "APPROVED", approved_hash: hash, approved_by: actor, approved_at: stamp };
    writeProposal(db, next);
    addApprovalEvent(db, { lead_number: leadNumber, action: "APPROVED", actor, reason, content_hash: hash, created_at: stamp });
    return { code: 200, proposal: next };
  });
}

export function revokeApproval(leadNumber: string, actor: string, reason: string): Outcome {
  return tx(db => {
    const proposal = readDraft(leadNumber);
    if (!proposal) return fail(404, "No draft for this prospect.");
    if (proposal.status !== "APPROVED") return fail(409, "This draft is not approved.");
    const stamp = now();
    const next: Proposal = { ...proposal, status: "DRAFT", approved_hash: "", approved_by: "", approved_at: "" };
    writeProposal(db, next);
    addApprovalEvent(db, {
      lead_number: leadNumber, action: "REVOKED", actor, reason, content_hash: contentHash(proposal), created_at: stamp,
    });
    return { code: 200, proposal: next };
  });
}

/** Moving a prospect off the shortlist withdraws any outreach approval it had. */
export function revokeIfRejected(leadNumber: string, decision: string, actor: string): void {
  if (decision === "SHORTLIST") return;
  const proposal = readDraft(leadNumber);
  if (proposal?.status === "APPROVED") revokeApproval(leadNumber, actor, `Review decision changed to ${decision}`);
}
