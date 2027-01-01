"""Lead Hunter database access for the Python workers.

Locally the database is SQLite at lead_data/lead_hunter.db (override with LEAD_HUNTER_DB).
When the dashboard is hosted on Supabase, the worker passes DATABASE_URL and
LEAD_HUNTER_PG_SCHEMA (the workspace's schema) and the same calls go to Postgres.
The schema is db/schema.sql, shared with the dashboard (app/lib/db.ts and app/lib/sql.ts).
"""
from __future__ import annotations

import json
import os
import re
import sqlite3
import unicodedata
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("LEAD_HUNTER_DATA") or ROOT / "lead_data")
SCHEMA = ROOT / "db" / "schema.sql"

DECISIONS = ("PENDING", "SHORTLIST", "NEEDS_RESEARCH", "REJECTED")

# Hosts that identify a platform, not a business. Kept in step with app/lib/identity.ts.
SHARED_HOSTS = (
    "mobile.de", "home.mobile.de", "facebook.com", "instagram.com",
    "google.com", "maps.google.com", "linktr.ee",
)


def db_path() -> Path:
    return Path(os.environ.get("LEAD_HUNTER_DB") or DATA / "lead_hunter.db")


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


class PgRow(dict):
    """A Postgres row that reads like sqlite3.Row: by column name or by position."""

    def __getitem__(self, key):
        if isinstance(key, int):
            return list(self.values())[key]
        return super().__getitem__(key)

    def __iter__(self):  # unpacking a row gives its values, as with sqlite3.Row
        return iter(list(self.values()))

    def keys(self):  # dict(row) still works
        return list(super().keys())


class PgConnection:
    """The small part of sqlite3.Connection the workers use, on top of psycopg."""

    def __init__(self, url: str, schema: str):
        import psycopg  # only needed in hosted mode (requirements.txt: psycopg[binary])

        if not re.fullmatch(r"ws_[a-z0-9_]+", schema):
            raise ValueError("Invalid LEAD_HUNTER_PG_SCHEMA")

        def row_factory(cursor):
            names = [c.name for c in cursor.description or []]
            return lambda values: PgRow(zip(names, values))

        self._conn = psycopg.connect(url, autocommit=True, row_factory=row_factory, prepare_threshold=None)
        # The dashboard creates the schema and its tables before queuing work.
        self._conn.execute(f'SET search_path TO "{schema}"')

    @staticmethod
    def _sql(sql: str) -> str | None:
        text = sql.strip()
        if text.upper().startswith("PRAGMA"):
            return None
        if text.upper() == "BEGIN IMMEDIATE":
            return "BEGIN"
        text = text.replace("%", "%%").replace("?", "%s")
        return text

    def execute(self, sql: str, params=()):
        query = self._sql(sql)
        if query is None:
            return self._conn.cursor()
        return self._conn.execute(query, tuple(params))

    def close(self) -> None:
        self._conn.close()


def connect(path: Path | str | None = None):
    url = os.environ.get("DATABASE_URL", "")
    if url.startswith(("postgres://", "postgresql://")) and not path:
        return PgConnection(url, os.environ.get("LEAD_HUNTER_PG_SCHEMA") or "ws_default")
    target = Path(path) if path else db_path()
    target.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(target, timeout=10, isolation_level=None)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode = WAL")
    conn.execute("PRAGMA busy_timeout = 10000")
    conn.executescript(SCHEMA.read_text(encoding="utf-8"))
    conn.execute("PRAGMA foreign_keys = ON")
    return conn


def normalize_name(value: str) -> str:
    text = unicodedata.normalize("NFKD", value or "")
    text = "".join(ch for ch in text if not unicodedata.combining(ch))
    return re.sub(r"[^a-z0-9]+", " ", text.lower()).strip()


# Kept in step with PLATFORMS in lead-hunter-dashboard/app/lib/site-kind.ts.
PLATFORM_HOSTS = (
    "kw.com", "kwrealty.com", "compass.com", "remax.com", "remax.de", "coldwellbanker.com", "coldwellbankerhomes.com",
    "century21.com", "century21.de", "exprealty.com", "sothebysrealty.com", "bhhs.com", "elliman.com", "corcoran.com",
    "weichert.com", "realtor.com", "zillow.com", "homes.com", "redfin.com", "trulia.com", "engelvoelkers.com", "evrealestate.com",
    "immobilienscout24.de", "immowelt.de", "lpt.com", "realbrokerage.com", "fathomrealty.com", "unitedrealestate.com",
    "howardhanna.com", "onesothebysrealty.com",
)


def domain_key(url: str) -> str:
    try:
        split = urlsplit((url or "").strip())
    except ValueError:
        return ""
    if split.scheme not in ("http", "https") or not split.hostname:
        return ""
    host = split.hostname.lower()
    if host.startswith("www."):
        host = host[4:]
    if any(host == item or host.endswith("." + item) for item in SHARED_HOSTS):
        return ""
    # Agents on one brokerage (kw.com, compass.com...) are different businesses: key on their own page.
    if any(host == item or host.endswith("." + item) for item in PLATFORM_HOSTS):
        parts = [p for p in split.path.lower().split("/") if p][:2]
        return f"{host}/{'/'.join(parts)}" if parts else ""
    return host


