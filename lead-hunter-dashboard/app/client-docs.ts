// Websites service, Phase 4: proposals, invoices and monthly care plans for website clients.
//
// Every document starts as a DRAFT that a person edits. Approving pins its content (a hash),
// and only then does its public link (/p/<workspace>/<token>) work or can it be emailed.
// Any edit after approval takes it back to DRAFT. An owner accepting a proposal moves the
// deal to Won, starts the care plan they chose and drafts the first invoice. Nothing is
// ever emailed without a person pressing Send.
//
// Invoice numbers are given at approval, one after the other per year (RE-2026-0001), and an
// invoice with a number is never deleted, only voided, so there are no gaps.
import { createHash, randomBytes } from "node:crypto";
import { database, getProspect, now, reviewerName } from "./lib/db";
import { setting } from "./lib/settings";
import { setDeal } from "./deal-store";
import { isEmail, normalEmail as lower } from "./lib/do-not-contact";
import { sendMode, testRecipient } from "./send-store";
import { sendMail } from "./lib/outlook";
import { alertAddress } from "./website-outreach";
import { readStored, removeStored, writeStored } from "./lib/files";
import { imageKind } from "./lib/ads-ai";
import { INTRIGUE_LOGO } from "./lib/brand-logo";

export type DocKind = "proposal" | "invoice";
export type DocStatus = "DRAFT" | "APPROVED" | "SENT" | "ACCEPTED" | "PAID" | "VOID";
export type Language = "de" | "en";
export type Item = { title: string; detail: string; qty: number; price: number };
export type Customer = { name: string; company: string; email: string; address: string };
export type Issuer = { lines: string[]; tax_id: string; bank: string[] };
export type DocData = {
  customer: Customer;
  items: Item[];
  care: { label: string; monthly: number } | null;   // proposals: the monthly plan offered
  intro: string;
  notes: string;
  currency: "EUR";
  vat_rate: number;
  small_business: boolean;                            // §19 UStG: no VAT shown
  valid_days: number;                                 // proposals
  due_days: number;                                   // invoices
  service_period: string;                             // invoices: Leistungszeitraum, e.g. "Januar 2027"
  issue_date: string;                                 // invoices: set at approval (YYYY-MM-DD)
  issuer: Issuer | null;                              // invoices: frozen at approval
};
export type ClientDoc = {
  id: number; lead_number: string; kind: DocKind; number: string; status: DocStatus; language: Language; data: DocData;
  token: string; source: string; approved_hash: string; approved_by: string; approved_at: string; sent_to: string; sent_at: string;
  accepted_at: string; accepted_by: string; paid_at: string; created_at: string; updated_at: string;
};
export type CarePlan = { lead_number: string; label: string; monthly: number; currency: string; active: boolean; started_at: string; last_invoiced: string; updated_at: string };
export type Totals = { net: number; vat: number; gross: number; monthly: number };

const PUBLIC: DocStatus[] = ["APPROVED", "SENT", "ACCEPTED", "PAID"];
const MONTHS = {
  de: ["Januar", "Februar", "März", "April", "Mai", "Juni", "Juli", "August", "September", "Oktober", "November", "Dezember"],
  en: ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"],
};

// ------------------------------------------------------------------ small helpers

const text = (value: unknown, max: number) => String(value ?? "").replace(/\r/g, "").trim().slice(0, max);
const money = (value: unknown) => {
  const n = Math.round(Number(String(value ?? "").replace(",", ".")) * 100) / 100;
  return Number.isFinite(n) && n >= 0 && n <= 1_000_000 ? n : 0;
};
const lines = (raw: string) => raw.split(/\\n|\n/).map(line => line.trim()).filter(Boolean);
export const round2 = (n: number) => Math.round(n * 100) / 100;
const month = (date = new Date()) => date.toISOString().slice(0, 7);
const normalEmail = (value: string) => isEmail(value || "") ? lower(value) : "";

