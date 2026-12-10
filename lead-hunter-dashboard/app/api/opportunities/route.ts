// Ranked opportunities, and batch research runs started from the dashboard.
import { rankedProspects, researchCoverage, serviceCatalogue } from "../../lib/db";
import { focusService } from "../../lib/business-profile";

async function focusFirst<T extends { id: string }>(list: T[]): Promise<T[]> {
  const focus = await focusService();
  return [...list].sort((a, b) => Number(b.id === focus) - Number(a.id === focus));
}
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { readResearchJob, startResearch } from "../../lib/research-runner";
import { setting } from "../../lib/settings";

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  try {
    const limit = Math.min(100, Math.max(1, Number(new URL(request.url).searchParams.get("limit")) || 30));
    return Response.json({
      ranked: (await rankedProspects(limit, (await focusService()) || "")), coverage: (await researchCoverage()), services: await focusFirst(serviceCatalogue()),
      job: await readResearchJob(), aiConfigured: Boolean(setting("OPENROUTER_API_KEY")),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Opportunity listing failed", error);
    return Response.json({ error: "Could not load opportunities" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 500);
  const limit = Number(body?.limit);
  if (!body || !Number.isInteger(limit) || limit < 1 || limit > 100 || typeof body.ai !== "boolean") {
    return Response.json({ error: "Choose how many prospects (1 to 100) and whether to use AI." }, { status: 400 });
  }
  if (body.ai && !setting("OPENROUTER_API_KEY")) {
    return Response.json({ error: "AI review needs OPENROUTER_API_KEY in lead-hunter-dashboard/.env.local." }, { status: 409 });
  }
  const result = await startResearch({ limit, ai: body.ai });
  if (result === "busy") return Response.json({ error: "A research run is already in progress." }, { status: 409 });
  if (result === "unavailable") return Response.json({ error: "Python environment or research worker missing." }, { status: 503 });
  return Response.json({ ok: true, started: true }, { status: 202 });
}
