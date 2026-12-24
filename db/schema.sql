-- Lead Hunter SQLite schema (version 2: adds opportunities and prospect_scores).
-- Applied on every open by both the dashboard (app/lib/db.ts) and Python (lead_db.py).
-- Every statement must be idempotent. Future changes go in numbered migrations
-- keyed on schema_meta.schema_version.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS schema_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
INSERT OR IGNORE INTO schema_meta (key, value) VALUES ('schema_version', '15');
UPDATE schema_meta SET value = '15' WHERE key = 'schema_version' AND CAST(value AS INTEGER) < 15;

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

-- Phase 5: people and companies who must never be emailed (opt-outs, complaints, manual).
-- value is a lower-case email address or a bare domain such as example.de.
CREATE TABLE IF NOT EXISTS do_not_contact (
  value       TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('email', 'domain')),
  reason      TEXT NOT NULL DEFAULT '',
  lead_number TEXT NOT NULL DEFAULT '',
  added_by    TEXT NOT NULL DEFAULT '',
  added_at    TEXT NOT NULL
);

-- Phase 5: every send attempt, including test-mode sends and blocked attempts.
CREATE TABLE IF NOT EXISTS send_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_number   TEXT NOT NULL,
  to_email      TEXT NOT NULL,
  subject       TEXT NOT NULL,
  content_hash  TEXT NOT NULL,            -- the approved content that was sent
  mode          TEXT NOT NULL CHECK (mode IN ('live', 'test')),
  status        TEXT NOT NULL CHECK (status IN ('sent', 'failed', 'blocked')),
  detail        TEXT NOT NULL DEFAULT '',
  actor         TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  step          INTEGER NOT NULL DEFAULT 0    -- 0 = first email, 1 and 2 = follow-ups (added in schema 4)
);
CREATE INDEX IF NOT EXISTS send_log_lead ON send_log (lead_number, created_at);

-- Phase 6: follow-up drafts (step 1 and 2), approved and sent like first emails.
CREATE TABLE IF NOT EXISTS follow_ups (
  lead_number   TEXT NOT NULL REFERENCES prospects (lead_number) ON DELETE CASCADE,
  step          INTEGER NOT NULL CHECK (step IN (1, 2)),
  language      TEXT NOT NULL CHECK (language IN ('en', 'de')),
  title         TEXT NOT NULL,
  body          TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED')),
  approved_hash TEXT NOT NULL DEFAULT '',
  approved_by   TEXT NOT NULL DEFAULT '',
  approved_at   TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL,
  PRIMARY KEY (lead_number, step)
);

-- Phase 6: replies, opt-outs and bounces, read from Outlook or logged by hand.
CREATE TABLE IF NOT EXISTS replies (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_number  TEXT NOT NULL,
  kind         TEXT NOT NULL CHECK (kind IN ('reply', 'opt_out', 'bounce', 'auto_reply')),
  outcome      TEXT NOT NULL DEFAULT '' CHECK (outcome IN ('', 'interested', 'not_interested', 'other')),
  from_email   TEXT NOT NULL DEFAULT '',
  subject      TEXT NOT NULL DEFAULT '',
  snippet      TEXT NOT NULL DEFAULT '',
  received_at  TEXT NOT NULL,
  source       TEXT NOT NULL CHECK (source IN ('outlook', 'manual')),
  message_id   TEXT UNIQUE,                 -- Outlook message id; NULL for manual entries
  actor        TEXT NOT NULL DEFAULT '',
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS replies_lead ON replies (lead_number, received_at);

-- Schema 7: where each contacted prospect stands in the sales pipeline, when a person
-- set it by hand. No row means it follows the emails and replies automatically
-- (contacted, replied, interested). A stage from interested on stops follow-ups.
CREATE TABLE IF NOT EXISTS deals (
  lead_number TEXT PRIMARY KEY REFERENCES prospects (lead_number) ON DELETE CASCADE,
  stage       TEXT NOT NULL CHECK (stage IN ('contacted', 'replied', 'interested', 'call_booked', 'won', 'lost')),
  note        TEXT NOT NULL DEFAULT '',
  actor       TEXT NOT NULL DEFAULT '',
  updated_at  TEXT NOT NULL
);

-- Phase 7: social media posts. One row per platform; each is approved and published
-- by a person, once. media_path is relative to lead_data/social/.
CREATE TABLE IF NOT EXISTS social_posts (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  batch         TEXT NOT NULL,                -- posts created together from one idea share a batch id
  platform      TEXT NOT NULL CHECK (platform IN ('youtube', 'x', 'linkedin', 'instagram', 'facebook', 'tiktok')),
  language      TEXT NOT NULL CHECK (language IN ('en', 'de')),
  topic         TEXT NOT NULL,
  service       TEXT NOT NULL DEFAULT '',
  title         TEXT NOT NULL DEFAULT '',     -- YouTube title; unused elsewhere
  text          TEXT NOT NULL,
  media_kind    TEXT NOT NULL DEFAULT 'none' CHECK (media_kind IN ('none', 'image', 'video')),
  media_path    TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'PUBLISHED')),
  approved_hash TEXT NOT NULL DEFAULT '',
  approved_by   TEXT NOT NULL DEFAULT '',
  approved_at   TEXT NOT NULL DEFAULT '',
  published_at  TEXT NOT NULL DEFAULT '',
  remote_id     TEXT NOT NULL DEFAULT '',
  remote_url    TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS social_posts_batch ON social_posts (batch, platform);