/** The three website prices (simple, few pages, bookings/shop) from Settings, or the defaults. */
export function websitePrices(): { small: number; medium: number; large: number } {
  const [small, medium, large] = (setting("WEBSITE_PRICES") || "").split(/[,;\s]+/).map(money);
  return { small: small || 490, medium: medium || 990, large: large || 1990 };
}
export const carePrice = () => money(setting("CARE_PLAN_PRICE")) || 49;
export function vatRate(): number {
  const n = Number(setting("INVOICE_VAT_RATE") || 19);
  return Number.isFinite(n) && n >= 0 && n <= 30 ? n : 19;
}
export const smallBusiness = () => setting("INVOICE_SMALL_BUSINESS") === "1";
export function paymentDays(): number {
  const n = Math.round(Number(setting("INVOICE_PAYMENT_DAYS") || 14));
  return n >= 0 && n <= 120 ? n : 14;
}
export function issuerNow(): Issuer {
  return { lines: lines(setting("INVOICE_ISSUER") || ""), tax_id: text(setting("INVOICE_TAX_ID"), 60), bank: lines(setting("INVOICE_BANK") || "") };
}
/** What is missing before an invoice may be approved (German invoices need these), or "". */
export function invoiceSetupMissing(issuer = issuerNow()): string {
  const missing = [issuer.lines.length < 2 && "your business name and address", !issuer.tax_id && "your Steuernummer or USt-IdNr.", !issuer.bank.length && "your bank details"].filter(Boolean);
  return missing.length ? `Add ${missing.join(", ")} in Settings > Website clients first.` : "";
}

export function totals(data: DocData): Totals {
  const net = round2(data.items.reduce((sum, item) => sum + item.qty * item.price, 0));
  const vat = data.small_business ? 0 : round2(net * data.vat_rate / 100);
  return { net, vat, gross: round2(net + vat), monthly: data.care?.monthly || 0 };
}

/** The pinned fingerprint of what the customer sees. */
export function docHash(doc: Pick<ClientDoc, "kind" | "language" | "data">): string {
  return createHash("sha256").update(JSON.stringify([doc.kind, doc.language, doc.data])).digest("hex").slice(0, 16);
}

/** Clean whatever the editor sent into a safe DocData. */
export function cleanData(raw: Record<string, unknown>, base: DocData): DocData {
  const customer = (raw.customer && typeof raw.customer === "object" ? raw.customer : {}) as Record<string, unknown>;
  const items = (Array.isArray(raw.items) ? raw.items : []).slice(0, 30).map(entry => {
    const item = (entry && typeof entry === "object" ? entry : {}) as Record<string, unknown>;
    const qty = Math.round(Number(item.qty) * 100) / 100;
    return { title: text(item.title, 160), detail: text(item.detail, 600), qty: Number.isFinite(qty) && qty > 0 && qty <= 1000 ? qty : 1, price: money(item.price) };
  }).filter(item => item.title);
  const care = raw.care && typeof raw.care === "object" ? raw.care as Record<string, unknown> : null;
  const monthly = care ? money(care.monthly) : 0;
  const email = normalEmail(text(customer.email, 254));
  return {
    ...base,
    customer: { name: text(customer.name, 120), company: text(customer.company, 160), email, address: text(customer.address, 400) },
    items,
    care: monthly > 0 ? { label: text(care?.label, 160) || base.care?.label || "Care plan", monthly } : null,
    intro: text(raw.intro, 2000), notes: text(raw.notes, 2000),
    vat_rate: (() => { const n = Number(raw.vat_rate); return Number.isFinite(n) && n >= 0 && n <= 30 ? n : base.vat_rate; })(),
    small_business: raw.small_business === undefined ? base.small_business : raw.small_business === true,
    valid_days: Math.min(Math.max(Math.round(Number(raw.valid_days) || base.valid_days), 1), 180),
    due_days: Math.min(Math.max(Math.round(Number(raw.due_days ?? base.due_days)), 0), 120),
    service_period: text(raw.service_period, 120),
  };
}

function rowToDoc(row: Record<string, unknown>): ClientDoc {
  let data = {} as DocData;
  try { data = JSON.parse(String(row.data || "{}")); } catch { /* empty */ }
  return { ...(row as object), id: Number(row.id), data } as ClientDoc;
}

// ------------------------------------------------------------------ reading

