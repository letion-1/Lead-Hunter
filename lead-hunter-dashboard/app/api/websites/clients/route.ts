// Websites service, Phase 4: proposals, invoices and care plans of website clients.
// Nothing here emails anyone unless a person presses Send on an approved document.
import { currentTenant } from "../../../lib/tenant";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../../lib/local-request";
import { database, getProspect } from "../../../lib/db";
import { agencyName } from "../../../lib/demo-site";
import { sendMode } from "../../../send-store";
import { senderName } from "../../../proposal-store";
import { allDeals } from "../../../deal-store";
import { publicOrigin } from "../../../website-outreach";
import { renderClientDoc } from "../../../lib/client-doc-render";
import {
  approveDoc, approvalBlocker, hasUploadedLogo, brandLogo, carePlans, carePrice, createInvoice, createProposal, deleteDoc, docHash, docUrl, draftCareInvoices,
  invoiceFromProposal, invoiceSetupMissing, issuerNow, listDocs, markPaid, readDoc, saveDoc, saveLogo, sendDoc, totals, updateCarePlan, voidDoc, websitePrices,
} from "../../../client-docs";

const LEAD = /^[A-Za-z0-9-]{1,40}$/;
const noStore = { "Cache-Control": "no-store" };
const workspace = () => currentTenant()?.slug || "default";

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const preview = Number(new URL(request.url).searchParams.get("preview") || 0);
  const agency = await agencyName();
  if (preview) {
    const doc = await readDoc(preview);
    if (!doc) return new Response("Not found.", { status: 404 });
    return new Response(renderClientDoc(doc, { logo: await brandLogo(agency), agency, issuer: issuerNow(), preview: true }), {
      headers: { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex", ...noStore } });
  }
  const origin = publicOrigin(request);
  const docs = await listDocs();
  const names = new Map<string, string>();
  const nameOf = async (lead: string) => {
    if (!names.has(lead)) names.set(lead, (await getProspect(lead))?.company || lead);
    return names.get(lead)!;
  };
  const deals = await allDeals();
  const asked = await database().all<{ lead_number: string; created_at: string; package: string; care: string }>(
    "SELECT lead_number, MAX(created_at) AS created_at, MAX(package) AS package, MAX(care) AS care FROM demo_requests GROUP BY lead_number");
  const withProposal = new Set(docs.filter(d => d.kind === "proposal" && d.status !== "VOID").map(d => d.lead_number));
  const candidateLeads = new Set([...asked.map(r => r.lead_number),
    ...[...deals.values()].filter(d => ["interested", "call_booked", "won"].includes(d.stage)).map(d => d.lead_number)]);
  const candidates = [];
  for (const lead of candidateLeads) {
    if (withProposal.has(lead) || !(await getProspect(lead))) continue;
    const request = asked.find(r => r.lead_number === lead);
    candidates.push({ lead_number: lead, company: await nameOf(lead), stage: deals.get(lead)?.stage || "", asked_at: request?.created_at || "",
      package: request?.package || "", care: request?.care || "" });
  }
  const plans = [];
  for (const plan of await carePlans()) plans.push({ ...plan, company: await nameOf(plan.lead_number) });
  const list = [];
  for (const doc of docs) list.push({ ...doc, company: await nameOf(doc.lead_number), hash: docHash(doc), totals: totals(doc.data),
    url: docUrl(origin, workspace(), doc.token), live: doc.approved_hash === docHash(doc) && doc.status !== "DRAFT" && doc.status !== "VOID",
    blocker: doc.status === "DRAFT" ? approvalBlocker(doc) : "" });
  return Response.json({
    docs: list, plans, candidates,
    setup: { missing: invoiceSetupMissing(), prices: websitePrices(), care: carePrice(), logo: Boolean(await brandLogo(agency)), uploadedLogo: await hasUploadedLogo(), sendMode: sendMode() },
  }, { headers: noStore });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  try {
    // The logo arrives as a file.
    if ((request.headers.get("content-type") || "").startsWith("multipart/form-data")) {
      if (Number(request.headers.get("content-length") || 0) > 600_000) return Response.json({ error: "The logo is too big. Use one under 400 KB." }, { status: 413 });
      const file = (await request.formData()).get("logo");
      if (!(file instanceof File)) return Response.json({ error: "Choose a picture." }, { status: 400 });
      await saveLogo({ type: file.type, bytes: Buffer.from(await file.arrayBuffer()) });
      return Response.json({ ok: true }, { headers: noStore });
    }
    const body = await readJsonObject(request, 40_000);
    if (!body) return Response.json({ error: "Bad request." }, { status: 400 });
    const id = Number(body.id || 0);
    const lead = String(body.lead ?? "");
    const reply = (value: object) => Response.json(value, { headers: noStore });
    switch (body.action) {
      case "propose": if (!LEAD.test(lead)) break; return reply({ doc: await createProposal(lead) });
      case "invoice": if (!LEAD.test(lead)) break; return reply({ doc: await createInvoice(lead) });
      case "invoice_from": return reply({ doc: await invoiceFromProposal(id) });
      case "save": return reply({ doc: await saveDoc(id, (body.data && typeof body.data === "object" ? body.data : {}) as Record<string, unknown>) });
      case "approve": return reply({ doc: await approveDoc(id, String(body.hash ?? "")) });
      case "send": {
        const doc = await readDoc(id);
        if (!doc) break;
        return reply({ doc: await sendDoc(id, docUrl(publicOrigin(request), workspace(), doc.token), senderName() || await agencyName()), mode: sendMode() });
      }
      case "paid": return reply({ doc: await markPaid(id) });
      case "void": return reply({ doc: await voidDoc(id) });
      case "delete": await deleteDoc(id); return reply({ ok: true });
      case "care": if (!LEAD.test(lead)) break; await updateCarePlan(lead, { monthly: body.monthly, active: body.active, label: body.label }); return reply({ ok: true });
      case "care_month": return reply({ made: await draftCareInvoices() });
      case "remove_logo": await saveLogo(null); return reply({ ok: true });
    }
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return Response.json({ error: (error instanceof Error ? error.message : "Something went wrong.").slice(0, 300) }, { status: 409 });
  }
}
