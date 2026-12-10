import { allOpportunities, allResearchData, getProspect, getResearchData, listProspects } from "../../lib/db";
import { runJob } from "../../lib/jobs";
import { isLocalRequest, isLocalWrite, localOnly } from "../../lib/local-request";
import { setting } from "../../lib/settings";

export const maxDuration = 200;

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  try {
    return Response.json({ leads: (await listProspects()), results: (await allResearchData()), opportunities: (await allOpportunities()), aiConfigured: Boolean(setting("OPENROUTER_API_KEY")) },
      { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Research listing failed", error);
    return Response.json({ error: "Could not load research data" }, { status: 500 });
  }
}

let running = false;

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  if (running) return Response.json({ error: "Another research run is in progress" }, { status: 409 });
  try {
    const raw = await request.text();
    if (raw.length > 1024) return Response.json({ error: "Request too large" }, { status: 413 });
    const body: unknown = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return Response.json({ error: "Invalid request" }, { status: 400 });
    }
    const input = body as { lead_number?: unknown; ai?: unknown };
    if (typeof input.lead_number !== "string" || typeof input.ai !== "boolean") {
      return Response.json({ error: "Choose a lead and a research mode" }, { status: 400 });
    }
    if (!(await getProspect(input.lead_number))) {
      return Response.json({ error: "Lead not found" }, { status: 404 });
    }
    if (input.ai && !setting("OPENROUTER_API_KEY")) {
      return Response.json({ error: "AI key is not configured in the Next.js server terminal" }, { status: 409 });
    }
    running = true;
    try {
      const outcome = await runJob("research_one", { lead: input.lead_number, ai: input.ai }, 190_000);
      if (!outcome.done) return Response.json({ ok: true, queued: true, result: null }, { status: 202 });
      const result = await getResearchData(input.lead_number);
      return Response.json({ ok: true, result }, { headers: { "Cache-Control": "no-store" } });
    } finally { running = false; }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Research failed";
    console.error("Single-lead research failed:", message);
    return Response.json({ error: message.slice(0, 240) }, { status: 500 });
  }
}
