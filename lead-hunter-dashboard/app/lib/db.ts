// Data layer for the dashboard. Local mode keeps one SQLite file per workspace (shared
// with the Python workers through lead_db.py); with DATABASE_URL set (Supabase) each
// workspace is a Postgres schema. Schema in ../db/schema.sql; see sql.ts for how one
// query runs on both. Multi-statement writes go through database().tx().
import type { DatabaseSync } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { domainKey, phoneKey } from "./identity";
import { ddlText, inTx, postgresDb, schemaFor, sqliteDb, usePostgres, WORKSPACE_TABLES, type Db } from "./sql";
import { cachedRows, remember } from "./row-cache";
import { SERVICES } from "./schema-sql";
import { currentTenant } from "./tenant";

export const rootDir = process.env.LEAD_HUNTER_ROOT || path.resolve(process.cwd(), "..");
/** The default workspace's folder (lead_data/). Use workspaceDir() for the current one. */
export const dataDir = path.join(rootDir, "lead_data");

export type Decision = "PENDING" | "SHORTLIST" | "NEEDS_RESEARCH" | "REJECTED";
export const DECISIONS: Decision[] = ["PENDING", "SHORTLIST", "NEEDS_RESEARCH", "REJECTED"];

export type Lead = Record<string, string>;
export type ReviewRecord = { lead_number: string; decision: Decision; notes: string; reviewer: string; updated_at: string };
export type ReviewEvent = ReviewRecord & { id: number; source: string; created_at: string };
export type ProposalStatus = "DRAFT" | "APPROVED";
export type ProposalRow = {
  lead_number: string; company: string; status: ProposalStatus; service_id: string; language: string;
  price_eur: string; title: string; body: string; reviewer_notes: string; source_url: string;
  source_quote: string; evidence_hash: string; approved_hash: string; approved_by: string;
  approved_at: string; created_at: string; updated_at: string;
};
export type ApprovalAction = "APPROVED" | "REVOKED" | "INVALIDATED";
export type ApprovalEvent = {
  id: number; lead_number: string; action: ApprovalAction; actor: string; reason: string;
  content_hash: string; created_at: string;
};
export type { Db } from "./sql";

type GlobalWithDb = typeof globalThis & { __leadHunterDbs?: Map<string, DatabaseSync>; __leadHunterPgDbs?: Map<string, Db> };

/** The default workspace's database: LEAD_HUNTER_DB, or lead_data/lead_hunter.db. */
export function defaultDatabaseFile(): string {
  return process.env.LEAD_HUNTER_DB || path.join(dataDir, "lead_hunter.db");
}

/** The current workspace's database file (SQLite). */
export function databaseFile(): string {
  return currentTenant()?.dbFile || defaultDatabaseFile();
}

/** The current workspace's local folder: job files, media while rendering, tokens (SQLite mode). */
export function workspaceDir(): string {
  if (usePostgres()) {
    // Vercel can only write to the temp folder; the shared copy is in Supabase (files.ts).
    const base = process.env.LEAD_HUNTER_WORK_DIR || (process.env.VERCEL ? path.join(tmpdir(), "lead-hunter") : path.join(rootDir, "lead_data", "work"));
    return path.join(base, currentTenant()?.slug || "default");
  }
  return path.dirname(path.resolve(databaseFile()));
}