export async function listDocs(): Promise<ClientDoc[]> {
  return (await database().all("SELECT * FROM client_docs ORDER BY created_at DESC, id DESC LIMIT 500")).map(rowToDoc);
}
export async function readDoc(id: number): Promise<ClientDoc | null> {
  const row = await database().get("SELECT * FROM client_docs WHERE id = ?", [id]);
  return row ? rowToDoc(row) : null;
}
/** An approved document by its public token, only while what was approved is unchanged. */
export async function publicDoc(token: string): Promise<ClientDoc | null> {
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return null;
  const row = await database().get("SELECT * FROM client_docs WHERE token = ?", [token]);
  const doc = row ? rowToDoc(row) : null;
  if (!doc || !PUBLIC.includes(doc.status) || doc.approved_hash !== docHash(doc)) return null;
  return doc;
}
export async function carePlans(): Promise<CarePlan[]> {
  const rows = await database().all("SELECT * FROM care_plans ORDER BY started_at DESC");
  return rows.map(row => ({ ...(row as object), monthly: Number(row.monthly), active: Number(row.active) === 1 }) as CarePlan);
}

// ------------------------------------------------------------------ creating

async function insertDoc(leadNumber: string, kind: DocKind, language: Language, data: DocData, source = "", number = ""): Promise<ClientDoc> {
  const stamp = now();
  const token = randomBytes(18).toString("base64url");
  await database().run(`INSERT INTO client_docs (lead_number, kind, number, status, language, data, token, source, created_at, updated_at)
    VALUES (?, ?, ?, 'DRAFT', ?, ?, ?, ?, ?, ?)`, [leadNumber, kind, number, language, JSON.stringify(data), token, source, stamp, stamp]);
  const row = await database().get("SELECT * FROM client_docs WHERE token = ?", [token]);
  return rowToDoc(row!);
}

function baseData(customer: Customer): DocData {
  return {
    customer, items: [], care: null, intro: "", notes: "", currency: "EUR", vat_rate: vatRate(), small_business: smallBusiness(),
    valid_days: 30, due_days: paymentDays(), service_period: "", issue_date: "", issuer: null,
  };
}

const PACKAGE_ITEMS: Record<Language, Record<"small" | "medium" | "large", [string, string]>> = {
  de: {
    small: ["Website, eine Seite", "Design nach Ihrer Demo, Texte und Bilder, für Handy und Computer, Kontakt und Anfahrt, Einrichtung auf Ihrer Domain"],
    medium: ["Website mit mehreren Seiten", "Bis zu 5 Seiten, Kontaktformular, für Handy und Computer, Google-Grundeinstellungen, Einrichtung auf Ihrer Domain"],
    large: ["Website mit Buchung oder Shop", "Mehrere Seiten, Online-Buchung oder kleiner Shop, für Handy und Computer, Einrichtung auf Ihrer Domain"],
  },
  en: {
    small: ["Website, one page", "Design from your demo, words and photos, works on phones and computers, contact and directions, set up on your domain"],
    medium: ["Website with a few pages", "Up to 5 pages, contact form, works on phones and computers, basic Google setup, set up on your domain"],
    large: ["Website with bookings or a shop", "Several pages, online booking or a small shop, works on phones and computers, set up on your domain"],
  },
};
const CARE_LABEL: Record<Language, string> = { de: "Website-Pflege: Hosting, Updates, kleine Änderungen", en: "Website care: hosting, updates, small changes" };
const INTRO: Record<Language, (company: string) => string> = {
  de: company => `Vielen Dank für Ihr Interesse. Hier ist unser Angebot für die neue Website von ${company}, aufbauend auf der Demo, die Sie gesehen haben.`,
  en: company => `Thank you for your interest. Here is our offer for the new website of ${company}, built on the demo you saw.`,
};

/**
 * A proposal for one business, filled in from the owner's "Make this website mine" answer
 * when there is one (package, care plan, wished changes), else from the business itself.
 */
