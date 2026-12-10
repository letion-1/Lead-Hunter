import { createHash } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";

export type Lead = Record<string, string>;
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
export type Proposal = {
  lead_number: string;
  company: string;
  status: "DRAFT";
  service_id: OfferId;
  language: Language;
  price_eur: string;
  title: string;
  body: string;
  reviewer_notes: string;
  source_url: string;
  source_quote: string;
  evidence_hash: string;
  created_at: string;
  updated_at: string;
  contact_permission: "NOT_ASSESSED_DO_NOT_SEND";
};

const root = path.resolve(process.cwd(), "..");
const data = path.join(root, "lead_data");
const resultDir = path.join(data, "research_results");
const draftDir = path.join(data, "proposal_drafts");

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
export function recordKey(number: string): string {
  return createHash("sha256").update(number).digest("hex").slice(0, 24);
}
function researchFile(number: string): string {
  return path.join(resultDir, `${recordKey(number)}.json`);
}
function draftFile(number: string): string {
  return path.join(draftDir, `${recordKey(number)}.json`);
}
export async function optionalJson<T>(filename: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(filename, "utf8")) as T;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return null;
    throw error;
  }
}
export async function readLeads(): Promise<Lead[]> {
  const leads: Lead[] = [];
  for (const file of ["intrigue_review_queue.csv", "intrigue_imported_leads.csv"]) {
    try {
      const content = await readFile(path.join(data, file), "utf8");
      if (content.trim()) {
        leads.push(...(parse(content, { columns: true, bom: true, skip_empty_lines: true }) as Lead[]));
      }
    } catch (error) {
      if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") continue;
      throw error;
    }
  }
  return leads;
}
export async function readResearch(number: string): Promise<Research | null> {
  return optionalJson<Research>(researchFile(number));
}
export async function readDraft(number: string): Promise<Proposal | null> {
  return optionalJson<Proposal>(draftFile(number));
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
    created_at: stamp, updated_at: stamp, contact_permission: "NOT_ASSESSED_DO_NOT_SEND",
  };
}
export async function saveDraft(proposal: Proposal): Promise<void> {
  await mkdir(draftDir, { recursive: true });
  const destination = draftFile(proposal.lead_number);
  const temporary = `${destination}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`;
  await writeFile(temporary, JSON.stringify(proposal, null, 2), { encoding: "utf8", flag: "wx" });
  await rename(temporary, destination);
}