/** The current workspace's SQLite connection (local mode only), for the few synchronous readers. */
export function openSqlite(): DatabaseSync {
  const holder = globalThis as GlobalWithDb;
  const open = (holder.__leadHunterDbs ??= new Map());
  const file = databaseFile();
  const cached = open.get(file);
  if (cached) return cached;
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  // Loaded on demand so a Postgres deployment never needs node:sqlite.
  const { DatabaseSync: Sqlite } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const db = new Sqlite(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000;");
  db.exec(ddlText("schema"));
  // Columns added after a table first shipped (CREATE TABLE IF NOT EXISTS cannot add them).
  const sendLogColumns = db.prepare("PRAGMA table_info(send_log)").all().map(column => String((column as { name: string }).name));
  if (!sendLogColumns.includes("step")) db.exec("ALTER TABLE send_log ADD COLUMN step INTEGER NOT NULL DEFAULT 0");
  db.exec("PRAGMA foreign_keys = ON;");
  open.set(file, db);
  return db;
}

/** The current workspace's database. */
export function database(): Db {
  if (usePostgres()) {
    const holder = globalThis as GlobalWithDb;
    const cache = (holder.__leadHunterPgDbs ??= new Map());
    const schema = schemaFor(currentTenant()?.slug || "default");
    const joined = inTx(`pg:${schema}`);
    if (joined) return joined;
    let db = cache.get(schema);
    if (!db) { db = postgresDb(schema, WORKSPACE_TABLES, "schema"); cache.set(schema, db); }
    return db;
  }
  const file = databaseFile();
  return inTx(`sqlite:${file}`) || sqliteDb(openSqlite, `sqlite:${file}`);
}

export function closeDb(): void {
  const holder = globalThis as GlobalWithDb;
  for (const db of holder.__leadHunterDbs?.values() || []) db.close();
  holder.__leadHunterDbs = undefined;
  holder.__leadHunterPgDbs = undefined;
}

export const tx = <T>(work: (db: Db) => Promise<T>): Promise<T> => database().tx(work);

export const now = () => new Date().toISOString();

/** The Python that runs the workers: LEAD_HUNTER_PYTHON, else the repo's .venv (Windows or Linux/macOS layout). */
export function pythonExe(): string {
  if (process.env.LEAD_HUNTER_PYTHON) return process.env.LEAD_HUNTER_PYTHON;
  return process.platform === "win32" ? path.join(rootDir, ".venv", "Scripts", "python.exe") : path.join(rootDir, ".venv", "bin", "python");
}

function plain<T>(row: unknown): T {
  return { ...(row as object) } as T;
}

// ---------------------------------------------------------------- prospects

// contacted_at: when the first real (live) email went out; deal_stage: a stage set by hand on
// Replies & pipeline. The Prospects page uses both to keep worked leads out of the way.
const PROSPECT_VIEW = `
  SELECT p.*, COALESCE(r.decision, 'PENDING') AS human_decision,
         COALESCE(r.notes, '') AS reviewer_notes, COALESCE(r.updated_at, '') AS reviewed_at,
         COALESCE((SELECT MIN(s.created_at) FROM send_log s WHERE s.lead_number = p.lead_number
                   AND s.status = 'sent' AND s.mode = 'live'), '') AS contacted_at,
         COALESCE(d.stage, '') AS deal_stage
  FROM prospects p LEFT JOIN reviews r ON r.lead_number = p.lead_number
  LEFT JOIN deals d ON d.lead_number = p.lead_number`;

function asLead(row: unknown): Lead {
  const lead: Lead = {};
  for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
    lead[key] = value === null || value === undefined ? "" : String(value);
  }
  return lead;
}

export async function listProspects(): Promise<Lead[]> {
  if (!usePostgres()) return (await database().all(PROSPECT_VIEW + " ORDER BY p.created_at, p.lead_number")).map(asLead);
  // The same view put together here, so only new and changed businesses are downloaded (row-cache.ts).
  const db = database();
  const [rows, reviews, sends, deals] = await Promise.all([
    cachedRows("prospects", "lead_number", { tail: "ORDER BY created_at, lead_number" }),
    cachedRows<ReviewRecord>("reviews", "lead_number"),
    db.all<{ lead_number: string; at: string }>("SELECT lead_number, MIN(created_at) AS at FROM send_log WHERE status = 'sent' AND mode = 'live' GROUP BY lead_number"),
    db.all<{ lead_number: string; stage: string }>("SELECT lead_number, stage FROM deals"),
  ]);
  const review = new Map(reviews.map(r => [r.lead_number, r]));
  const sent = new Map(sends.map(r => [r.lead_number, r.at]));
  const stage = new Map(deals.map(r => [r.lead_number, r.stage]));
  return rows.map(row => {
    const id = String(row.lead_number), r = review.get(id);
    return asLead({ ...row, human_decision: r?.decision ?? "PENDING", reviewer_notes: r?.notes ?? "", reviewed_at: r?.updated_at ?? "",
      contacted_at: sent.get(id) ?? "", deal_stage: stage.get(id) ?? "" });
  });
}

export async function getProspect(leadNumber: string): Promise<Lead | null> {
  return remember(`prospect:${leadNumber}`, async () => {
    const row = await database().get(PROSPECT_VIEW + " WHERE p.lead_number = ?", [leadNumber]);
    return row ? asLead(row) : null;
  });
}

const PROSPECT_TEXT_FIELDS = [
  "company", "website", "phone", "email", "emails", "email_status", "category", "address",
  "google_maps", "source_id", "review_rating", "review_count", "data_source",
  "discovery_source_url", "discovery_job_id", "source_url", "source_quote", "fit_hypothesis",
  "confidence", "potential_opportunity", "discovery_question", "proposal_draft", "ai_status",
  "review_status", "possible_duplicate_of", "contact_permission", "imported_at",
] as const;

