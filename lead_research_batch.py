"""Research many prospects in one run, politely and one at a time.

Picks prospects that were never researched with the Phase 3 engine (or whose research is
older than --stale-days), skips rejected prospects, and by default skips prospects that
already have a proposal draft (re-research would mark that draft's evidence as changed).

  .venv\\Scripts\\python lead_research_batch.py --limit 10          # website evidence + rules
  .venv\\Scripts\\python lead_research_batch.py --limit 10 --ai     # plus verified AI review

Progress is written to lead_data/research_jobs/latest.json for the dashboard.
Never contacts anyone; only reads public websites.
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

import lead_db
import lead_research_one
import research_engine

STATUS_DIR = lead_db.DATA / "research_jobs"


def write_status(path: Path, status: dict) -> None:
    """Best effort: a progress file must never stop the research.

    On Windows os.replace fails with "Access is denied" while another process (the worker
    copying progress to the dashboard) has the file open, so it is retried for a moment.
    """
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        fd, temp = tempfile.mkstemp(prefix=".job-", suffix=".tmp", dir=path.parent)
        with os.fdopen(fd, "w", encoding="utf-8") as stream:
            json.dump(status, stream, ensure_ascii=False, indent=2)
    except OSError as err:
        print(f"Could not write progress: {err}", file=sys.stderr, flush=True)
        return
    for attempt in range(50):
        try:
            os.replace(temp, path)
            return
        except PermissionError:
            time.sleep(0.1)
        except OSError as err:
            print(f"Could not write progress: {err}", file=sys.stderr, flush=True)
            break
    try:
        os.unlink(temp)
    except OSError:
        pass


def reconnect_if_broken(conn):
    """A dropped database connection (common with hosted Postgres on long runs) is reopened."""
    try:
        conn.execute("SELECT 1")
        return conn
    except Exception:
        try:
            conn.close()
        except Exception:
            pass
        return lead_db.connect()


def select(conn, limit: int, stale_days: int, include_drafts: bool, only: list[str]) -> list[dict]:
    rows = lead_db.list_prospects(conn)
    if only:
        wanted = set(only)
        return [r for r in rows if r["lead_number"] in wanted][:limit]
    cutoff = (datetime.now(timezone.utc) - timedelta(days=stale_days)).isoformat()
    drafts = {r[0] for r in conn.execute("SELECT lead_number FROM proposals")}
    now = datetime.now(timezone.utc)
    researched = {}
    for lead_number, data in conn.execute("SELECT lead_number, data FROM research_results"):
        parsed = json.loads(data)
        researched[lead_number] = (parsed.get("updated_at") or "", "signals" in parsed,
                                   str(parsed.get("evidence_status") or ""))
    picked = []
    for row in rows:
        number = row["lead_number"]
        if row["human_decision"] == "REJECTED" or (number in drafts and not include_drafts):
            continue
        when, phase3, status = researched.get(number, ("", False, ""))
        if phase3:
            retry = research_engine.retry_after_hours(status)
            due = cutoff if retry is None else (now - timedelta(hours=retry)).isoformat()
            if when >= due:
                continue
        picked.append(row)
    picked.sort(key=lambda r: (-(r.get("research_score") or 0), -int(float(r.get("review_count") or 0))))
    return picked[:limit]


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--limit", type=int, default=10)
    parser.add_argument("--ai", action="store_true")
    parser.add_argument("--stale-days", type=int, default=30)
    parser.add_argument("--include-drafts", action="store_true")
    parser.add_argument("--lead", action="append", default=[], help="Research only this lead (repeatable)")
    parser.add_argument("--status-file", type=Path, default=STATUS_DIR / "latest.json")
    parser.add_argument("--rescore", action="store_true",
                        help="Recompute every stored research with the current rules; no websites are visited")
    args = parser.parse_args(argv)
    if args.rescore:
        conn = lead_db.connect()
        try:
            numbers = [r[0] for r in conn.execute("SELECT lead_number FROM research_results")]
            done = sum(1 for n in numbers if lead_research_one.rescore(n, conn) is not None)
        finally:
            conn.close()
        print(f"Rescored {done} of {len(numbers)} researched prospects.")
        return 0
    if not 1 <= args.limit <= 600:
        raise SystemExit("--limit must be between 1 and 600")

    conn = lead_db.connect()
    status = {"status": "running", "ai": args.ai, "started_at": lead_db.now(), "finished_at": "",
              "total": 0, "done": 0, "current": "", "results": [], "errors": []}
    try:
        leads = select(conn, args.limit, args.stale_days, args.include_drafts, args.lead)
        status["total"] = len(leads)
        write_status(args.status_file, status)
        for lead in leads:
            status["current"] = lead["company"]
            write_status(args.status_file, status)
            try:
                result = lead_research_one.research(lead["lead_number"], args.ai, conn=conn)
                status["results"].append({"lead_number": lead["lead_number"], "company": lead["company"],
                                          "score": result["score"], "top_service": result["top_service"],
                                          "evidence_status": result["evidence_status"]})
                print(f"[{status['done'] + 1}/{len(leads)}] {lead['company']}: score {result['score'] if result['score'] is not None else 'n/a'} "
                      f"({result['evidence_status']}, {result['opportunities']} opportunities)", flush=True)
            except Exception as err:  # keep going; one bad website must not stop the run
                message = f"{type(err).__name__}: {str(err)[:120]}"
                status["errors"].append({"lead_number": lead["lead_number"], "company": lead["company"], "error": message})
                print(f"[{status['done'] + 1}/{len(leads)}] {lead['company']}: failed ({message})", flush=True)
                conn = reconnect_if_broken(conn)
            status["done"] += 1
            time.sleep(1)
        status.update(status="completed", current="", finished_at=lead_db.now())
    except BaseException as err:  # also Ctrl+C: never leave the run marked as running
        status.update(status="failed", finished_at=lead_db.now(), current="")
        status["errors"].append({"lead_number": "", "company": "", "error": f"{type(err).__name__}: {str(err)[:200]}"})
        raise
    finally:
        write_status(args.status_file, status)
        conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
