#!/usr/bin/env python3
"""Safely enrich a Discovery CSV after Google Maps business discovery completes.

Reuses the existing, tested public-website contact scanner. This script only
changes the one job's leads.csv and creates a job-local email_sources.csv.
It NEVER modifies original data, imported leads, research, or contact records.
"""
from __future__ import annotations

import csv
import os
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor, as_completed, TimeoutError as FuturesTimeout
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import agent_sites
from intrigue_email_enrichment import host_key, scan  # existing SSRF-safe scanner; website only

MAX_LEADS = 200
# A whole lookup never runs longer than this. A website that keeps a connection open
# without answering used to hold the search forever; now the emails found so far are saved.
DEADLINE_SECONDS = 40 * 60


def replace_file(source: str, target: Path) -> None:
    """os.replace, retried briefly: on Windows it fails while another program has the file open."""
    for attempt in range(50):
        try:
            os.replace(source, target)
            return
        except PermissionError:
            if attempt == 49:
                raise
            time.sleep(0.2)


def atomic_csv(file: Path, fields: list[str], rows: list[dict[str, str]]) -> None:
    handle, temporary = tempfile.mkstemp(prefix="intrigue_discovery_", suffix=".tmp", dir=file.parent)
    try:
        with os.fdopen(handle, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=fields, extrasaction="ignore")
            writer.writeheader()
            writer.writerows(rows)
        replace_file(temporary, file)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def main() -> int:
    if len(sys.argv) not in (2, 3):
        print("Usage: intrigue_discovery_emails.py <absolute-job-leads.csv> [city]", file=sys.stderr)
        return 2
    city = sys.argv[2] if len(sys.argv) == 3 else ""
    file = Path(sys.argv[1]).resolve()
    data_root = (Path(os.environ.get("LEAD_HUNTER_DATA") or ROOT / "lead_data") / "discovery_jobs").resolve()
    # The local job folder is the only allowed target for this worker.
    if not file.is_relative_to(data_root) or file.name != "leads.csv" or not file.is_file():
        print("Only an existing lead_data/discovery_jobs/<id>/leads.csv can be enriched", file=sys.stderr)
        return 2
    with file.open("r", encoding="utf-8-sig", newline="") as f:
        reader = csv.DictReader(f)
        headings = list(reader.fieldnames or [])
        leads = list(reader)
    if not {"company", "website", "email", "emails", "email_status"}.issubset(headings):
        print("Unexpected Discovery CSV headings; no changes made", file=sys.stderr)
        return 2
    # A search keeps up to 200 businesses (100 per search, twice that with "only businesses with an email").
    if len(leads) > MAX_LEADS:
        print(f"Job contains more than {MAX_LEADS} selected businesses; no changes made", file=sys.stderr)
        return 2
    for col in ["email_source_url"]:
        if col not in headings:
            headings.append(col)

    # Paid (Brave Search), so only when switched on in Settings.
    key = os.environ.get("BRAVE_SEARCH_API_KEY", "").strip()
    finder = agent_sites.SiteFinder(key, city, MAX_LEADS) \
        if key and city and os.environ.get("AGENT_SITE_SEARCH", "").strip() == "1" else None
    own_sites: dict[int, str] = {}

    def own_site(index: int, item: dict[str, str], row: dict[str, str]):
        """The emails on the agent's own website, when the listing only has a brokerage page or none."""
        site, proof = finder.find(item)
        if not site:
            return None
        results, ok = scan({**row, "website": site})
        name = agent_sites.person_name(item.get("company", ""))
        results = [r for r in results if not r.get("email") or agent_sites.email_is_theirs(r["email"], host_key(site), name)]
        for r in results:
            r["notes"] = f"Agent's own website, matched by {proof}. {r.get('notes', '')}".strip()
        own_sites[index] = site
        return results, ok

    def work(index: int, item: dict[str, str]):
        row = {"lead_number": f"discovery-{index}", "company": item.get("company", ""),
               "website": item.get("website", "")}
        try:
            results, ok = scan(row)
            if finder and not any(r.get("email") for r in results) and agent_sites.needs_own_site(item):
                own = own_site(index, item, row)
                if own:
                    results, ok = own
            return index, results, ok
        except Exception as error:
            return index, [], False

    found = 0
    detail_rows = []
    timed_out = 0
    # Modest concurrency: each worker reads one business's own website, a few pages at most.
    executor = ThreadPoolExecutor(max_workers=6)
    pending = [executor.submit(work, i, row) for i, row in enumerate(leads)]
    finished = []
    try:
        for future in as_completed(pending, timeout=DEADLINE_SECONDS):
            finished.append(future.result())
    except FuturesTimeout:
        timed_out = len(pending) - len(finished)
        print(f"Time limit reached: {timed_out} websites were not checked; saving what was found.", flush=True)
    executor.shutdown(wait=False, cancel_futures=True)
    for i, results, ok in finished:
        lead = leads[i]
        if i in own_sites:
            lead["website"] = own_sites[i]
        valid = [r for r in results if r.get("email")]
        valid.sort(key=lambda r: (r.get("contact_type") != "generic",
                                  r.get("status") != "published_unverified", r.get("email", "")))
        if valid:
            addresses = list(dict.fromkeys(r["email"].lower() for r in valid))
            lead["email"] = addresses[0]
            lead["emails"] = "; ".join(addresses)
            lead["email_status"] = "found"
            lead["email_source_url"] = valid[0].get("source_url", "")
            found += 1
        elif not lead.get("website", ""):
            lead["email_status"] = "no_website"
        else:
            lead["email_status"] = "not_found" if ok else "scan_error"
        detail_rows += [{"company": lead["company"], "website": lead.get("website", ""),
                         "email": r.get("email", ""), "source_url": r.get("source_url", ""),
                         "status": r.get("status", ""), "notes": r.get("notes", "")}
                        for r in results]
        print(f"[{i + 1}/{len(leads)}] {lead['company']}: {len(valid)} published email(s), {lead['email_status']}", flush=True)

    atomic_csv(file, headings, leads)
    atomic_csv(file.with_name("email_sources.csv"),
               ["company", "website", "email", "source_url", "status", "notes"], detail_rows)
    print(f"SUCCESS: {found}/{len(leads)} businesses with published emails; saved {file}", flush=True)
    if finder:
        print(f"Own websites found for {len(own_sites)} agents with {finder.searches} paid searches.", flush=True)
    if timed_out:
        # Threads still stuck on a silent website must not keep the process alive.
        sys.stdout.flush()
        os._exit(0)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