/** Insert new imported prospects. Fails (and inserts nothing) if any id already exists. */
export async function insertImportedProspects(rows: Lead[]): Promise<number> {
  return tx(async db => {
    const stamp = now();
    const columns = ["lead_number", ...PROSPECT_TEXT_FIELDS, "origin", "domain", "phone_key", "created_at", "updated_at"];
    const sql = `INSERT INTO prospects (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`;
    for (const row of rows) {
      await db.run(sql, [
        row.lead_number,
        ...PROSPECT_TEXT_FIELDS.map(field => (row[field] ?? "").trim()),
        "imported", domainKey(row.website || ""), phoneKey(row.phone || ""),
        row.imported_at || stamp, stamp,
      ]);
    }
    return rows.length;
  });
}

// ------------------------------------------------------------------ reviews

export async function getReview(leadNumber: string): Promise<ReviewRecord | null> {
  return remember(`review:${leadNumber}`, async () => {
    const row = await database().get("SELECT * FROM reviews WHERE lead_number = ?", [leadNumber]);
    return row ? plain<ReviewRecord>(row) : null;
  });
}

/** Save the current decision and append it to the history (only when something changed). */
export async function saveReview(leadNumber: string, decision: Decision, notes: string, reviewer: string): Promise<ReviewRecord> {
  return tx(async db => {
    const prior = await db.get<{ decision: string; notes: string }>("SELECT decision, notes FROM reviews WHERE lead_number = ?", [leadNumber]);
    const record: ReviewRecord = { lead_number: leadNumber, decision, notes, reviewer, updated_at: now() };
    if (prior && prior.decision === decision && prior.notes === notes) {
      return plain<ReviewRecord>(await db.get("SELECT * FROM reviews WHERE lead_number = ?", [leadNumber]));
    }
    if (!prior && decision === "PENDING" && !notes) return record;
    await db.run(`INSERT INTO reviews (lead_number, decision, notes, reviewer, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (lead_number) DO UPDATE SET decision = excluded.decision, notes = excluded.notes,
      reviewer = excluded.reviewer, updated_at = excluded.updated_at`, [leadNumber, decision, notes, reviewer, record.updated_at]);
    await db.run(`INSERT INTO review_events (lead_number, decision, notes, reviewer, source, created_at)
      VALUES (?, ?, ?, ?, 'dashboard', ?)`, [leadNumber, decision, notes, reviewer, record.updated_at]);
    return record;
  });
}

export async function reviewHistory(leadNumber: string): Promise<ReviewEvent[]> {
  return (await database().all("SELECT * FROM review_events WHERE lead_number = ? ORDER BY id DESC", [leadNumber])).map(row => plain<ReviewEvent>(row));
}

// ----------------------------------------------------------------- research

export async function getResearchData<T>(leadNumber: string): Promise<T | null> {
  return remember(`research:${leadNumber}`, async () => {
    const row = await database().get<{ data: string }>("SELECT data FROM research_results WHERE lead_number = ?", [leadNumber]);
    return row ? JSON.parse(row.data) as T : null;
  });
}

/**
 * Every stored research without the page texts (they are over 90% of its size): status, website,
 * signals and page addresses, as JSON text. For lists, which never show the texts.
 */
export async function researchBriefs(): Promise<{ lead_number: string; data: string; updated_at: string }[]> {
  const all = { tail: "", columns: "lead_number, data, updated_at" };
  if (!usePostgres()) return cachedRows("research_results", "lead_number", all);
  // Postgres refuses the zero character some websites contain, so it is swapped for a harmless one first.
  const json = "REPLACE(data, '\\u0000', '\\ufffd')::json";
  const brief = `json_strip_nulls(json_build_object('evidence_status', ${json}->'evidence_status', 'website', ${json}->'website',
    'signals', ${json}->'signals', 'pages', CASE WHEN json_typeof(${json}->'pages') = 'array'
      THEN (SELECT json_agg(json_build_object('url', page->'url')) FROM json_array_elements(${json}->'pages') AS page) END))::text`;
  try {
    return await cachedRows("research_results", "lead_number", { name: "brief", columns: `lead_number, ${brief} AS data, updated_at` });
  } catch (error) {
    // One damaged record must not hide the whole list: read the records as they are.
    console.error("Short research could not be read, reading all of it", error);
    return cachedRows("research_results", "lead_number", all);
  }
}

/** The complete research of these prospects, as JSON text. */
export async function researchTexts(leadNumbers?: Set<string>): Promise<{ lead_number: string; data: string }[]> {
  return cachedRows("research_results", "lead_number", { keys: leadNumbers });
}

