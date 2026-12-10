import { createHash } from "node:crypto";
import {
  addApprovalEvent, getProposal, getProspect, getResearchData, getReview, tx, now, writeProposal,
  type Lead, type ProposalRow,
} from "./lib/db";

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
export type OfferId = "receptionist" | "quotation" | "crm" | "platform" | "custom";
export type Proposal = ProposalRow & { service_id: OfferId; language: Language };

export const offers: Record<OfferId, { en: string; de: string; suggested: string }> = {
  receptionist: { en: "AI Receptionist & Appointment Intake", de: "KI-Telefonassistenz und Terminaufnahme", suggested: "1500" },
  quotation: { en: "Enquiry & Quotation Automation", de: "Automatisierte Anfrage- und Angebotserfassung", suggested: "1500" },
  crm: { en: "CRM & Customer Follow-up Workflow", de: "CRM- und Nachfassprozess", suggested: "1500" },
  platform: { en: "Integrated Operations Platform", de: "Integrierte Betriebsplattform", suggested: "4500" },
  custom: { en: "Custom Multi-system Solution", de: "Individuelle Systemintegration", suggested: "9000" },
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
const compact = (value: string) => value.replace(/\s+/g, " ").trim().toLocaleLowerCase();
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
export function priceString(value: string): string {
  if (value === "") return "";
  if (!/^(0|[1-9]\d{0,6})(?:\.\d{1,2})?$/.test(value)) throw new Error("Enter a valid EUR amount (up to 9999999.99), or leave it blank.");
  return value;
}

export function createProposal(lead: Lead, research: Research, offerId: OfferId, language: Language): Proposal {
  if (!verifiedEvidence(research)) throw new Error("A verified research quotation is required before creating a proposal.");
  const company = (lead.company || "Unnamed business").trim();
  const quote = research.source_quote || "";
  const url = research.source_url || "";
  const opportunity = (research.potential_opportunity || "Potential improvements to customer enquiry handling should be explored.").trim();
  const question = (research.discovery_question || "How is this process managed today, and what is the largest bottleneck?").trim();
  const name = offers[offerId][language];
  const price = offers[offerId].suggested;
  const title = language === "de" ? `Unverbindlicher Projektentwurf für ${company}` : `Exploratory proposal for ${company}`;
  const body = language === "de" ? [
    `INTRIGUE STUDIOS | INTERNE ENTWURFSFASSUNG`,
    `Für: ${company}`,
    "",
    "ÖFFENTLICHER QUELLENBELEG (kein Nachweis für einen internen Engpass)",
    `Website: ${url}`,
    `Wörtlicher Auszug: „${quote}“`,
    "",
    "ZU PRÜFENDE HYPOTHESE",
    opportunity,
    "Diese Möglichkeit ist nicht als bestehendes Problem des Unternehmens bestätigt.",
    "",
    "VORGESCHLAGENER LÖSUNGSANSATZ",
    `${name}. Der konkrete Nutzen und die technische Umsetzbarkeit müssen gemeinsam geprüft werden.`,
    "",
    "MÖGLICHER ABLAUF",
    "1. Bestehende Abläufe, Tools und Zuständigkeiten gemeinsam erfassen.",
    "2. Umfang, Datenzugriffe, Datenschutz und Erfolgskriterien abstimmen.",
    "3. Erst nach Freigabe einen begrenzten Prototyp vereinbaren.",
    "",
    "OFFENE FRAGE",
    question,
    "",
    "UNVERBINDLICHE BUDGETORIENTIERUNG: Siehe editierbares EUR-Budgetfeld im Proposal Studio (kein verbindliches Angebot; Steuern, laufende Kosten und Umfang noch zu klären).",
    "Keine Kontaktaufnahme oder Versendung freigegeben.",
  ].join("\n") : [
    "INTRIGUE STUDIOS | INTERNAL DRAFT ONLY",
    `Prepared for: ${company}`,
    "",
    "PUBLIC WEBSITE EVIDENCE (not proof of an internal problem)",
    `Source: ${url}`,
    `Exact excerpt: “${quote}”`,
    "",
    "HYPOTHESIS TO VALIDATE",
    opportunity,
    "We have not confirmed this is an actual operational problem or a purchasing priority.",
    "",
    "POTENTIAL SERVICE TO DISCUSS",
    `${name}. We would first confirm whether it adds value to the existing workflow.`,
    "",
    "DRAFT SCOPE FOR DISCUSSION",
    "1. Map the existing enquiry process, systems, and responsibilities.",
    "2. Agree on scope, data access, privacy and success criteria.",
    "3. Propose a limited prototype only after requirements are validated.",
    "",
    "DISCOVERY QUESTION",
    question,
    "",
    "INDICATIVE BUDGET: See the editable EUR budget field in Proposal Studio (not a binding quote; taxes, ongoing fees and scope to be confirmed).",
    "Not approved for outreach or delivery.",
  ].join("\n");
  const stamp = new Date().toISOString();
  return {
    lead_number: lead.lead_number, company, status: "DRAFT", service_id: offerId, language,
    price_eur: price, title, body, reviewer_notes: "",
    source_url: url, source_quote: quote, evidence_hash: evidenceHash(research),
    approved_hash: "", approved_by: "", approved_at: "",
    created_at: stamp, updated_at: stamp,
  };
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

/** True only when a human approved this exact content and nothing has changed since. */
export function isApprovedForOutreach(proposal: Proposal | null, research: Research | null): boolean {
  return Boolean(proposal && proposal.status === "APPROVED" && proposal.approved_hash &&
    proposal.approved_hash === contentHash(proposal) &&
    verifiedEvidence(research) && research && proposal.evidence_hash === evidenceHash(research));
}

export function createDraft(leadNumber: string, offerId: OfferId, language: Language): Outcome {
  return tx(db => {
    const lead = getProspect(leadNumber);
    if (!lead) return fail(404, "Lead not found");
    const research = readResearch(leadNumber);
    if (!research || !verifiedEvidence(research)) {
      return fail(409, "Research needs a verified source quotation before a proposal can be drafted.");
    }
    if (getProposal(leadNumber)) return fail(409, "A draft already exists for this business. Edit it instead of overwriting it.");
    const proposal = createProposal(lead, research, offerId, language);
    writeProposal(db, proposal);
    return { code: 200, proposal };
  });
}

export type DraftEdits = Pick<Proposal, "title" | "body" | "reviewer_notes" | "price_eur" | "service_id" | "language">;

export function saveDraftEdits(leadNumber: string, edits: DraftEdits, actor: string): Outcome {
  return tx(db => {
    const prior = readDraft(leadNumber);
    if (!prior) return fail(404, "Create a draft before saving edits.");
    const research = readResearch(leadNumber);
    if (!research || !verifiedEvidence(research) || prior.evidence_hash !== evidenceHash(research)) {
      return fail(409, "Research has changed since this draft was created. Preserve the draft and review the new evidence before updating.");
    }
    const stamp = now();
    const next: Proposal = { ...prior, ...edits, updated_at: stamp };
    if (prior.status === "APPROVED" && contentHash(next) !== prior.approved_hash) {
      next.status = "DRAFT";
      next.approved_hash = ""; next.approved_by = ""; next.approved_at = "";
      addApprovalEvent(db, {
        lead_number: leadNumber, action: "INVALIDATED", actor,
        reason: "Proposal edited after approval", content_hash: contentHash(next), created_at: stamp,
      });
    }
    writeProposal(db, next);
    return { code: 200, proposal: next };
  });
}

/** Why a draft cannot be approved yet, or null when it can. */
export function approvalBlocker(leadNumber: string): string | null {
  const proposal = readDraft(leadNumber);
  if (!proposal) return "Create and review a proposal draft first.";
  if (proposal.status === "APPROVED") return "This proposal is already approved.";
  if (getReview(leadNumber)?.decision !== "SHORTLIST") return "Shortlist the prospect in the review queue before approving outreach.";
  const research = readResearch(leadNumber);
  if (!research || !verifiedEvidence(research) || proposal.evidence_hash !== evidenceHash(research)) {
    return "The research evidence changed or is unverified. Reconcile it before approving.";
  }
  return null;
}

export function approveDraft(leadNumber: string, expectedHash: string, actor: string, reason: string): Outcome {
  return tx(db => {
    const blocker = approvalBlocker(leadNumber);
    if (blocker) return fail(409, blocker);
    const proposal = readDraft(leadNumber) as Proposal;
    const hash = contentHash(proposal);
    if (hash !== expectedHash) return fail(409, "The proposal changed since you opened it. Reload and review it again.");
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
    if (!proposal) return fail(404, "No proposal for this prospect.");
    if (proposal.status !== "APPROVED") return fail(409, "This proposal is not approved.");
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
