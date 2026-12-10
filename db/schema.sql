-- Lead Hunter SQLite schema (version 2: adds opportunities and prospect_scores).
-- Applied on every open by both the dashboard (app/lib/db.ts) and Python (lead_db.py).
-- Every statement must be idempotent. Future changes go in numbered migrations
-- keyed on schema_meta.schema_version.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_meta (key, value) VALUES ('schema_version', '2');
UPDATE schema_meta SET value = '2' WHERE key = 'schema_version' AND value < '2';

-- One row per business. lead_number is the stable id used across the app
-- ("1".."99999" for pipeline leads, "imp-<24 hex>" for discovery imports).
CREATE TABLE IF NOT EXISTS prospects (
  lead_number           TEXT PRIMARY KEY,
  company               TEXT NOT NULL,
  website               TEXT NOT NULL DEFAULT '',
  phone                 TEXT NOT NULL DEFAULT '',
  email                 TEXT NOT NULL DEFAULT '',
  emails                TEXT NOT NULL DEFAULT '',
  email_status          TEXT NOT NULL DEFAULT '',
  domain                TEXT NOT NULL DEFAULT '',   -- normalised host, for dedup
  phone_key             TEXT NOT NULL DEFAULT '',   -- normalised digits, for dedup
  category              TEXT NOT NULL DEFAULT '',
  address               TEXT NOT NULL DEFAULT '',
  google_maps           TEXT NOT NULL DEFAULT '',
  source_id             TEXT NOT NULL DEFAULT '',
  review_rating         TEXT NOT NULL DEFAULT '',
  review_count          TEXT NOT NULL DEFAULT '',
  data_source           TEXT NOT NULL DEFAULT '',
  discovery_source_url  TEXT NOT NULL DEFAULT '',
  discovery_job_id      TEXT NOT NULL DEFAULT '',
  origin                TEXT NOT NULL DEFAULT 'pipeline' CHECK (origin IN ('pipeline', 'imported')),
  -- Pipeline assessment (machine-generated, refreshed by imports; never human decisions)
  source_url            TEXT NOT NULL DEFAULT '',
  source_quote          TEXT NOT NULL DEFAULT '',
  fit_hypothesis        TEXT NOT NULL DEFAULT '',
  confidence            TEXT NOT NULL DEFAULT '',
  potential_opportunity TEXT NOT NULL DEFAULT '',
  discovery_question    TEXT NOT NULL DEFAULT '',
  proposal_draft        TEXT NOT NULL DEFAULT '',
  ai_status             TEXT NOT NULL DEFAULT 'not_analyzed',
  review_status         TEXT NOT NULL DEFAULT '',
  possible_duplicate_of TEXT NOT NULL DEFAULT '',
  contact_permission    TEXT NOT NULL DEFAULT 'NOT_ASSESSED_DO_NOT_SEND',
  research_score        INTEGER,                    -- rule-based score out of 90 (lead_qualify.py)
  priority              TEXT NOT NULL DEFAULT '',
  score_reasons         TEXT NOT NULL DEFAULT '',
  suggested_service     TEXT NOT NULL DEFAULT '',
  imported_at           TEXT NOT NULL DEFAULT '',
  created_at            TEXT NOT NULL,
  updated_at            TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS prospects_domain    ON prospects (domain)    WHERE domain <> '';
CREATE INDEX IF NOT EXISTS prospects_phone_key ON prospects (phone_key) WHERE phone_key <> '';
CREATE INDEX IF NOT EXISTS prospects_source_id ON prospects (source_id) WHERE source_id <> '';

-- Current human review decision. No row means PENDING.
CREATE TABLE IF NOT EXISTS reviews (
  lead_number TEXT PRIMARY KEY REFERENCES prospects (lead_number) ON DELETE CASCADE,
  decision    TEXT NOT NULL CHECK (decision IN ('PENDING', 'SHORTLIST', 'NEEDS_RESEARCH', 'REJECTED')),
  notes       TEXT NOT NULL DEFAULT '',
  reviewer    TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL
);

-- Append-only history of every review change.
CREATE TABLE IF NOT EXISTS review_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_number TEXT NOT NULL REFERENCES prospects (lead_number) ON DELETE CASCADE,
  decision    TEXT NOT NULL,
  notes       TEXT NOT NULL DEFAULT '',
  reviewer    TEXT NOT NULL DEFAULT '',
  source      TEXT NOT NULL DEFAULT 'dashboard',  -- dashboard | legacy_import
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS review_events_lead ON review_events (lead_number, id);

-- Latest website research per prospect (the JSON written by lead_research_one.py).
CREATE TABLE IF NOT EXISTS research_results (
  lead_number TEXT PRIMARY KEY REFERENCES prospects (lead_number) ON DELETE CASCADE,
  data        TEXT NOT NULL,               -- JSON object
  ai_status   TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL
);

-- One proposal per prospect. APPROVED means a human approved this exact text for
-- outreach; approved_hash pins the content. Any later edit drops it back to DRAFT.
-- Nothing in Lead Hunter sends a message unless status = 'APPROVED' and the
-- current content hash equals approved_hash.
CREATE TABLE IF NOT EXISTS proposals (
  lead_number    TEXT PRIMARY KEY REFERENCES prospects (lead_number) ON DELETE CASCADE,
  company        TEXT NOT NULL,
  status         TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED')),
  service_id     TEXT NOT NULL,
  language       TEXT NOT NULL CHECK (language IN ('en', 'de')),
  price_eur      TEXT NOT NULL DEFAULT '',
  title          TEXT NOT NULL,
  body           TEXT NOT NULL,
  reviewer_notes TEXT NOT NULL DEFAULT '',
  source_url     TEXT NOT NULL DEFAULT '',
  source_quote   TEXT NOT NULL DEFAULT '',
  evidence_hash  TEXT NOT NULL,
  approved_hash  TEXT NOT NULL DEFAULT '',
  approved_by    TEXT NOT NULL DEFAULT '',
  approved_at    TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);

-- Append-only audit trail for outreach approval.
CREATE TABLE IF NOT EXISTS approval_events (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_number  TEXT NOT NULL REFERENCES prospects (lead_number) ON DELETE CASCADE,
  action       TEXT NOT NULL CHECK (action IN ('APPROVED', 'REVOKED', 'INVALIDATED')),
  actor        TEXT NOT NULL DEFAULT '',
  reason       TEXT NOT NULL DEFAULT '',
  content_hash TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS approval_events_lead ON approval_events (lead_number, id);

-- Phase 3: opportunities found for a prospect by the latest research run
-- (rules over website signals, optionally sharpened by a verified AI review).
CREATE TABLE IF NOT EXISTS opportunities (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_number      TEXT NOT NULL REFERENCES prospects (lead_number) ON DELETE CASCADE,
  service          TEXT NOT NULL,             -- id from db/services.json
  fit              INTEGER NOT NULL,          -- 0-100
  confidence       TEXT NOT NULL CHECK (confidence IN ('high', 'medium', 'low')),
  title            TEXT NOT NULL,
  hypothesis       TEXT NOT NULL,
  insight_question TEXT NOT NULL DEFAULT '',
  reasons          TEXT NOT NULL,             -- JSON array of strings
  evidence         TEXT NOT NULL,             -- JSON array of {signal, label, url, quote?, detail?}
  source           TEXT NOT NULL CHECK (source IN ('rules', 'ai', 'rules+ai')),
  created_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS opportunities_lead ON opportunities (lead_number, fit DESC);

-- Phase 3: one ranking score per researched prospect (0-100) with its breakdown.
CREATE TABLE IF NOT EXISTS prospect_scores (
  lead_number     TEXT PRIMARY KEY REFERENCES prospects (lead_number) ON DELETE CASCADE,
  score           INTEGER NOT NULL,
  breakdown       TEXT NOT NULL,              -- JSON {fit, evidence, activity, reachability}
  reasons         TEXT NOT NULL,              -- JSON array of strings
  top_service     TEXT NOT NULL DEFAULT '',
  research_status TEXT NOT NULL DEFAULT '',
  scored_at       TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS prospect_scores_rank ON prospect_scores (score DESC);

-- Record of each legacy CSV/JSON import run.
CREATE TABLE IF NOT EXISTS legacy_imports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  ran_at      TEXT NOT NULL,
  summary     TEXT NOT NULL                 -- JSON counts
);
