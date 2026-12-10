import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { getDb, insertImportedProspects } from "../../../lib/db";
import { domainKey as domain, normalizeName as normalize, phoneKey } from "../../../lib/identity";
import { isLocalRequest as localRequest } from "../../../lib/local-request";
import { startResearch } from "../../../lib/research-runner";
import { reconcileDiscoveryRows } from "../contact-reconcile"; // INTRIGUE_DISCOVERY_CONTACT_RECONCILE_V1

type Row = Record<string, string>;
import { setting } from "../../../lib/settings";
import { workspaceDir } from "../../../lib/db";
type ImportStatus = "NEW" | "EXISTING" | "POSSIBLE_DUPLICATE";
type Candidate = Row & {
  key: string;
  import_status: ImportStatus;
  match_reason: string;
};

const root = path.resolve(process.cwd(), "..");
const jobs = () => path.join(workspaceDir(), "discovery_jobs");

function keyOf(row: Row): string {
  const identity = [row.source_id || "", normalize(row.company), normalize(row.address || ""), phoneKey(row.phone || "")].join("|");
  return createHash("sha256").update(identity).digest("hex").slice(0, 24);
}

async function optionalCsv(file: string): Promise<Row[]> {
  try {
    const content = await readFile(file, "utf8");
    return content.trim() ? parse(content, { columns: true, bom: true, skip_empty_lines: true }) as Row[] : [];
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") return [];
    throw error;
  }
}

async function candidateData() {
  const job = JSON.parse(await readFile(path.join(jobs(), "latest.json"), "utf8")) as {
    id?: string; status?: string; city?: string; industry?: string; country?: string;
  };
  if (job.status !== "completed" || !job.id || !/^[a-f0-9-]{36}$/i.test(job.id)) {
    throw new Error("Complete a discovery run before importing.");
  }
  const source = path.join(jobs(), job.id, "leads.csv");
  const rawCandidates = await reconcileDiscoveryRows(await optionalCsv(source));
  const existing = getDb().prepare(
    "SELECT company, phone, website, source_id FROM prospects"
  ).all() as Row[];
  const importedCount = (getDb().prepare(
    "SELECT COUNT(*) AS n FROM prospects WHERE origin = 'imported'"
  ).get() as { n: number }).n;
  const seenKeys = new Set<string>();
  const candidates: Candidate[] = [];

  for (const row of rawCandidates) {
    if (!row.company?.trim()) continue;
    const key = keyOf(row);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const name = normalize(row.company);
    const phone = phoneKey(row.phone);
    const host = domain(row.website || "");
    const cid = String(row.source_id || "").trim();
    let import_status: ImportStatus = "NEW";
    let match_reason = "No match in existing lead data";

    // Match stable Maps IDs first, then company identity, then review likely collisions.
    for (const old of existing) {
      const oldName = normalize(old.company || "");
      const oldPhone = phoneKey(old.phone || "");
      const oldHost = domain(old.website || "");
      const sameCid = Boolean(cid && old.source_id && cid === String(old.source_id).trim());
      const sameName = Boolean(name && oldName === name);
      const samePhone = Boolean(phone && oldPhone === phone);
      const sameHost = Boolean(host && oldHost === host);
      if (sameCid || (sameName && (samePhone || sameHost))) {
        import_status = "EXISTING";
        match_reason = `Matches existing lead: ${old.company}`;
        break;
      }
      if (sameName || samePhone || sameHost) {
        if (import_status === "NEW") {
          import_status = "POSSIBLE_DUPLICATE";
          match_reason = `Review possible match: ${old.company}`;
        }
      }
    }
    candidates.push({ ...row, key, import_status, match_reason });
  }
  return { job, candidates, importedCount };
}

export async function GET(request: Request) {
  if (!localRequest(request)) return Response.json({ error: "Local development only" }, { status: 403 });
  try {
    const result = await candidateData();
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Import preview unavailable";
    return Response.json({ error: message }, { status: 409, headers: { "Cache-Control": "no-store" } });
  }
}

export async function POST(request: Request) {
  if (!localRequest(request) || request.headers.get("x-intrigue-local") !== "1") {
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
      const newRows: Row[] = chosen.map(item => ({
        lead_number: "imp-" + item.key,
        company: item.company.trim(),
        website: item.website || "",
        phone: item.phone || "",
        email: item.email || "",
        emails: item.emails || "",
        email_status: item.email_status || "not_scanned",
        source_url: "",
        source_quote: item.signal || "",
        fit_hypothesis: "",
        confidence: "",
        potential_opportunity: "",
        discovery_question: "Confirm how this business handles customer enquiries and whether automation would be useful.",
        proposal_draft: "",
        ai_status: "not_analyzed",
        review_status: "MORE_RESEARCH_NEEDED",
        possible_duplicate_of: "",
        contact_permission: "NOT_ASSESSED_DO_NOT_SEND",
        source_id: item.source_id || "",
        data_source: item.data_source || "google_maps",
        discovery_source_url: item.source_url || "",
        google_maps: item.google_maps || "",
        category: item.category || "",
        address: item.address || "",
        review_rating: item.review_rating || "",
        review_count: item.review_count || "",
        discovery_job_id: job.id || "",
        imported_at: new Date().toISOString(),
      }));
      // One transaction: either every selected lead is added or none is.
      insertImportedProspects(newRows);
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