export async function allResearchData<T>(): Promise<Record<string, T>> {
  const result: Record<string, T> = {};
  for (const row of await researchTexts()) {
    result[row.lead_number] = JSON.parse(row.data) as T;
  }
  return result;
}

// ---------------------------------------------------------------- proposals

export async function getProposal(leadNumber: string): Promise<ProposalRow | null> {
  return remember(`proposal:${leadNumber}`, async () => {
    const row = await database().get("SELECT * FROM proposals WHERE lead_number = ?", [leadNumber]);
    return row ? plain<ProposalRow>(row) : null;
  });
}

export async function allProposals(): Promise<Record<string, ProposalRow>> {
  const result: Record<string, ProposalRow> = {};
  for (const row of await cachedRows("proposals", "lead_number")) {
    const proposal = plain<ProposalRow>(row);
    result[proposal.lead_number] = proposal;
  }
  return result;
}

const PROPOSAL_COLUMNS = [
  "lead_number", "company", "status", "service_id", "language", "price_eur", "title", "body",
  "reviewer_notes", "source_url", "source_quote", "evidence_hash", "approved_hash", "approved_by",
  "approved_at", "created_at", "updated_at",
] as const;

/** Insert or replace a proposal row (callers enforce the business rules inside tx()). */
export async function writeProposal(db: Db, proposal: ProposalRow): Promise<void> {
  await db.run(`INSERT INTO proposals (${PROPOSAL_COLUMNS.join(", ")})
    VALUES (${PROPOSAL_COLUMNS.map(() => "?").join(", ")})
    ON CONFLICT (lead_number) DO UPDATE SET
    ${PROPOSAL_COLUMNS.filter(c => c !== "lead_number").map(c => `${c} = excluded.${c}`).join(", ")}`,
  PROPOSAL_COLUMNS.map(column => proposal[column]));
}

export async function addApprovalEvent(db: Db, event: Omit<ApprovalEvent, "id">): Promise<void> {
  await db.run(`INSERT INTO approval_events (lead_number, action, actor, reason, content_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`, [event.lead_number, event.action, event.actor, event.reason, event.content_hash, event.created_at]);
}

export async function approvalHistory(leadNumber: string): Promise<ApprovalEvent[]> {
  return (await database().all("SELECT * FROM approval_events WHERE lead_number = ? ORDER BY id DESC", [leadNumber])).map(row => plain<ApprovalEvent>(row));
}

export function reviewerName(): string {
  const user = currentTenant()?.user;
  if (user) return (user.name ? `${user.name} <${user.email}>` : user.email).slice(0, 80);
  return (process.env.LEAD_HUNTER_REVIEWER || "local reviewer").slice(0, 80);
}

// ------------------------------------------------------------ opportunities

export type Opportunity = {
  id: number; lead_number: string; service: string; fit: number; confidence: "high" | "medium" | "low";
  title: string; hypothesis: string; insight_question: string; reasons: string[];
  evidence: { signal: string; label: string; url: string; quote?: string; detail?: string }[];
  source: "rules" | "ai" | "rules+ai"; created_at: string;
};
export type RankedProspect = {
  rank: number; lead_number: string; company: string; website: string; category: string; address: string;
  phone: string; review_count: string; review_rating: string; human_decision: string; has_proposal: boolean;
  score: number; breakdown: { fit: number; evidence: number; activity: number; reachability: number };
  reasons: string[]; top_service: string; research_status: string; scored_at: string;
  opportunities: Opportunity[];
};

function asOpportunity(row: unknown): Opportunity {
  const raw = plain<Record<string, unknown>>(row);
  return { ...raw, id: Number(raw.id), fit: Number(raw.fit), reasons: JSON.parse(String(raw.reasons)), evidence: JSON.parse(String(raw.evidence)) } as Opportunity;
}

export async function allOpportunities(): Promise<Record<string, Opportunity[]>> {
  const result: Record<string, Opportunity[]> = {};
  for (const row of await cachedRows("opportunities", "id", { tail: "ORDER BY lead_number, fit DESC, id" })) {
    const opp = asOpportunity(row);
    (result[opp.lead_number] ||= []).push(opp);
  }
  return result;
}

export async function opportunitiesFor(leadNumber: string): Promise<Opportunity[]> {
  return remember(`opportunities:${leadNumber}`, async () =>
    (await database().all("SELECT * FROM opportunities WHERE lead_number = ? ORDER BY fit DESC, id", [leadNumber])).map(asOpportunity));
}