export async function createProposal(leadNumber: string): Promise<ClientDoc> {
  const lead = await getProspect(leadNumber);
  if (!lead) throw new Error("That business is not in your leads any more.");
  const request = await database().get<{ name: string; email: string; package: string; care: string; changes: string }>(
    "SELECT name, email, package, care, changes FROM demo_requests WHERE lead_number = ? ORDER BY created_at DESC LIMIT 1", [leadNumber]);
  const demo = await database().get<{ language: string }>("SELECT language FROM demo_sites WHERE lead_number = ?", [leadNumber]);
  const language: Language = demo?.language === "en" ? "en" : "de";
  const company = (lead.company || "").trim();
  const data = baseData({ name: request?.name || "", company, email: normalEmail(request?.email || lead.email || ""), address: (lead.address || "").trim() });
  const pkg = request && ["small", "medium", "large"].includes(request.package) ? request.package as "small" | "medium" | "large" : "medium";
  const [title, detail] = PACKAGE_ITEMS[language][pkg];
  data.items = [{ title, detail, qty: 1, price: websitePrices()[pkg] }];
  if (!request || request.care !== "no") data.care = { label: CARE_LABEL[language], monthly: carePrice() };
  data.intro = INTRO[language](company || (language === "de" ? "Ihr Unternehmen" : "your business"));
  if (request?.changes) data.notes = (language === "de" ? "Ihre Wünsche: " : "What you asked for: ") + request.changes.slice(0, 1500);
  return insertDoc(leadNumber, "proposal", language, data, "", await nextNumber("proposal"));
}

/** The invoice for an accepted proposal (one-off items; the care plan is billed monthly). Made once. */
export async function invoiceFromProposal(proposalId: number): Promise<ClientDoc> {
  const proposal = await readDoc(proposalId);
  if (!proposal || proposal.kind !== "proposal") throw new Error("That proposal no longer exists.");
  const source = `proposal:${proposal.id}`;
  const existing = await database().get("SELECT * FROM client_docs WHERE source = ? AND status != 'VOID'", [source]);
  if (existing) return rowToDoc(existing);
  const data: DocData = { ...proposal.data, care: null, intro: "", notes: "", vat_rate: vatRate(), small_business: smallBusiness(), due_days: paymentDays(),
    service_period: "", issue_date: "", issuer: null };
  return insertDoc(proposal.lead_number, "invoice", proposal.language, data, source);
}

/** A blank invoice for a business (anything you want to bill by hand). */
export async function createInvoice(leadNumber: string): Promise<ClientDoc> {
  const lead = await getProspect(leadNumber);
  if (!lead) throw new Error("That business is not in your leads any more.");
  const last = (await listDocs()).find(doc => doc.lead_number === leadNumber);
  const customer = last?.data.customer || { name: "", company: (lead.company || "").trim(), email: normalEmail(lead.email || ""), address: (lead.address || "").trim() };
  return insertDoc(leadNumber, "invoice", last?.language || "de", baseData(customer));
}

/** The next number: AN-2026-0001 for proposals at creation, RE-2026-0001 for invoices at approval. */
async function nextNumber(kind: DocKind, year = new Date().getUTCFullYear()): Promise<string> {
  const prefix = `${kind === "invoice" ? "RE" : "AN"}-${year}-`;
  const rows = await database().all<{ number: string }>("SELECT number FROM client_docs WHERE kind = ? AND number LIKE ?", [kind, `${prefix}%`]);
  const highest = rows.reduce((max, row) => Math.max(max, Number(String(row.number).slice(prefix.length)) || 0), 0);
  return `${prefix}${String(highest + 1).padStart(4, "0")}`;
}

// ------------------------------------------------------------------ editing and approving

/** Save the editor's changes. A sent, accepted, paid or void document can't change. */
export async function saveDoc(id: number, raw: Record<string, unknown>): Promise<ClientDoc> {
  const doc = await readDoc(id);
  if (!doc) throw new Error("That document no longer exists.");
  if (!["DRAFT", "APPROVED"].includes(doc.status)) throw new Error(doc.kind === "invoice"
    ? "A sent invoice can't be changed. Void it and make a new one." : "A sent proposal can't be changed. Make a new one.");
  const language: Language = raw.language === "en" ? "en" : raw.language === "de" ? "de" : doc.language;
  const data = cleanData(raw, doc.data);
  const changed = docHash({ kind: doc.kind, language, data }) !== docHash(doc);
  if (!changed) return doc;
  // Editing an approved document takes it back to a draft: the old link stops working until approved again.
  await database().run("UPDATE client_docs SET language = ?, data = ?, status = 'DRAFT', approved_hash = '', updated_at = ? WHERE id = ?",
    [language, JSON.stringify(data), now(), id]);
  return (await readDoc(id))!;
}

