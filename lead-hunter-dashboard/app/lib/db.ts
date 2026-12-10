// SQLite data layer for the dashboard. One database file shared with the Python
// workers (lead_db.py); schema in ../db/schema.sql. node:sqlite is synchronous, so
// each call below runs to completion before another request can touch the database
// from this process. Multi-statement writes use BEGIN IMMEDIATE so the Python
// workers cannot interleave.
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { domainKey, phoneKey } from "./identity";
import { currentTenant } from "./tenant";

export const rootDir = path.resolve(process.cwd(), "..");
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

type GlobalWithDb = typeof globalThis & { __leadHunterDbs?: Map<string, DatabaseSync> };

/** The default workspace's database: LEAD_HUNTER_DB, or lead_data/lead_hunter.db. */
export function defaultDatabaseFile(): string {
  return process.env.LEAD_HUNTER_DB || path.join(dataDir, "lead_hunter.db");
}

/** The current workspace's database file. */
export function databaseFile(): string {
  return currentTenant()?.dbFile || defaultDatabaseFile();
}

/** The current workspace's folder: its database, connections, media and job files. */
export function workspaceDir(): string {
  return path.dirname(path.resolve(databaseFile()));
}

/** Open (once per process and workspace) and bring the schema up to date. */
export function getDb(): DatabaseSync {
  const holder = globalThis as GlobalWithDb;
  const open = (holder.__leadHunterDbs ??= new Map());
  const file = databaseFile();
  const cached = open.get(file);
  if (cached) return cached;
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000;");
  db.exec(readFileSync(path.join(rootDir, "db", "schema.sql"), "utf8"));
  // Columns added after a table first shipped (CREATE TABLE IF NOT EXISTS cannot add them).
  const sendLogColumns = db.prepare("PRAGMA table_info(send_log)").all().map(column => String((column as { name: string }).name));
  if (!sendLogColumns.includes("step")) db.exec("ALTER TABLE send_log ADD COLUMN step INTEGER NOT NULL DEFAULT 0");
  db.exec("PRAGMA foreign_keys = ON;");
  open.set(file, db);
  return db;
}

export function closeDb(): void {
  const holder = globalThis as GlobalWithDb;
  for (const db of holder.__leadHunterDbs?.values() || []) db.close();
  holder.__leadHunterDbs = undefined;
}

