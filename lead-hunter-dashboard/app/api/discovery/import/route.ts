import { createHash } from "node:crypto";
import { copyFile, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { reconcileDiscoveryRows } from "../contact-reconcile"; // INTRIGUE_DISCOVERY_CONTACT_RECONCILE_V1

type Row = Record<string, string>;
type ImportStatus = "NEW" | "EXISTING" | "POSSIBLE_DUPLICATE";
type Candidate = Row & {
  key: string;
  import_status: ImportStatus;
  match_reason: string;
};

const root = path.resolve(process.cwd(), "..");
const data = path.join(root, "lead_data");
const jobs = path.join(data, "discovery_jobs");
const queueFile = path.join(data, "intrigue_review_queue.csv");
const existingCleanFile = path.join(data, "intrigue_leads_clean.csv");
const importedFile = path.join(data, "intrigue_imported_leads.csv");

const columns = [
  "lead_number", "company", "website", "phone", "source_url", "source_quote",
  "fit_hypothesis", "confidence", "potential_opportunity", "discovery_question",
  "proposal_draft", "ai_status", "review_status", "possible_duplicate_of",
  "human_decision", "contact_permission", "reviewer_notes",
  "source_id", "google_maps", "category", "address", "review_rating",
  "review_count", "discovery_job_id", "imported_at",
  // INTRIGUE_DISCOVERY_EMAIL_V1: retain website email results when importing new leads.
  "email", "emails", "email_status",
  // INTRIGUE_DISCOVERY_OSM_FALLBACK_V1: preserve source attribution
  "data_source", "discovery_source_url",
];

function localRequest(request: Request): boolean {
  if (process.env.NODE_ENV !== "development") return false;
  const host = request.headers.get("host") || "";
  const hostname = host.split(":")[0];
  if (!["localhost", "127.0.0.1"].includes(hostname)) return false;
  const origin = request.headers.get("origin");
  try {
    return !origin || new URL(origin).host === host;
  } catch {
    return false;
  }
}

function normalize(value: string): string {
  return (value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

function phoneKey(value: string): string {
  let digits = (value || "").replace(/\D/g, "");
  if (digits.startsWith("0049")) digits = digits.slice(2);
  if (digits.startsWith("0") && digits.length >= 9) digits = "49" + digits.slice(1);
  return digits.length >= 9 ? digits : "";
}

function domain(value: string): string {
  try {
    const url = new URL(value);
    if (!["https:", "http:"].includes(url.protocol)) return "";
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (["mobile.de", "home.mobile.de", "facebook.com", "instagram.com", "google.com", "maps.google.com", "linktr.ee"].some(
      item => host === item || host.endsWith("." + item)
    )) return "";
    return host;
  } catch {
    return "";
  }
}

function keyOf(row: Row): string {
  const identity = [row.source_id || "", normalize(row.company), normalize(row.address || ""), phoneKey(row.phone || "")].join("|");
  return createHash("sha256").update(identity).digest("hex").slice(0, 24);
}

function csvCells(rows: Row[], headings: string[]): string {
  const quote = (value: unknown) => '"' + String(value ?? "").replaceAll('"', '""') + '"';
  return [headings.map(quote).join(","), ...rows.map(row => headings.map(h => quote(row[h])).join(","))].join("\r\n") + "\r\n";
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
  const job = JSON.parse(await readFile(path.join(jobs, "latest.json"), "utf8")) as {
    id?: string; status?: string; city?: string; industry?: string; country?: string;
  };
  if (job.status !== "completed" || !job.id || !/^[a-f0-9-]{36}$/i.test(job.id)) {
    throw new Error("Complete a discovery run before importing.");
  }
  const source = path.join(jobs, job.id, "leads.csv");
  const rawCandidates = await reconcileDiscoveryRows(await optionalCsv(source));
  const imported = await optionalCsv(importedFile);
  const queue = await optionalCsv(queueFile);
  const legacy = await optionalCsv(existingCleanFile);
  const existing = [...queue, ...imported, ...legacy];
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
  return { job, candidates, importedCount: imported.length };
}

let queueWrites: Promise<void> = Promise.resolve();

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
    if (body.length > 5000) return Response.json({ error: "Request too large" }, { status: 413 });
    input = JSON.parse(body) as typeof input;
    if (typeof input.job_id !== "string" || !Array.isArray(input.keys) ||
      input.keys.length < 1 || input.keys.length > 30 ||
      input.keys.some(k => typeof k !== "string" || !/^[0-9a-f]{24}$/.test(k)) ||
      new Set(input.keys).size !== input.keys.length) {
      return Response.json({ error: "Invalid lead selection" }, { status: 400 });
    }
  } catch {
    return Response.json({ error: "Invalid JSON" }, { status: 400 });
  }

  const task = queueWrites.then(async () => {
    const { job, candidates } = await candidateData();
    if (job.id !== input.job_id) return { status: 409, error: "Discovery results changed. Refresh preview." };
    const selected = new Set(input.keys as string[]);
    const chosen = candidates.filter(c => selected.has(c.key));
    if (chosen.length !== selected.size || chosen.some(c => c.import_status !== "NEW")) {
      return { status: 409, error: "Some leads already exist or need duplicate review. Refresh preview." };
    }
    const prior = await optionalCsv(importedFile);
    const newRows: Row[] = chosen.map(item => ({
      lead_number: "imp-" + item.key,
      company: item.company.trim(),
      website: item.website || "",
      phone: item.phone || "",
      email: item.email || "",
      emails: item.emails || "",
      email_status: item.email_status || "not_scanned",
      source_url: "",
      source_quote: "",
      fit_hypothesis: "",
      confidence: "",
      potential_opportunity: "",
      discovery_question: "Confirm how this business handles customer enquiries and whether automation would be useful.",
      proposal_draft: "",
      ai_status: "not_analyzed",
      review_status: "MORE_RESEARCH_NEEDED",
      possible_duplicate_of: "",
      human_decision: "PENDING",
      contact_permission: "NOT_ASSESSED_DO_NOT_SEND",
      reviewer_notes: "",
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
    await mkdir(data, { recursive: true });
    const all = [...prior, ...newRows];
    const backupDir = path.join(data, "import_backups");
    if (prior.length) {
      await mkdir(backupDir, { recursive: true });
      await copyFile(importedFile, path.join(backupDir, `imported_leads_${Date.now()}.csv`));
    }
    const temp = importedFile + "." + process.pid + "." + Date.now() + ".tmp";
    await writeFile(temp, csvCells(all, columns), { encoding: "utf8", flag: "wx" });
    await rename(temp, importedFile);
    return { status: 200, imported: newRows.length, totalImported: all.length };
  });
  queueWrites = task.then(() => undefined, () => undefined);
  try {
    const result = await task;
    if ("error" in result) return Response.json({ error: result.error }, { status: result.status });
    return Response.json({ ok: true, imported: result.imported, totalImported: result.totalImported },
      { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Discovery import failed:", error);
    return Response.json({ error: "Could not save imported leads" }, { status: 500 });
  }
}