def phone_key(value: str) -> str:
    digits = re.sub(r"\D", "", value or "")
    if digits.startswith("0049"):
        digits = digits[2:]
    if digits.startswith("490"):  # "+49 (0)211 ..." written with the trunk zero
        digits = "49" + digits[3:]
    elif digits.startswith("0") and len(digits) >= 9:
        digits = "49" + digits[1:]
    return digits if len(digits) >= 9 else ""


def _row(row) -> dict | None:
    return dict(row) if row is not None else None


PROSPECT_VIEW = """
SELECT p.*, COALESCE(r.decision, 'PENDING') AS human_decision,
       COALESCE(r.notes, '') AS reviewer_notes
FROM prospects p LEFT JOIN reviews r ON r.lead_number = p.lead_number
"""


def get_prospect(conn: sqlite3.Connection, lead_number: str) -> dict | None:
    return _row(conn.execute(PROSPECT_VIEW + " WHERE p.lead_number = ?", (lead_number,)).fetchone())


def list_prospects(conn: sqlite3.Connection) -> list[dict]:
    return [dict(row) for row in conn.execute(PROSPECT_VIEW + " ORDER BY p.created_at, p.lead_number")]


def list_some_prospects(conn: sqlite3.Connection, lead_numbers: list[str]) -> list[dict]:
    """Only these prospects, in the usual order (the whole table is a large download on Supabase)."""
    rows: list[dict] = []
    wanted = list(dict.fromkeys(lead_numbers))
    for start in range(0, len(wanted), 200):
        part = wanted[start:start + 200]
        marks = ", ".join("?" for _ in part)
        rows += [dict(row) for row in conn.execute(PROSPECT_VIEW + f" WHERE p.lead_number IN ({marks})", part)]
    return sorted(rows, key=lambda row: (row["created_at"], row["lead_number"]))


def research_states(conn: sqlite3.Connection) -> dict[str, tuple[str, bool, str]]:
    """Per researched prospect: when, whether it has signals, and its status. Without the page texts."""
    if isinstance(conn, PgConnection):
        # Postgres refuses the zero character some websites contain, so it is swapped for a harmless one first.
        data = r"REPLACE(data, '\u0000', '\ufffd')::json"
        sql = (f"SELECT lead_number, {data}->>'updated_at' AS at, ({data}->'signals') IS NOT NULL AS signals, "
               f"{data}->>'evidence_status' AS status FROM research_results")
        return {row[0]: (row[1] or "", bool(row[2]), row[3] or "") for row in (tuple(r) for r in conn.execute(sql))}
    states = {}
    for lead_number, data in conn.execute("SELECT lead_number, data FROM research_results"):
        parsed = json.loads(data)
        states[lead_number] = (parsed.get("updated_at") or "", "signals" in parsed, str(parsed.get("evidence_status") or ""))
    return states


def upsert_research(conn: sqlite3.Connection, lead_number: str, data: dict) -> None:
    conn.execute(
        """
        INSERT INTO research_results (lead_number, data, ai_status, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT (lead_number) DO UPDATE SET
          data = excluded.data, ai_status = excluded.ai_status, updated_at = excluded.updated_at
        """,
        (lead_number, json.dumps(data, ensure_ascii=False), str(data.get("ai_status") or ""),
         str(data.get("updated_at") or now())),
    )


def save_research(conn: sqlite3.Connection, lead_number: str, data: dict, opportunities: list[dict],
                  score: dict | None) -> None:
    """Store one research run: the research record, its opportunities and the ranking score."""
    stamp = now()
    conn.execute("BEGIN IMMEDIATE")
    try:
        upsert_research(conn, lead_number, data)
        conn.execute("DELETE FROM opportunities WHERE lead_number = ?", (lead_number,))
        for opp in opportunities:
            conn.execute(
                "INSERT INTO opportunities (lead_number, service, fit, confidence, title, hypothesis, "
                "insight_question, reasons, evidence, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                (lead_number, opp["service"], int(opp["fit"]), opp["confidence"], opp["title"], opp["hypothesis"],
                 opp.get("insight_question", ""), json.dumps(opp.get("reasons", []), ensure_ascii=False),
                 json.dumps(opp.get("evidence", []), ensure_ascii=False), opp.get("source", "rules"), stamp),
            )
        if score is None:
            conn.execute("DELETE FROM prospect_scores WHERE lead_number = ?", (lead_number,))
        else:
            conn.execute(
                "INSERT INTO prospect_scores (lead_number, score, breakdown, reasons, top_service, research_status, "
                "scored_at) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (lead_number) DO UPDATE SET score = excluded.score, "
                "breakdown = excluded.breakdown, reasons = excluded.reasons, top_service = excluded.top_service, "
                "research_status = excluded.research_status, scored_at = excluded.scored_at",
                (lead_number, int(score["score"]), json.dumps(score["breakdown"]),
                 json.dumps(score["reasons"], ensure_ascii=False), score.get("top_service", ""),
                 str(data.get("evidence_status") or ""), stamp),
            )
        conn.execute("COMMIT")
    except Exception:
        conn.execute("ROLLBACK")
        raise


def get_research(conn: sqlite3.Connection, lead_number: str) -> dict | None:
    row = conn.execute("SELECT data FROM research_results WHERE lead_number = ?", (lead_number,)).fetchone()
    return json.loads(row["data"]) if row else None
