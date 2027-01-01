// Websites service: who needs a new website most, a search for more such businesses,
// website checks and phone speed checks. Nothing here sends an email or contacts anyone.
import { isActive, readHunt, startHunt } from "../../lib/hunt";
import { lastWorkerSeen, usesWorker } from "../../lib/jobs";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { readResearchJob, startResearch } from "../../lib/research-runner";
import { setting } from "../../lib/settings";
import { currentTenant } from "../../lib/tenant";
import { allProposals, listProspects } from "../../lib/db";
import { known, readOnce } from "../../lib/row-cache";
import { aiPhotoOn, demosBySlug, stockPhotosOn } from "../../lib/demo-site";
import { usableEmails } from "../../lib/email-quality";
import { bookingLink } from "../../lib/website-email";
import { contentHash, demoStillPublished } from "../../proposal-store";
import { contactKitFor, createWebsiteDraft, demoRequests, findLeadEmail, markContacted, markRequestsSeen, publicOrigin, setLeadEmail } from "../../website-outreach";
import { checkSpeed, speedKeySet, SUGGESTED_TRADES, websiteLeads, websitesPlan } from "../../lib/website-need";

export const maxDuration = 60;
const noStore = { "Cache-Control": "no-store" };
const LEAD = /^[A-Za-z0-9-]{1,40}$/;

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  try {
    const [leads, hunt, research, requests] = await readOnce(() => Promise.all([websiteLeads(), readHunt(), readResearchJob(), demoRequests()]));
    return Response.json({
      leads, emails: await readOnce(emailState), requests, booking: bookingLink(setting("BOOKING_URL")), speedKey: speedKeySet(), trades: SUGGESTED_TRADES,
      workspace: currentTenant()?.slug || "default", aiConfigured: Boolean(setting("OPENROUTER_API_KEY")), photosConfigured: stockPhotosOn(), aiPhoto: aiPhotoOn(),
      // The last search started from this page (the Ask box's own searches are shown there).
      hunt: hunt?.plan.purpose === "websites" ? hunt : null, huntActive: isActive(hunt), otherHunt: Boolean(hunt && isActive(hunt) && hunt.plan.purpose !== "websites"),
      research: research ? { status: research.status, total: research.total, done: research.done } : null,
      worker: usesWorker(), workerSeen: usesWorker() ? await lastWorkerSeen() : "",
    }, { headers: noStore });
  } catch (error) {
    console.error("Websites listing failed", error);
    return Response.json({ error: "Could not load the Websites list." }, { status: 500 });
  }
}

/** Per business: a usable address, and the website email draft (if any) with its state. */
async function emailState() {
  const out: Record<string, { address: string; draft: "" | "DRAFT" | "APPROVED"; other: boolean; current: boolean; hash: string }> = {};
  for (const row of await listProspects()) {
    out[row.lead_number] = { address: usableEmails([row.email, row.emails].filter(Boolean).join("; "), row.website)[0] || "", draft: "", other: false, current: false, hash: "" };
  }
  for (const demo of await demosBySlug()) known(`demo:${demo.slug}`, demo);
  for (const p of Object.values(await allProposals())) {
    const entry = out[p.lead_number];
    if (!entry) continue;
    if (!String(p.evidence_hash).startsWith("demo:")) { entry.other = true; continue; }
    entry.draft = p.status as "DRAFT" | "APPROVED";
    entry.current = await demoStillPublished(p.lead_number, p.evidence_hash);
    entry.hash = contentHash(p as never);
  }
  return out;
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 6000);
  if (!body) return Response.json({ error: "Invalid request" }, { status: 400 });
  try {
    if (body.action === "search") {
      const trades = Array.isArray(body.trades) ? body.trades.map(String) : [];
      const city = String(body.city ?? "").trim();
      if (!trades.length) return Response.json({ error: "Pick at least one kind of business." }, { status: 400 });
      const countries = (Array.isArray(body.countries) ? body.countries.map(String) : [String(body.country ?? "Germany")]).map(c => c.trim()).filter(Boolean);
      const plan = websitesPlan({ trades, city, countries, perSearch: Number(body.perSearch) || 20, emailOnly: body.emailOnly === true, ownSiteOnly: body.ownSiteOnly === true });
      return Response.json({ hunt: await startHunt(plan) }, { status: 202, headers: noStore });
    }
    const leads = Array.isArray(body.leads) ? body.leads.map(String).filter(l => LEAD.test(l)) : [];
    if (body.action === "research") {
      if (!leads.length || leads.length > 200) return Response.json({ error: "Choose between 1 and 200 businesses to check." }, { status: 400 });
      const result = await startResearch({ limit: leads.length, ai: false, leads, queue: true });
      if (result === "busy") return Response.json({ error: "Another website check is running. Try again when it has finished." }, { status: 409 });
      if (result === "unavailable") return Response.json({ error: "The website checker is not available on this computer." }, { status: 503 });
      return Response.json({ ok: true, result }, { status: 202, headers: noStore });
    }
    if (body.action === "write_email") {
      // One business per click: the page asks for each one in turn. Nothing is sent: it waits on Outreach for approval.
      if (leads.length !== 1) return Response.json({ error: "Write one email at a time." }, { status: 400 });
      const outcome = await createWebsiteDraft(leads[0], publicOrigin(request), currentTenant()?.slug || "default");
      if ("error" in outcome) return Response.json({ error: outcome.error }, { status: outcome.code });
      return Response.json({ ok: true, title: outcome.proposal.title, body: outcome.proposal.body }, { headers: noStore });
    }
    // Businesses with only a phone number. Nothing here contacts anyone.
    if (["set_email", "find_email", "contact_kit", "contacted"].includes(String(body.action))) {
      if (leads.length !== 1) return Response.json({ error: "Choose one business." }, { status: 400 });
      const lead = leads[0];
      if (body.action === "set_email") return Response.json({ email: await setLeadEmail(lead, String(body.email ?? "")) }, { headers: noStore });
      if (body.action === "find_email") return Response.json(await findLeadEmail(lead), { headers: noStore });
      if (body.action === "contacted") { await markContacted(lead, String(body.how ?? "phone")); return Response.json({ ok: true }, { headers: noStore }); }
      return Response.json(await contactKitFor(lead, publicOrigin(request), currentTenant()?.slug || "default"), { headers: noStore });
    }
    if (body.action === "seen") {
      const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter(id => Number.isInteger(id) && id > 0).slice(0, 200) : [];
      await markRequestsSeen(ids);
      return Response.json({ ok: true }, { headers: noStore });
    }
    if (body.action === "speed") {
      // One at a time: a PageSpeed test takes 10 to 40 seconds, so the page asks for each business in turn.
      if (leads.length !== 1) return Response.json({ error: "Check one business at a time." }, { status: 400 });
      return Response.json({ check: await checkSpeed(leads[0]) }, { headers: noStore });
    }
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Something went wrong.";
    return Response.json({ error: message.slice(0, 300) }, { status: 409 });
  }
}
