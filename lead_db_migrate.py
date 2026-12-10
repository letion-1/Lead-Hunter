"""Import Lead Hunter's legacy CSV/JSON files into SQLite.

Safe to run more than once:
  * Prospect fields produced by the pipeline are refreshed from the CSVs.
  * Human data already in the database (reviews, proposals, approvals) is never
    overwritten by older file data. A legacy review only wins if it is newer.
  * The legacy files are read, never changed.

Usage (from the repo root):
  .venv\\Scripts\\python lead_db_migrate.py            # import
  .venv\\Scripts\\python lead_db_migrate.py --dry-run  # report only, change nothing

Run it again after the batch pipeline (lead_review_queue.py) rewrites the queue CSV.
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import sqlite3
import sys
from pathlib import Path

import lead_db

PIPELINE_CSV = "intrigue_review_queue.csv"
IMPORTED_CSV = "intrigue_imported_leads.csv"
QUALIFIED_CSV = "intrigue_leads_qualified.csv"
DECISIONS_JSON = "intrigue_review_decisions.json"

TEXT_FIELDS = (
    "company", "website", "phone", "email", "emails", "email_status", "category", "address",
    "google_maps", "source_id", "review_rating", "review_count", "data_source",
    "discovery_source_url", "discovery_job_id", "source_url", "source_quote", "fit_hypothesis",
    "confidence", "potential_opportunity", "discovery_question", "proposal_draft", "ai_status",
    "review_status", "possible_duplicate_of", "contact_permission", "imported_at",
)
SCORE_FIELDS = ("priority", "score_reasons", "suggested_service")
LISTING_FIELDS = ("category", "address", "review_count", "review_rating", "google_maps", "source_id")


def read_csv(path: Path) -> list[dict[str, str]]:
    if not path.exists():
        return []
    with path.open("r", encoding="utf-8-sig", newline="") as stream:
        return [dict(row) for row in csv.DictReader(stream)]


def read_json(path: Path):
    if not path.exists():
        return None
    with path.open("r", encoding="utf-8") as stream:
        return json.load(stream)


def legacy_review_key(lead: dict[str, str]) -> str:
    """Same identity hash as the old review-store.ts reviewKey()."""
    identity = "\n".join((lead.get(k) or "").strip().lower() for k in ("company", "website", "phone"))
    return hashlib.sha256(identity.encode("utf-8")).hexdigest()


def legacy_file_key(lead_number: str) -> str:
    """Same file id as research_results/ and proposal_drafts/ (sha256(lead_number)[:24])."""
    return hashlib.sha256(lead_number.encode("utf-8")).hexdigest()[:24]


def score_index(rows: list[dict[str, str]]) -> dict[str, dict[str, str]]:
    index: dict[str, dict[str, str]] = {}
    for row in rows:
        name = lead_db.normalize_name(row.get("company", ""))
        if name:
            index.setdefault(name + "|" + lead_db.domain_key(row.get("website", "")), row)
            index.setdefault(name, row)
    return index


def to_int(value: str | None) -> int | None:
    try:
        return int(float(value)) if value not in (None, "") else None
    except ValueError:
        return None


def upsert_prospect(conn: sqlite3.Connection, lead: dict[str, str], origin: str,
                    scores: dict[str, dict[str, str]], stamp: str) -> str:
    number = (lead.get("lead_number") or "").strip()
    name = lead_db.normalize_name(lead.get("company", ""))
    score = scores.get(name + "|" + lead_db.domain_key(lead.get("website", ""))) or scores.get(name) or {}
    values = {field: (lead.get(field) or "").strip() for field in TEXT_FIELDS}
    values["ai_status"] = values["ai_status"] or "not_analyzed"
    values["contact_permission"] = values["contact_permission"] or "NOT_ASSESSED_DO_NOT_SEND"
    values.update({field: (score.get(field) or "").strip() for field in SCORE_FIELDS})
    # The queue CSV lacks listing data; take it from the qualified CSV when missing.
    for field in LISTING_FIELDS:
        if not values[field]:
            values[field] = (score.get(field) or "").strip()
    values.update({
        "lead_number": number,
        "origin": origin,
        "domain": lead_db.domain_key(values["website"]),
        "phone_key": lead_db.phone_key(values["phone"]),
        "research_score": to_int(score.get("research_score")),
        "created_at": values["imported_at"] or stamp,
        "updated_at": stamp,
    })
    existed = conn.execute("SELECT 1 FROM prospects WHERE lead_number = ?", (number,)).fetchone()
    columns = list(values)
    updates = ", ".join(f"{c} = excluded.{c}" for c in columns if c not in ("lead_number", "created_at"))
    conn.execute(
        f"INSERT INTO prospects ({', '.join(columns)}) VALUES ({', '.join('?' for _ in columns)}) "
        f"ON CONFLICT (lead_number) DO UPDATE SET {updates}",
        [values[c] for c in columns],
    )
    return "updated" if existed else "inserted"


def import_review(conn: sqlite3.Connection, number: str, decision: str, notes: str,
                  updated_at: str, stamp: str) -> bool:
    if decision not in lead_db.DECISIONS:
        return False
    current = conn.execute("SELECT decision, notes, updated_at FROM reviews WHERE lead_number = ?",
                           (number,)).fetchone()
    when = updated_at or stamp
    if current and (current["updated_at"] >= when or
                    (current["decision"], current["notes"]) == (decision, notes)):
        return False
    conn.execute(
        "INSERT INTO reviews (lead_number, decision, notes, reviewer, updated_at) VALUES (?, ?, ?, ?, ?) "
        "ON CONFLICT (lead_number) DO UPDATE SET decision = excluded.decision, notes = excluded.notes, "
        "reviewer = excluded.reviewer, updated_at = excluded.updated_at",
        (number, decision, notes, "legacy import", when),
    )
    conn.execute(
        "INSERT INTO review_events (lead_number, decision, notes, reviewer, source, created_at) "
        "VALUES (?, ?, ?, ?, 'legacy_import', ?)",
        (number, decision, notes, "legacy import", when),
    )
    return True


def import_research(conn: sqlite3.Connection, number: str, data_dir: Path) -> bool:
    data = read_json(data_dir / "research_results" / f"{legacy_file_key(number)}.json")
    if not isinstance(data, dict):
        return False
    current = conn.execute("SELECT updated_at FROM research_results WHERE lead_number = ?", (number,)).fetchone()
    if current and current["updated_at"] >= str(data.get("updated_at") or ""):
        return False
    lead_db.upsert_research(conn, number, data)
    return True


def import_proposal(conn: sqlite3.Connection, number: str, data_dir: Path) -> bool:
    data = read_json(data_dir / "proposal_drafts" / f"{legacy_file_key(number)}.json")
    if not isinstance(data, dict) or data.get("lead_number") != number:
        return False
    if conn.execute("SELECT 1 FROM proposals WHERE lead_number = ?", (number,)).fetchone():
        return False  # The database copy is authoritative once it exists.
    conn.execute(
        "INSERT INTO proposals (lead_number, company, status, service_id, language, price_eur, title, body, "
        "reviewer_notes, source_url, source_quote, evidence_hash, created_at, updated_at) "
        "VALUES (?, ?, 'DRAFT', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        tuple(str(data.get(k) or "") for k in (
            "lead_number", "company", "service_id", "language", "price_eur", "title", "body",
            "reviewer_notes", "source_url", "source_quote", "evidence_hash", "created_at", "updated_at")),
    )
    return True


def migrate(conn: sqlite3.Connection, data_dir: Path) -> dict:
    stamp = lead_db.now()
    summary = {"prospects_inserted": 0, "prospects_updated": 0, "prospects_skipped": 0,
               "reviews_imported": 0, "orphan_review_keys": [], "research_imported": 0,
               "proposals_imported": 0}
    scores = score_index(read_csv(data_dir / QUALIFIED_CSV))
    decisions = read_json(data_dir / DECISIONS_JSON) or {}
    leads: list[tuple[dict[str, str], str]] = (
        [(row, "pipeline") for row in read_csv(data_dir / PIPELINE_CSV)] +
        [(row, "imported") for row in read_csv(data_dir / IMPORTED_CSV)]
    )
    matched_keys: set[str] = set()
    seen: set[str] = set()
    for lead, origin in leads:
        number = (lead.get("lead_number") or "").strip()
        if not number or not (lead.get("company") or "").strip() or number in seen:
            summary["prospects_skipped"] += 1
            continue
        seen.add(number)
        summary["prospects_" + upsert_prospect(conn, lead, origin, scores, stamp)] += 1

        key = legacy_review_key(lead)
        saved = decisions.get(key) if isinstance(decisions, dict) else None
        if isinstance(saved, dict):
            matched_keys.add(key)
            if import_review(conn, number, str(saved.get("decision") or ""), str(saved.get("notes") or ""),
                             str(saved.get("updated_at") or ""), stamp):
                summary["reviews_imported"] += 1
        elif (lead.get("human_decision") or "PENDING") != "PENDING":
            if import_review(conn, number, lead["human_decision"], (lead.get("reviewer_notes") or "").strip(),
                             "", stamp):
                summary["reviews_imported"] += 1

        summary["research_imported"] += import_research(conn, number, data_dir)
        summary["proposals_imported"] += import_proposal(conn, number, data_dir)

    summary["orphan_review_keys"] = sorted(set(decisions) - matched_keys) if isinstance(decisions, dict) else []
    conn.execute("INSERT INTO legacy_imports (ran_at, summary) VALUES (?, ?)", (stamp, json.dumps(summary)))
    return summary


def backup(target: Path) -> Path | None:
    if not target.exists():
        return None
    folder = target.parent / "db_backups"
    folder.mkdir(exist_ok=True)
    copy = folder / f"lead_hunter_{lead_db.now().replace(':', '').replace('.', '')}.db"
    with sqlite3.connect(target) as source, sqlite3.connect(copy) as dest:
        source.backup(dest)
    return copy


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--dry-run", action="store_true", help="Report what would change, write nothing")
    parser.add_argument("--data-dir", type=Path, default=lead_db.DATA)
    parser.add_argument("--db", type=Path, default=None)
    args = parser.parse_args(argv)
    target = args.db or lead_db.db_path()
    if args.dry_run:
        conn = lead_db.connect(":memory:") if not target.exists() else lead_db.connect(target)
    else:
        saved = backup(target)
        if saved:
            print(f"Backed up existing database to {saved}")
        conn = lead_db.connect(target)
    try:
        conn.execute("BEGIN IMMEDIATE")
        summary = migrate(conn, args.data_dir)
        conn.execute("ROLLBACK" if args.dry_run else "COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise
    finally:
        conn.close()
    print(json.dumps({"dry_run": args.dry_run, "database": str(target), **summary}, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