/** Researched prospects ranked by score. Rejected prospects are left out. */
/** Ranked by score; with `focus`, prospects that have an opportunity for that service come first. */
export async function rankedProspects(limit = 30, focus = ""): Promise<RankedProspect[]> {
  const db = database();
  const rows = await db.all(`
    SELECT p.lead_number, p.company, p.website, p.category, p.address, p.phone, p.review_count, p.review_rating,
           COALESCE(r.decision, 'PENDING') AS human_decision,
           EXISTS (SELECT 1 FROM proposals d WHERE d.lead_number = p.lead_number) AS has_proposal,
           s.score, s.breakdown, s.reasons, s.top_service, s.research_status, s.scored_at
    FROM prospect_scores s
    JOIN prospects p ON p.lead_number = s.lead_number
    LEFT JOIN reviews r ON r.lead_number = p.lead_number
    WHERE COALESCE(r.decision, 'PENDING') <> 'REJECTED'
    ORDER BY EXISTS (SELECT 1 FROM opportunities o WHERE o.lead_number = p.lead_number AND o.service = ?) DESC, s.score DESC, p.company
    LIMIT ?`, [focus, limit]);
  const all = await allOpportunities();
  return rows.map((row, index) => ({
    rank: index + 1,
    lead_number: String(row.lead_number), company: String(row.company), website: String(row.website),
    category: String(row.category), address: String(row.address), phone: String(row.phone),
    review_count: String(row.review_count), review_rating: String(row.review_rating),
    human_decision: String(row.human_decision), has_proposal: Boolean(row.has_proposal),
    score: Number(row.score), breakdown: JSON.parse(String(row.breakdown)), reasons: JSON.parse(String(row.reasons)),
    top_service: String(row.top_service), research_status: String(row.research_status), scored_at: String(row.scored_at),
    opportunities: all[String(row.lead_number)] || [],
  }));
}

export type Coverage = { prospects: number; researched: number; unreadable: number; rejected: number };

/** researched = scored; unreadable = website could not be read yet (timeout or blocked), will be retried. */
export async function researchCoverage(): Promise<Coverage> {
  const db = database();
  const counts = await db.get<{ prospects: number; researched: number; rejected: number }>(`
    SELECT (SELECT COUNT(*) FROM prospects) AS prospects,
           (SELECT COUNT(*) FROM prospect_scores) AS researched,
           (SELECT COUNT(*) FROM reviews WHERE decision = 'REJECTED') AS rejected`);
  const scored = new Set((await db.all<{ lead_number: string }>("SELECT lead_number FROM prospect_scores")).map(row => row.lead_number));
  const unreadable = (await researchBriefs()).filter(row => !scored.has(row.lead_number)).filter(row => { try { return (JSON.parse(row.data) as { signals?: unknown }).signals != null; } catch { return false; } }).length;
  return { prospects: Number(counts?.prospects || 0), researched: Number(counts?.researched || 0), unreadable, rejected: Number(counts?.rejected || 0) };
}

export type Service = { id: string; en: string; de: string; summary: string };
export function serviceCatalogue(): Service[] {
  return (SERVICES as { services: Service[] }).services;
}

// ------------------------------------------------------------ deleting leads

export type DeleteResult = { deleted: string[]; kept: { lead_number: string; company: string; reason: string }[] };

/**
 * Delete prospects a person picked, with their research, scores, drafts and review.
 * A lead that was already emailed for real is kept (its history matters, and deleting it could
 * let a later search add it back and email it again): reject it instead. Each deleted business
 * is remembered in removed_leads so later searches skip it.
 */
export async function deleteProspects(leadNumbers: string[], actor: string): Promise<DeleteResult> {
  return tx(async db => {
    const result: DeleteResult = { deleted: [], kept: [] };
    const stamp = now();
    for (const leadNumber of [...new Set(leadNumbers)]) {
      const lead = await db.get<Record<string, string>>("SELECT lead_number, company, website, phone, source_id FROM prospects WHERE lead_number = ?", [leadNumber]);
      if (!lead) continue;
      const sent = await db.get("SELECT 1 AS yes FROM send_log WHERE lead_number = ? AND status = 'sent' AND mode = 'live' LIMIT 1", [leadNumber]);
      if (sent) { result.kept.push({ lead_number: leadNumber, company: lead.company, reason: "already emailed" }); continue; }
      await db.run("INSERT INTO removed_leads (company, source_id, domain, phone, actor, removed_at) VALUES (?, ?, ?, ?, ?, ?)",
        [lead.company, lead.source_id || "", domainKey(lead.website || ""), lead.phone || "", actor, stamp]);
      await db.run("DELETE FROM prospects WHERE lead_number = ?", [leadNumber]);
      result.deleted.push(leadNumber);
    }
    return result;
  });
}