export function approvalBlocker(doc: ClientDoc): string {
  if (doc.status !== "DRAFT") return "Only a draft can be approved.";
  if (!doc.data.items.length) return "Add at least one line with a price.";
  if (!doc.data.customer.company && !doc.data.customer.name) return "Add the customer's name or business.";
  if (doc.kind === "invoice") {
    if (!doc.data.customer.address) return "An invoice needs the customer's address.";
    if (!doc.data.service_period) return "Add when the work was done (service period), e.g. \"Januar 2027\".";
    return invoiceSetupMissing();
  }
  return "";
}

/** Approve what the person looked at. Invoices get their number, date and your details now. */
export async function approveDoc(id: number, expectedHash: string): Promise<ClientDoc> {
  const doc = await readDoc(id);
  if (!doc) throw new Error("That document no longer exists.");
  if (expectedHash && expectedHash !== docHash(doc)) throw new Error("It changed since you looked at it. Open it again, then approve.");
  const blocker = approvalBlocker(doc);
  if (blocker) throw new Error(blocker);
  const data = { ...doc.data };
  let number = doc.number;
  if (doc.kind === "invoice") {
    data.issue_date = new Date().toISOString().slice(0, 10);
    data.issuer = issuerNow();
    if (!number) number = await nextNumber("invoice");
  }
  const hash = docHash({ kind: doc.kind, language: doc.language, data });
  await database().run("UPDATE client_docs SET status = 'APPROVED', number = ?, data = ?, approved_hash = ?, approved_by = ?, approved_at = ?, updated_at = ? WHERE id = ?",
    [number, JSON.stringify(data), hash, reviewerName(), now(), now(), id]);
  return (await readDoc(id))!;
}

export async function markPaid(id: number): Promise<ClientDoc> {
  const doc = await readDoc(id);
  if (!doc || doc.kind !== "invoice") throw new Error("That invoice no longer exists.");
  if (!["APPROVED", "SENT"].includes(doc.status)) throw new Error("Approve the invoice first.");
  await database().run("UPDATE client_docs SET status = 'PAID', paid_at = ?, updated_at = ? WHERE id = ?", [now(), now(), id]);
  return (await readDoc(id))!;
}

export async function voidDoc(id: number): Promise<ClientDoc> {
  const doc = await readDoc(id);
  if (!doc) throw new Error("That document no longer exists.");
  if (doc.status === "PAID") throw new Error("A paid invoice can't be voided. Write a credit note with your accountant instead.");
  await database().run("UPDATE client_docs SET status = 'VOID', updated_at = ? WHERE id = ?", [now(), id]);
  return (await readDoc(id))!;
}

/** Only drafts that never had an invoice number can be deleted; the rest are voided. */
export async function deleteDoc(id: number): Promise<void> {
  const doc = await readDoc(id);
  if (!doc) return;
  if (doc.status !== "DRAFT" || (doc.kind === "invoice" && doc.number)) throw new Error("This one can't be deleted any more. Void it instead.");
  await database().run("DELETE FROM client_docs WHERE id = ?", [id]);
}

// ------------------------------------------------------------------ the owner accepts

/** The owner accepted the proposal on its public page: deal to Won, care plan on, invoice drafted. */
export async function acceptProposal(doc: ClientDoc, name: string, alert: { origin: string; send?: typeof sendMail } = { origin: "" }): Promise<"accepted" | "already"> {
  if (doc.kind !== "proposal" || !["APPROVED", "SENT", "ACCEPTED"].includes(doc.status)) throw new Error("not open");
  if (doc.status === "ACCEPTED") return "already";
  const who = text(name, 120);
  const stamp = now();
  const changed = await database().run("UPDATE client_docs SET status = 'ACCEPTED', accepted_at = ?, accepted_by = ?, updated_at = ? WHERE id = ? AND status IN ('APPROVED', 'SENT')",
    [stamp, who, stamp, doc.id]);
  if (changed.changes === 0) return "already";
  await setDeal(doc.lead_number, "won", `Accepted proposal ${doc.number} online${who ? ` (${who})` : ""}`);
  if (doc.data.care) await startCarePlan(doc.lead_number, doc.data.care.label, doc.data.care.monthly);
  await invoiceFromProposal(doc.id);
  const to = alertAddress();
  if (to) {
    const t = totals(doc.data);
    const body = [`${doc.data.customer.company || doc.data.customer.name} accepted proposal ${doc.number}${who ? `, signed by ${who}` : ""}.`, "",
      `One-off: ${t.gross.toFixed(2)} EUR${doc.data.small_business ? "" : " incl. VAT"}`,
      ...(doc.data.care ? [`Care plan: ${doc.data.care.monthly.toFixed(2)} EUR a month, net`] : []), "",
      "The deal is now Won and the invoice is drafted for you to check, approve and send.",
      ...(alert.origin ? [`${alert.origin.replace(/\/$/, "")}/websites/clients`] : [])].join("\n");
    try { await (alert.send || sendMail)(to, `Proposal accepted: ${doc.data.customer.company || doc.number}`, body); }
    catch (error) { console.warn("Accept alert not sent:", error instanceof Error ? error.message : error); }
  }
  return "accepted";
}