-- Phase 7: every approval, publish and failure, append-only.
CREATE TABLE IF NOT EXISTS social_events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  post_id    INTEGER NOT NULL,
  action     TEXT NOT NULL CHECK (action IN ('APPROVED', 'REVOKED', 'INVALIDATED', 'PUBLISHED', 'FAILED')),
  actor      TEXT NOT NULL DEFAULT '',
  detail     TEXT NOT NULL DEFAULT '',
  content_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS social_events_post ON social_events (post_id, id);

-- Phase 9: this workspace's own settings (sender name, API keys, platform keys...).
-- They override the server's .env.local for this workspace only. Secret values are
-- encrypted with LEAD_HUNTER_SECRET_KEY when it is set (required in hosted mode).
CREATE TABLE IF NOT EXISTS workspace_settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

-- Small files of this workspace when it runs on Postgres (job status, discovery
-- results, sign-in tokens), so the dashboard can read them without a disk.
CREATE TABLE IF NOT EXISTS workspace_files (
  path       TEXT PRIMARY KEY,
  content    TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Schema 8: businesses a person deleted from Prospects. Only what is needed to recognise
-- them again, so a later search does not add them back.
CREATE TABLE IF NOT EXISTS removed_leads (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  company     TEXT NOT NULL,
  source_id   TEXT NOT NULL DEFAULT '',
  domain      TEXT NOT NULL DEFAULT '',
  phone       TEXT NOT NULL DEFAULT '',
  actor       TEXT NOT NULL DEFAULT '',
  removed_at  TEXT NOT NULL
);

-- Schema 9: replies a person deleted on Replies & pipeline. The Outlook message id is kept
-- so the next inbox check does not add the same message back.
CREATE TABLE IF NOT EXISTS dismissed_replies (
  message_id  TEXT PRIMARY KEY,
  actor       TEXT NOT NULL DEFAULT '',
  removed_at  TEXT NOT NULL
);

-- Schema 9: ad campaigns. Built from a website, competitors' running ads (Meta Ad
-- Library) and AI copy and pictures; a person approves the exact plan, Lead Hunter
-- creates it in Meta Ads paused, and only a second click launches it.
-- research and plan are JSON (see app/ads-store.ts); pictures live in media ads/<batch>/.
CREATE TABLE IF NOT EXISTS ad_campaigns (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  batch         TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'BUILDING' CHECK (status IN ('BUILDING', 'FAILED', 'DRAFT', 'APPROVED', 'IN_META', 'LIVE', 'PAUSED')),
  step          TEXT NOT NULL DEFAULT '',
  website       TEXT NOT NULL DEFAULT '',
  brief         TEXT NOT NULL DEFAULT '',
  country       TEXT NOT NULL DEFAULT 'DE',
  language      TEXT NOT NULL DEFAULT 'de' CHECK (language IN ('en', 'de')),
  research      TEXT NOT NULL DEFAULT '{}',
  plan          TEXT NOT NULL DEFAULT '{}',
  error         TEXT NOT NULL DEFAULT '',
  approved_hash TEXT NOT NULL DEFAULT '',
  approved_by   TEXT NOT NULL DEFAULT '',
  approved_at   TEXT NOT NULL DEFAULT '',
  meta          TEXT NOT NULL DEFAULT '{}',   -- ids Meta gave the campaign, ad set, pictures and ads
  launched_at   TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);

-- Schema 9: every approval, Meta step, launch, pause and failure, append-only.
CREATE TABLE IF NOT EXISTS ad_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  campaign_id INTEGER NOT NULL,
  action      TEXT NOT NULL CHECK (action IN ('APPROVED', 'REVOKED', 'INVALIDATED', 'CREATED_IN_META', 'LAUNCHED', 'PAUSED', 'FAILED')),
  actor       TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '',
  content_hash TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ad_events_campaign ON ad_events (campaign_id, id);