export function tx<T>(work: (db: DatabaseSync) => T): T {
  const db = getDb();
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work(db);
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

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

const PROSPECT_VIEW = `
  SELECT p.*, COALESCE(r.decision, 'PENDING') AS human_decision,
         COALESCE(r.notes, '') AS reviewer_notes, COALESCE(r.updated_at, '') AS reviewed_at
  FROM prospects p LEFT JOIN reviews r ON r.lead_number = p.lead_number`;

function asLead(row: unknown): Lead {
  const lead: Lead = {};
  for (const [key, value] of Object.entries(row as Record<string, unknown>)) {
    lead[key] = value === null || value === undefined ? "" : String(value);
  }
  return lead;
}

export function listProspects(): Lead[] {
  return getDb().prepare(PROSPECT_VIEW + " ORDER BY p.rowid").all().map(asLead);
}

export function getProspect(leadNumber: string): Lead | null {
  const row = getDb().prepare(PROSPECT_VIEW + " WHERE p.lead_number = ?").get(leadNumber);
  return row ? asLead(row) : null;
}

const PROSPECT_TEXT_FIELDS = [
  "company", "website", "phone", "email", "emails", "email_status", "category", "address",
  "google_maps", "source_id", "review_rating", "review_count", "data_source",
  "discovery_source_url", "discovery_job_id", "source_url", "source_quote", "fit_hypothesis",
  "confidence", "potential_opportunity", "discovery_question", "proposal_draft", "ai_status",
  "review_status", "possible_duplicate_of", "contact_permission", "imported_at",
] as const;

/** Insert new imported prospects. Fails (and inserts nothing) if any id already exists. */
export function insertImportedProspects(rows: Lead[]): number {
  return tx(db => {
    const stamp = now();
    const columns = ["lead_number", ...PROSPECT_TEXT_FIELDS, "origin", "domain", "phone_key", "created_at", "updated_at"];
    const insert = db.prepare(
      `INSERT INTO prospects (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`
    );
    for (const row of rows) {
      const values: SQLInputValue[] = [
        row.lead_number,
        ...PROSPECT_TEXT_FIELDS.map(field => (row[field] ?? "").trim()),
        "imported", domainKey(row.website || ""), phoneKey(row.phone || ""),
        row.imported_at || stamp, stamp,
      ];
      insert.run(...values);
    }
    return rows.length;
  });
}

// ------------------------------------------------------------------ reviews

export function getReview(leadNumber: string): ReviewRecord | null {
  const row = getDb().prepare("SELECT * FROM reviews WHERE lead_number = ?").get(leadNumber);
  return row ? plain<ReviewRecord>(row) : null;
}

/** Save the current decision and append it to the history (only when something changed). */
export function saveReview(leadNumber: string, decision: Decision, notes: string, reviewer: string): ReviewRecord {
  return tx(db => {
    const prior = db.prepare("SELECT decision, notes FROM reviews WHERE lead_number = ?").get(leadNumber) as
      { decision: string; notes: string } | undefined;
    const record: ReviewRecord = { lead_number: leadNumber, decision, notes, reviewer, updated_at: now() };
    if (prior && prior.decision === decision && prior.notes === notes) {
      return plain<ReviewRecord>(db.prepare("SELECT * FROM reviews WHERE lead_number = ?").get(leadNumber));
    }
    if (!prior && decision === "PENDING" && !notes) return record;
    db.prepare(`INSERT INTO reviews (lead_number, decision, notes, reviewer, updated_at) VALUES (?, ?, ?, ?, ?)
      ON CONFLICT (lead_number) DO UPDATE SET decision = excluded.decision, notes = excluded.notes,
      reviewer = excluded.reviewer, updated_at = excluded.updated_at`)
      .run(leadNumber, decision, notes, reviewer, record.updated_at);
    db.prepare(`INSERT INTO review_events (lead_number, decision, notes, reviewer, source, created_at)
      VALUES (?, ?, ?, ?, 'dashboard', ?)`).run(leadNumber, decision, notes, reviewer, record.updated_at);
    return record;
  });
}

export function reviewHistory(leadNumber: string): ReviewEvent[] {
  return getDb().prepare("SELECT * FROM review_events WHERE lead_number = ? ORDER BY id DESC")
    .all(leadNumber).map(row => plain<ReviewEvent>(row));
}

// ----------------------------------------------------------------- research

export function getResearchData<T>(leadNumber: string): T | null {
  const row = getDb().prepare("SELECT data FROM research_results WHERE lead_number = ?").get(leadNumber) as
    { data: string } | undefined;
  return row ? JSON.parse(row.data) as T : null;
}

export function allResearchData<T>(): Record<string, T> {
  const result: Record<string, T> = {};
  for (const row of getDb().prepare("SELECT lead_number, data FROM research_results").all() as
    { lead_number: string; data: string }[]) {
    result[row.lead_number] = JSON.parse(row.data) as T;
  }
  return result;
}

// ---------------------------------------------------------------- proposals

export function getProposal(leadNumber: string): ProposalRow | null {
  const row = getDb().prepare("SELECT * FROM proposals WHERE lead_number = ?").get(leadNumber);
  return row ? plain<ProposalRow>(row) : null;
}

export function allProposals(): Record<string, ProposalRow> {
  const result: Record<string, ProposalRow> = {};
  for (const row of getDb().prepare("SELECT * FROM proposals").all()) {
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
export function writeProposal(db: DatabaseSync, proposal: ProposalRow): void {
  db.prepare(`INSERT INTO proposals (${PROPOSAL_COLUMNS.join(", ")})
    VALUES (${PROPOSAL_COLUMNS.map(() => "?").join(", ")})
    ON CONFLICT (lead_number) DO UPDATE SET
    ${PROPOSAL_COLUMNS.filter(c => c !== "lead_number").map(c => `${c} = excluded.${c}`).join(", ")}`)
    .run(...PROPOSAL_COLUMNS.map(column => proposal[column]));
}

export function addApprovalEvent(db: DatabaseSync, event: Omit<ApprovalEvent, "id">): void {
  db.prepare(`INSERT INTO approval_events (lead_number, action, actor, reason, content_hash, created_at)
    VALUES (?, ?, ?, ?, ?, ?)`)
    .run(event.lead_number, event.action, event.actor, event.reason, event.content_hash, event.created_at);
}

export function approvalHistory(leadNumber: string): ApprovalEvent[] {
  return getDb().prepare("SELECT * FROM approval_events WHERE lead_number = ? ORDER BY id DESC")
    .all(leadNumber).map(row => plain<ApprovalEvent>(row));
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
  return { ...raw, reasons: JSON.parse(String(raw.reasons)), evidence: JSON.parse(String(raw.evidence)) } as Opportunity;
}

export function allOpportunities(): Record<string, Opportunity[]> {
  const result: Record<string, Opportunity[]> = {};
  for (const row of getDb().prepare("SELECT * FROM opportunities ORDER BY lead_number, fit DESC, id").all()) {
    const opp = asOpportunity(row);
    (result[opp.lead_number] ||= []).push(opp);
  }
  return result;
}

export function opportunitiesFor(leadNumber: string): Opportunity[] {
  return getDb().prepare("SELECT * FROM opportunities WHERE lead_number = ? ORDER BY fit DESC, id")
    .all(leadNumber).map(asOpportunity);
}

/** Researched prospects ranked by score. Rejected prospects are left out. */
export function rankedProspects(limit = 30): RankedProspect[] {
  const db = getDb();
  const rows = db.prepare(`
    SELECT p.lead_number, p.company, p.website, p.category, p.address, p.phone, p.review_count, p.review_rating,
           COALESCE(r.decision, 'PENDING') AS human_decision,
           EXISTS (SELECT 1 FROM proposals d WHERE d.lead_number = p.lead_number) AS has_proposal,
           s.score, s.breakdown, s.reasons, s.top_service, s.research_status, s.scored_at
    FROM prospect_scores s
    JOIN prospects p ON p.lead_number = s.lead_number
    LEFT JOIN reviews r ON r.lead_number = p.lead_number
    WHERE COALESCE(r.decision, 'PENDING') <> 'REJECTED'
    ORDER BY s.score DESC, p.company
    LIMIT ?`).all(limit) as Record<string, unknown>[];
  const opps = db.prepare("SELECT * FROM opportunities WHERE lead_number = ? ORDER BY fit DESC, id");
  return rows.map((row, index) => ({
    rank: index + 1,
    lead_number: String(row.lead_number), company: String(row.company), website: String(row.website),
    category: String(row.category), address: String(row.address), phone: String(row.phone),
    review_count: String(row.review_count), review_rating: String(row.review_rating),
    human_decision: String(row.human_decision), has_proposal: Boolean(row.has_proposal),
    score: Number(row.score), breakdown: JSON.parse(String(row.breakdown)), reasons: JSON.parse(String(row.reasons)),
    top_service: String(row.top_service), research_status: String(row.research_status), scored_at: String(row.scored_at),
    opportunities: opps.all(String(row.lead_number)).map(asOpportunity),
  }));
}

export type Coverage = { prospects: number; researched: number; unreadable: number; rejected: number };

/** researched = scored; unreadable = website could not be read yet (timeout or blocked), will be retried. */
export function researchCoverage(): Coverage {
  const row = getDb().prepare(`
    SELECT (SELECT COUNT(*) FROM prospects) AS prospects,
           (SELECT COUNT(*) FROM prospect_scores) AS researched,
           (SELECT COUNT(*) FROM research_results r WHERE json_type(r.data, '$.signals') IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM prospect_scores s WHERE s.lead_number = r.lead_number)) AS unreadable,
           (SELECT COUNT(*) FROM reviews WHERE decision = 'REJECTED') AS rejected`).get() as Coverage;
  return { ...row };
}

export type Service = { id: string; en: string; de: string; summary: string };
export function serviceCatalogue(): Service[] {
  return (JSON.parse(readFileSync(path.join(rootDir, "db", "services.json"), "utf8")) as { services: Service[] }).services;
}