// ------------------------------------------------------------------ care plans

export async function startCarePlan(leadNumber: string, label: string, monthly: number): Promise<void> {
  const stamp = now();
  // Billing starts next month: the first month is part of setting the site up.
  await database().run(`INSERT INTO care_plans (lead_number, label, monthly, currency, active, started_at, last_invoiced, updated_at)
    VALUES (?, ?, ?, 'EUR', 1, ?, ?, ?)
    ON CONFLICT(lead_number) DO UPDATE SET label = excluded.label, monthly = excluded.monthly, active = 1, updated_at = excluded.updated_at`,
  [leadNumber, text(label, 160), money(monthly), stamp, month(), stamp]);
}

export async function updateCarePlan(leadNumber: string, raw: { monthly?: unknown; active?: unknown; label?: unknown }): Promise<void> {
  const plan = (await carePlans()).find(p => p.lead_number === leadNumber);
  if (!plan) throw new Error("No care plan for this business.");
  const monthly = raw.monthly === undefined ? plan.monthly : money(raw.monthly);
  const active = raw.active === undefined ? plan.active : raw.active === true;
  const label = raw.label === undefined ? plan.label : text(raw.label, 160) || plan.label;
  await database().run("UPDATE care_plans SET monthly = ?, active = ?, label = ?, updated_at = ? WHERE lead_number = ?",
    [monthly, active ? 1 : 0, label, now(), leadNumber]);
}

/**
 * This month's care invoice for every active plan that has not had one yet, as drafts for a
 * person to approve and send. Safe to call any number of times.
 */
export async function draftCareInvoices(today = new Date()): Promise<number> {
  const current = month(today);
  let made = 0;
  for (const plan of await carePlans()) {
    if (!plan.active || plan.monthly <= 0 || plan.last_invoiced >= current) continue;
    const source = `care:${current}`;
    const exists = await database().get("SELECT id FROM client_docs WHERE lead_number = ? AND source = ?", [plan.lead_number, source]);
    if (!exists) {
      const last = (await listDocs()).find(doc => doc.lead_number === plan.lead_number);
      const lead = await getProspect(plan.lead_number);
      if (!lead) continue;
      const language = last?.language || "de";
      const customer = last?.data.customer || { name: "", company: (lead.company || "").trim(), email: normalEmail(lead.email || ""), address: (lead.address || "").trim() };
      const data = baseData(customer);
      const period = `${MONTHS[language][today.getUTCMonth()]} ${today.getUTCFullYear()}`;
      data.items = [{ title: plan.label || CARE_LABEL[language], detail: period, qty: 1, price: plan.monthly }];
      data.service_period = period;
      await insertDoc(plan.lead_number, "invoice", language, data, source);
      made++;
    }
    await database().run("UPDATE care_plans SET last_invoiced = ?, updated_at = ? WHERE lead_number = ?", [current, now(), plan.lead_number]);
  }
  return made;
}

// ------------------------------------------------------------------ sending