-- Schema 10: Video studio projects. A project is one video (an ad or a social clip) made
-- of shots: each shot gets a still picture (image model), which is then animated (video
-- model, e.g. Seedance 2.5); the clips are joined, captioned, given music and optionally
-- upscaled. settings, shots and finish are JSON (see app/video-store.ts); files live in
-- media video/<batch>/. Nothing is generated without a person confirming its price.
CREATE TABLE IF NOT EXISTS video_projects (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  batch       TEXT NOT NULL,
  title       TEXT NOT NULL DEFAULT '',
  brief       TEXT NOT NULL DEFAULT '',
  source      TEXT NOT NULL DEFAULT '',     -- '' or 'ad:<campaign id>:<ad id>' when made from an ad
  settings    TEXT NOT NULL DEFAULT '{}',
  shots       TEXT NOT NULL DEFAULT '[]',
  finish      TEXT NOT NULL DEFAULT '{}',
  spent_usd   REAL NOT NULL DEFAULT 0,      -- what OpenRouter charged so far
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL
);

-- Schema 10: every confirmed spend, finished step and failure, append-only.
CREATE TABLE IF NOT EXISTS video_events (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id  INTEGER NOT NULL,
  action      TEXT NOT NULL CHECK (action IN ('CONFIRMED', 'DONE', 'FAILED')),
  actor       TEXT NOT NULL DEFAULT '',
  detail      TEXT NOT NULL DEFAULT '',
  cost_usd    REAL NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS video_events_project ON video_events (project_id, id);

-- Schema 10: approved first emails a person sent in one go ("Send selected"). They go out
-- one at a time, a little apart, within the daily limit; the rest wait for the next day.
-- Every send still passes all the checks in send-store.ts and is written to send_log.
CREATE TABLE IF NOT EXISTS send_queue (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_number   TEXT NOT NULL,
  to_email      TEXT NOT NULL,
  content_hash  TEXT NOT NULL,              -- the approved text the person chose to send
  status        TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sending', 'sent', 'failed', 'blocked', 'cancelled')),
  not_before    TEXT NOT NULL,              -- earliest time to send (ISO)
  detail        TEXT NOT NULL DEFAULT '',
  actor         TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS send_queue_due ON send_queue (status, not_before);

-- Schema 11: Websites service. The latest phone speed check of a prospect's website
-- (Google PageSpeed Insights, mobile, or a basic timed load when no key is set).
-- Read-only facts about the public site; nothing here contacts the business.
CREATE TABLE IF NOT EXISTS website_checks (
  lead_number   TEXT PRIMARY KEY REFERENCES prospects (lead_number) ON DELETE CASCADE,
  website       TEXT NOT NULL DEFAULT '',     -- the address that was checked
  method        TEXT NOT NULL CHECK (method IN ('pagespeed', 'basic')),
  status        TEXT NOT NULL CHECK (status IN ('ok', 'failed')),
  mobile_score  INTEGER,                      -- 0-100 PageSpeed performance score (pagespeed only)
  load_seconds  REAL,                         -- seconds until the main content shows (or the page loaded)
  detail        TEXT NOT NULL DEFAULT '',
  checked_at    TEXT NOT NULL
);

-- Schema 12: Websites service, Phase 2. One demo website per business, written by AI (or a
-- template) from its public Google listing. It is only shown at its public link once a
-- person approved this exact content (approved_hash); any change drops it back to DRAFT.
-- content is JSON (see app/lib/demo-site.ts). views counts visits to the public link.
CREATE TABLE IF NOT EXISTS demo_sites (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_number    TEXT NOT NULL REFERENCES prospects (lead_number) ON DELETE CASCADE,
  slug           TEXT NOT NULL UNIQUE,
  status         TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED')),
  language       TEXT NOT NULL DEFAULT 'de' CHECK (language IN ('en', 'de')),
  content        TEXT NOT NULL DEFAULT '{}',
  source         TEXT NOT NULL DEFAULT 'template' CHECK (source IN ('ai', 'template')),
  note           TEXT NOT NULL DEFAULT '',
  approved_hash  TEXT NOT NULL DEFAULT '',
  approved_by    TEXT NOT NULL DEFAULT '',
  approved_at    TEXT NOT NULL DEFAULT '',
  views          INTEGER NOT NULL DEFAULT 0,
  last_viewed_at TEXT NOT NULL DEFAULT '',
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS demo_sites_lead ON demo_sites (lead_number);

-- Schema 13: Websites service, Phase 3. "Make this website mine" answers that business
-- owners send from a published demo website. Each one also lands on Replies & pipeline as
-- an Interested reply. Nothing is sent back automatically.
CREATE TABLE IF NOT EXISTS demo_requests (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_number  TEXT NOT NULL REFERENCES prospects (lead_number) ON DELETE CASCADE,
  slug         TEXT NOT NULL,
  name         TEXT NOT NULL DEFAULT '',
  email        TEXT NOT NULL,
  phone        TEXT NOT NULL DEFAULT '',
  package      TEXT NOT NULL DEFAULT '',     -- small | medium | large | unsure
  care         TEXT NOT NULL DEFAULT '',     -- yes | no | unsure (monthly care plan)
  changes      TEXT NOT NULL DEFAULT '',
  status       TEXT NOT NULL DEFAULT 'new' CHECK (status IN ('new', 'seen')),
  sender_key   TEXT NOT NULL DEFAULT '',     -- hashed visitor address, only to slow down spam
  created_at   TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS demo_requests_lead ON demo_requests (lead_number, created_at);

-- Schema 14: Websites service, Phase 4. Proposals and invoices for website clients.
-- data is JSON (customer, line items, care plan, notes; see app/client-docs.ts). A person
-- approves the exact content (approved_hash) before it can be sent or opened at its public
-- link (/p/<workspace>/<token>). Invoices get their number when approved. Any edit after
-- approval drops it back to DRAFT. Nothing is sent without a person clicking Send.
CREATE TABLE IF NOT EXISTS client_docs (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_number   TEXT NOT NULL REFERENCES prospects (lead_number) ON DELETE CASCADE,
  kind          TEXT NOT NULL CHECK (kind IN ('proposal', 'invoice')),
  number        TEXT NOT NULL DEFAULT '',
  status        TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT', 'APPROVED', 'SENT', 'ACCEPTED', 'PAID', 'VOID')),
  language      TEXT NOT NULL DEFAULT 'de' CHECK (language IN ('en', 'de')),
  data          TEXT NOT NULL DEFAULT '{}',
  token         TEXT NOT NULL UNIQUE,
  source        TEXT NOT NULL DEFAULT '',     -- '', 'proposal:<id>' or 'care:<YYYY-MM>'
  approved_hash TEXT NOT NULL DEFAULT '',
  approved_by   TEXT NOT NULL DEFAULT '',
  approved_at   TEXT NOT NULL DEFAULT '',
  sent_to       TEXT NOT NULL DEFAULT '',
  sent_at       TEXT NOT NULL DEFAULT '',
  accepted_at   TEXT NOT NULL DEFAULT '',
  accepted_by   TEXT NOT NULL DEFAULT '',
  paid_at       TEXT NOT NULL DEFAULT '',
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS client_docs_lead ON client_docs (lead_number, kind);

-- Schema 14: monthly care plans (hosting, updates, small changes) of website clients.
-- Each month Lead Hunter drafts that month's invoice; a person approves and sends it.
CREATE TABLE IF NOT EXISTS care_plans (
  lead_number    TEXT PRIMARY KEY REFERENCES prospects (lead_number) ON DELETE CASCADE,
  label          TEXT NOT NULL DEFAULT '',
  monthly        REAL NOT NULL DEFAULT 0,
  currency       TEXT NOT NULL DEFAULT 'EUR',
  active         INTEGER NOT NULL DEFAULT 1,
  started_at     TEXT NOT NULL,
  last_invoiced  TEXT NOT NULL DEFAULT '',     -- YYYY-MM of the last drafted care invoice
  updated_at     TEXT NOT NULL
);

-- Schema 15: Video studio gallery. Every picture, clip and finished video the studio made,
-- kept when a newer one replaces it in its shot or its project is deleted. details is JSON
-- (settings, reference photos, sound; see app/video-gallery.ts), so it can be made again.
CREATE TABLE IF NOT EXISTS video_assets (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id    INTEGER NOT NULL,             -- the project may be gone
  project_title TEXT NOT NULL DEFAULT '',
  shot_id       TEXT NOT NULL DEFAULT '',
  shot_number   INTEGER NOT NULL DEFAULT 0,
  kind          TEXT NOT NULL CHECK (kind IN ('picture', 'clip', 'video')),
  file          TEXT NOT NULL UNIQUE,
  prompt        TEXT NOT NULL DEFAULT '',
  details       TEXT NOT NULL DEFAULT '{}',
  cost_usd      REAL NOT NULL DEFAULT 0,
  exact         INTEGER NOT NULL DEFAULT 1,   -- 0: added later from its project, whose settings may have changed since
  created_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS video_assets_created ON video_assets (created_at, id);
