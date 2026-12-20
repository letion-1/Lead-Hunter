// Websites service, Phase 4: proposals from the owner's answer, approval pins the content,
// accepting makes the deal Won with a care plan and a drafted invoice, invoice numbers run
// without gaps, care invoices are drafted once a month, and nothing goes out unapproved.
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-clients-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");
process.env.LEAD_HUNTER_DATA_DIR = folder;
for (const key of ["OPENROUTER_API_KEY", "PEXELS_API_KEY", "UNSPLASH_ACCESS_KEY", "INVOICE_ISSUER", "INVOICE_TAX_ID", "INVOICE_BANK", "INVOICE_SMALL_BUSINESS",
  "WEBSITE_PRICES", "CARE_PLAN_PRICE", "OUTREACH_SEND_MODE", "OUTREACH_TEST_RECIPIENT"]) delete process.env[key];

const db = await import("../app/lib/db.ts");
const demo = await import("../app/lib/demo-site.ts");
const store = await import("../app/website-outreach.ts");
const docs = await import("../app/client-docs.ts");
const { readDeal } = await import("../app/deal-store.ts");
const { renderClientDoc } = await import("../app/lib/client-doc-render.ts");
const { INTRIGUE_LOGO } = await import("../app/lib/brand-logo.ts");

after(async () => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

const LEAD = "imp-" + "c".repeat(24);
const lead = { lead_number: LEAD, company: "Salon Anna GmbH", category: "Friseur", address: "Kölner Str. 12, 40211 Düsseldorf, Deutschland",
  phone: "0211 555 1234", email: "info@salon-anna.de", review_rating: "4.8", review_count: "142", google_maps: "https://maps.google.com/?cid=1", website: "" };
const render = (doc: Parameters<typeof renderClientDoc>[0]) => renderClientDoc(doc, { logo: INTRIGUE_LOGO, agency: "INTRIGUE Studios", issuer: docs.issuerNow(),
  accept: { action: `/p/default/${doc.token}` } });

describe("proposals and invoices", () => {
  test("a proposal is filled in from the owner's answer, with the prices from Settings", async () => {
    await db.insertImportedProspects([lead]);
    await demo.buildDemo(LEAD, "", (async () => new Response("", { status: 500 })) as unknown as typeof fetch);
    const row = (await demo.demoFor(LEAD))!;
    await demo.approveDemo(LEAD, "");
    process.env.WEBSITE_PRICES = "500, 1000, 2000";
    process.env.CARE_PLAN_PRICE = "59";
    await store.saveDemoRequest((await demo.demoFor(LEAD)) || row, { name: "Anna Weber", email: "anna@salon-anna.de", package: "large", care: "yes", changes: "Preisliste bitte" }, "1.1.1.1");

    const proposal = await docs.createProposal(LEAD);
    assert.equal(proposal.kind, "proposal");
    assert.equal(proposal.status, "DRAFT");
    assert.match(proposal.number, /^AN-\d{4}-0001$/);
    assert.equal(proposal.language, "de");
    assert.equal(proposal.data.customer.name, "Anna Weber");
    assert.equal(proposal.data.customer.email, "anna@salon-anna.de");
    assert.equal(proposal.data.items[0].price, 2000);
    assert.match(proposal.data.items[0].title, /Buchung oder Shop/);
    assert.deepEqual(proposal.data.care?.monthly, 59);
    assert.match(proposal.data.notes, /Preisliste bitte/);
    assert.equal(docs.totals(proposal.data).gross, 2380, "19 % VAT on 2000");
    assert.equal(await docs.publicDoc(proposal.token), null, "a draft has no public page");
  });

  test("approval pins the content: an edit makes it a draft again and the link stops working", async () => {
    let [proposal] = (await docs.listDocs()).filter(d => d.kind === "proposal");
    proposal = await docs.approveDoc(proposal.id, docs.docHash(proposal));
    assert.equal(proposal.status, "APPROVED");
    assert.ok(await docs.publicDoc(proposal.token));
    await assert.rejects(docs.approveDoc(proposal.id, "stale"), /changed/);

    const edited = await docs.saveDoc(proposal.id, { ...proposal.data, items: [{ title: "Website", detail: "", qty: 1, price: 1800 }] });
    assert.equal(edited.status, "DRAFT");
    assert.equal(await docs.publicDoc(proposal.token), null);
    const again = await docs.approveDoc(edited.id, docs.docHash(edited));
    assert.equal(again.data.items[0].price, 1800);
    assert.ok(await docs.publicDoc(again.token));
  });

  test("the page shows the logo, the totals, the care plan and an Accept form; nothing unsafe gets through", async () => {
    const proposal = (await docs.listDocs()).find(d => d.kind === "proposal")!;
    const page = render(proposal);
    assert.match(page, /<img class="logo" src="data:image\/png;base64,/);
    assert.match(page, /Angebot AN-\d{4}-0001/);
    assert.match(page, /2\.142,00\s€/, "1800 + 19 %");
    assert.match(page, /Danach monatlich/);
    assert.match(page, /Angebot annehmen/);
    assert.match(page, /@page\{size:A4/);
    const hostile = render({ ...proposal, data: { ...proposal.data, customer: { ...proposal.data.customer, company: "<script>alert(1)</script>" } } });
    assert.doesNotMatch(hostile, /<script>alert/);
    const preview = renderClientDoc({ ...proposal, status: "DRAFT" }, { logo: "", agency: "INTRIGUE Studios", issuer: docs.issuerNow(), preview: true });
    assert.match(preview, /class="stamp draft"/);
    assert.match(preview, /class="wordmark">INTRIGUE Studios/);
    assert.doesNotMatch(preview, /Angebot annehmen/);
  });

  test("accepting: deal Won, care plan started, invoice drafted, you are told; twice does nothing", async () => {
    const proposal = (await docs.listDocs()).find(d => d.kind === "proposal")!;
    const alerts: string[] = [];
    const outcome = await docs.acceptProposal(proposal, "Anna Weber", { origin: "https://lh.example", send: async (to, subject) => { alerts.push(`${to}|${subject}`); } });
    assert.equal(outcome, "accepted");
    const accepted = (await docs.readDoc(proposal.id))!;
    assert.equal(accepted.status, "ACCEPTED");
    assert.equal(accepted.accepted_by, "Anna Weber");
    assert.equal((await readDeal(LEAD))?.stage, "won");
    const [plan] = await docs.carePlans();
    assert.equal(plan.monthly, 59);
    assert.equal(plan.last_invoiced, new Date().toISOString().slice(0, 7), "care billing starts next month");
    const invoices = (await docs.listDocs()).filter(d => d.kind === "invoice");
    assert.equal(invoices.length, 1);
    assert.equal(invoices[0].status, "DRAFT");
    assert.equal(invoices[0].data.items[0].price, 1800);
    assert.equal(invoices[0].data.care, null);
    assert.equal(alerts.length, 0, "no Outlook connected: no alert, and no error");
    assert.equal(await docs.acceptProposal(accepted, "Again"), "already");
    assert.equal((await docs.listDocs()).filter(d => d.kind === "invoice").length, 1);
    assert.match(render(accepted), /Angenommen am .* von Anna Weber/);
  });

  test("an invoice needs your German invoice details; numbers are given at approval and run on", async () => {
    let invoice = (await docs.listDocs()).find(d => d.kind === "invoice")!;
    assert.match(docs.approvalBlocker(invoice), /service period/);
    invoice = await docs.saveDoc(invoice.id, { ...invoice.data, service_period: "Januar 2027" });
    assert.match(docs.approvalBlocker(invoice), /Settings > Website clients/);
    process.env.INVOICE_ISSUER = "INTRIGUE Studios\\nMusterstr. 1\\n40213 Düsseldorf";
    process.env.INVOICE_TAX_ID = "DE123456789";
    process.env.INVOICE_BANK = "INTRIGUE Studios\\nIBAN DE00 1234 5678 9012 3456 78";
    assert.equal(docs.approvalBlocker(invoice), "");
    assert.equal(invoice.number, "", "no number while a draft");
    invoice = await docs.approveDoc(invoice.id, docs.docHash(invoice));
    assert.match(invoice.number, /^RE-\d{4}-0001$/);
    assert.equal(invoice.data.issuer?.tax_id, "DE123456789", "your details are frozen on the invoice");
    const page = render(invoice);
    assert.match(page, /Rechnung RE-\d{4}-0001/);
    assert.match(page, /Leistungszeitraum/);
    assert.match(page, /DE123456789/);
    assert.match(page, /IBAN DE00/);
    assert.match(page, /Umsatzsteuer 19 %/);
    assert.doesNotMatch(page, /Angebot annehmen/);

    process.env.INVOICE_SMALL_BUSINESS = "1";
    const second = await docs.createInvoice(LEAD);
    assert.equal(second.data.small_business, true);
    const ready = await docs.saveDoc(second.id, { ...second.data, items: [{ title: "Extra page", detail: "", qty: 2, price: 100 }], service_period: "Februar 2027" });
    const approved = await docs.approveDoc(ready.id, docs.docHash(ready));
    assert.match(approved.number, /-0002$/);
    assert.match(render(approved), /§ 19 UStG/);
    assert.doesNotMatch(render(approved), /Umsatzsteuer 19 %/);
    delete process.env.INVOICE_SMALL_BUSINESS;

    await assert.rejects(docs.deleteDoc(approved.id), /Void it/);
    await assert.rejects(docs.saveDoc((await docs.markPaid(invoice.id)).id, { ...invoice.data, notes: "x" }), /can't be changed/);
    await assert.rejects(docs.voidDoc(invoice.id), /paid invoice/);
    assert.equal((await docs.voidDoc(approved.id)).status, "VOID");
    assert.equal(await docs.publicDoc(approved.token), null, "a void invoice has no page");
  });

  test("care invoices: one draft per plan per month, never twice; paused plans skip", async () => {
    const next = new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth() + 1, 5));
    assert.equal(await docs.draftCareInvoices(new Date()), 0, "nothing this month: billing starts next month");
    assert.equal(await docs.draftCareInvoices(next), 1);
    assert.equal(await docs.draftCareInvoices(next), 0, "safe to repeat");
    const care = (await docs.listDocs()).find(d => d.source.startsWith("care:"))!;
    assert.equal(care.status, "DRAFT");
    assert.equal(care.data.items[0].price, 59);
    assert.ok(care.data.service_period);
    await docs.updateCarePlan(LEAD, { active: false });
    const later = new Date(Date.UTC(next.getUTCFullYear(), next.getUTCMonth() + 1, 5));
    assert.equal(await docs.draftCareInvoices(later), 0);
  });

  test("sending: only approved documents, only to the test address in test mode", async () => {
    const proposal = (await docs.listDocs()).find(d => d.kind === "proposal")!;
    const draft = await docs.createInvoice(LEAD);
    const sent: string[] = [];
    const fake = async (to: string, subject: string) => { sent.push(`${to}|${subject}`); };
    await assert.rejects(docs.sendDoc(draft.id, "https://lh.example/p/default/x", "Badmuon", fake), /Approve it first/);
    await assert.rejects(docs.sendDoc(proposal.id, "https://lh.example/p/default/x", "Badmuon", fake), /test address/);
    process.env.OUTREACH_TEST_RECIPIENT = "me@agency.example";
    await docs.sendDoc(proposal.id, "https://lh.example/p/default/x", "Badmuon", fake);
    assert.equal(sent.length, 1);
    assert.match(sent[0], /^me@agency\.example\|\[TEST for anna@salon-anna\.de\]/);
    assert.equal((await docs.readDoc(proposal.id))?.sent_at, "", "a test send is not recorded as sent");
    delete process.env.OUTREACH_TEST_RECIPIENT;
  });

  test("your own logo replaces the built-in one; only real pictures are taken", async () => {
    assert.equal(await docs.brandLogo("INTRIGUE Studios"), INTRIGUE_LOGO);
    assert.equal(await docs.brandLogo("Other Agency"), "");
    const png = Buffer.from(INTRIGUE_LOGO.split(",")[1], "base64");
    await assert.rejects(docs.saveLogo({ type: "image/png", bytes: Buffer.from("<svg onload=alert(1)>") }), /not a picture/);
    await assert.rejects(docs.saveLogo({ type: "image/svg+xml", bytes: png }), /PNG, JPEG or WebP/);
    await docs.saveLogo({ type: "image/png", bytes: png });
    assert.match(await docs.brandLogo("Other Agency"), /^data:image\/png;base64,/);
    await docs.saveLogo(null);
    assert.equal(await docs.brandLogo("Other Agency"), "");
  });
});
