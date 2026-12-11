import { database, insertImportedProspects } from "../../../lib/db";
import { discoveryCandidates, prospectRow } from "../../../lib/discovery-import";
import { readStored } from "../../../lib/files";
import { isLocalRequest as localRequest } from "../../../lib/local-request";
import { startResearch } from "../../../lib/research-runner";
import { setting } from "../../../lib/settings";

async function candidateData() {
  const job = JSON.parse(await readStored("discovery_jobs/latest.json") || "{}") as {
    id?: string; status?: string; city?: string; industry?: string; country?: string;
  };
  if (job.status !== "completed" || !job.id || !/^[a-f0-9-]{36}$/i.test(job.id)) {
    throw new Error("Complete a discovery run before importing.");
  }
  const candidates = await discoveryCandidates(job.id);
  const importedCount = ((await database().get(
    "SELECT COUNT(*) AS n FROM prospects WHERE origin = 'imported'"
  )) as { n: number }).n;
  return { job, candidates, importedCount };
}

export async function GET(request: Request) {
  if (!(await localRequest(request))) return Response.json({ error: "Local development only" }, { status: 403 });
  try {
    const result = await candidateData();
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Import preview unavailable";
    return Response.json({ error: message }, { status: 409, headers: { "Cache-Control": "no-store" } });
  }
}

export async function POST(request: Request) {
  if (!(await localRequest(request)) || request.headers.get("x-intrigue-local") !== "1") {
    return Response.json({ error: "Local development only" }, { status: 403 });
  }
  let input: { job_id?: string; keys?: unknown };
  try {
    const body = await request.text();
    if (body.length > 12000) return Response.json({ error: "Request too large" }, { status: 413 });
    input = JSON.parse(body) as typeof input;
    if (typeof input.job_id !== "string" || !Array.isArray(input.keys) ||
      input.keys.length < 1 || input.keys.length > 100 ||
      input.keys.some(k => typeof k !== "string" || !/^[0-9a-f]{24}$/.test(k)) ||
      new Set(input.keys).size !== input.keys.length) {
      return Response.json({ error: "Invalid lead selection" }, { status: 400 });
    }
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  try {
    const result = await (async () => {
      const { job, candidates, importedCount: importedBefore } = await candidateData();
      if (job.id !== input.job_id) return { status: 409, error: "Discovery results changed. Refresh preview." };
      const selected = new Set(input.keys as string[]);
      const chosen = candidates.filter(c => selected.has(c.key));
      if (chosen.length !== selected.size || chosen.some(c => c.import_status !== "NEW")) {
        return { status: 409, error: "Some leads already exist or need duplicate review. Refresh preview." };
      }
      const newRows = chosen.map(item => prospectRow(item, job.id || ""));
      // One transaction: either every selected lead is added or none is.
      await insertImportedProspects(newRows);
      // Feed the new businesses straight into website research and ranking (reads public pages only, sends nothing).
      const research = await startResearch({ limit: newRows.length, ai: Boolean(setting("OPENROUTER_API_KEY")),
        leads: newRows.map(row => row.lead_number) });
      return { status: 200, imported: newRows.length, totalImported: importedBefore + newRows.length, research };
    })();
    if ("error" in result) return Response.json({ error: result.error }, { status: result.status });
    return Response.json({ ok: true, imported: result.imported, totalImported: result.totalImported, research: result.research },
      { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Discovery import failed:", error);
    return Response.json({ error: "Could not save imported leads" }, { status: 500 });
  }
}