const MAIL: Record<Language, Record<DocKind, (doc: ClientDoc, link: string, sender: string) => [string, string]>> = {
  de: {
    proposal: (doc, link, sender) => [`Ihr Angebot ${doc.number} für die neue Website`, [
      `${doc.data.customer.name ? `Hallo ${doc.data.customer.name}` : "Guten Tag"},`, "",
      "wie besprochen finden Sie hier unser Angebot für Ihre neue Website:", link, "",
      "Auf der Seite können Sie das Angebot mit einem Klick annehmen. Bei Fragen antworten Sie einfach auf diese E-Mail.", "",
      "Viele Grüße", sender].join("\n")],
    invoice: (doc, link, sender) => [`Rechnung ${doc.number}`, [
      `${doc.data.customer.name ? `Hallo ${doc.data.customer.name}` : "Guten Tag"},`, "",
      `anbei der Link zu unserer Rechnung ${doc.number}. Dort können Sie sie auch als PDF speichern:`, link, "",
      "Vielen Dank für Ihren Auftrag.", "", "Viele Grüße", sender].join("\n")],
  },
  en: {
    proposal: (doc, link, sender) => [`Your proposal ${doc.number} for the new website`, [
      `Hi ${doc.data.customer.name || doc.data.customer.company || "there"},`, "",
      "As we discussed, here is our proposal for your new website:", link, "",
      "You can accept it with one click on that page. If you have questions, just reply to this email.", "",
      "Best regards", sender].join("\n")],
    invoice: (doc, link, sender) => [`Invoice ${doc.number}`, [
      `Hi ${doc.data.customer.name || doc.data.customer.company || "there"},`, "",
      `Here is the link to invoice ${doc.number}. You can save it as a PDF there too:`, link, "",
      "Thank you for your business.", "", "Best regards", sender].join("\n")],
  },
};

export const docUrl = (origin: string, workspace: string, token: string) => `${origin.replace(/\/$/, "")}/p/${workspace}/${token}`;

/**
 * Email an approved document's link to the customer from your Outlook. In test mode it goes
 * only to the test address. Not logged as outreach, so no follow-ups are ever drafted for it.
 */
export async function sendDoc(id: number, link: string, sender: string, send: typeof sendMail = sendMail): Promise<ClientDoc> {
  const doc = await readDoc(id);
  if (!doc) throw new Error("That document no longer exists.");
  if (!PUBLIC.includes(doc.status) || doc.approved_hash !== docHash(doc)) throw new Error("Approve it first.");
  const customer = normalEmail(doc.data.customer.email);
  if (!customer) throw new Error("Add the customer's email address first.");
  const to = sendMode() === "live" ? customer : testRecipient();
  if (!to) throw new Error("Send mode is test and there is no test address. Set \"Test emails go to\" in Settings, or switch to live.");
  const [subject, body] = MAIL[doc.language][doc.kind](doc, link, sender || "INTRIGUE Studios");
  await send(to, sendMode() === "live" ? subject : `[TEST for ${customer}] ${subject}`, body);
  if (sendMode() === "live") {
    const status = doc.status === "APPROVED" ? "SENT" : doc.status;
    await database().run("UPDATE client_docs SET status = ?, sent_to = ?, sent_at = ?, updated_at = ? WHERE id = ?", [status, to, now(), now(), id]);
  }
  return (await readDoc(id))!;
}

// ------------------------------------------------------------------ your logo on the documents

const LOGO_FILE = "brand/logo.txt";
const LOGO_TYPES = ["image/png", "image/jpeg", "image/webp"];

/** Your uploaded logo, else the INTRIGUE Studios logo for INTRIGUE's own workspace, else "" (name in letters). */
export async function brandLogo(agency: string): Promise<string> {
  const stored = await readStored(LOGO_FILE).catch(() => null);
  if (stored && stored.startsWith("data:image/")) return stored;
  return /intrigue/i.test(agency) ? INTRIGUE_LOGO : "";
}

export const hasUploadedLogo = async () => Boolean((await readStored(LOGO_FILE).catch(() => null))?.startsWith("data:image/"));

/** Save an uploaded logo (PNG, JPEG or WebP, at most 400 KB), or remove it with null. */
export async function saveLogo(file: { type: string; bytes: Buffer } | null): Promise<void> {
  if (!file) { await removeStored(LOGO_FILE); return; }
  if (!LOGO_TYPES.includes(file.type)) throw new Error("Use a PNG, JPEG or WebP picture.");
  if (file.bytes.length > 400_000) throw new Error("The logo is too big. Use one under 400 KB.");
  const kind = imageKind(file.bytes);
  if (!kind || `image/${kind === "jpg" ? "jpeg" : kind}` !== file.type) throw new Error("That file is not a picture.");
  await writeStored(LOGO_FILE, `data:${file.type};base64,${file.bytes.toString("base64")}`);
}
