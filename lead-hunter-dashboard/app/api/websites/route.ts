// Websites service: who needs a new website most, a search for more such businesses,
// website checks and phone speed checks. Nothing here sends an email or contacts anyone.
import { isActive, readHunt, startHunt } from "../../lib/hunt";
import { lastWorkerSeen, usesWorker } from "../../lib/jobs";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { readResearchJob, startResearch } from "../../lib/research-runner";
import { setting } from "../../lib/settings";
import { currentTenant } from "../../lib/tenant";
import { checkSpeed, speedKeySet, SUGGESTED_TRADES, websiteLeads, websitesPlan } from "../../lib/website-need";

export const maxDuration = 60;
const noStore = { "Cache-Control": "no-store" };
const LEAD = /^[A-Za-z0-9-]{1,40}$/;

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  try {
    const [leads, hunt, research] = await Promise.all([websiteLeads(), readHunt(), readResearchJob()]);
    return Response.json({
      leads, speedKey: speedKeySet(), trades: SUGGESTED_TRADES,
      workspace: currentTenant()?.slug || "default", aiConfigured: Boolean(setting("OPENROUTER_API_KEY")), photosConfigured: Boolean(setting("PEXELS_API_KEY")),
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
      const plan = websitesPlan({ trades, city, countries, perSearch: Number(body.perSearch) || 20, emailOnly: body.emailOnly === true });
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
