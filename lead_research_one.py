"""INTRIGUE Lead Hunter: one-lead, review-only research worker.

Reads the original and imported CSVs; writes only research_results/<id>.json.
Never sends messages or edits the lead database.
"""
import argparse
import csv
import hashlib
import ipaddress
import json
import os
import re
import socket
import sys
import tempfile
from datetime import datetime, timezone
from pathlib import Path
from urllib.parse import urlsplit

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "lead_data"
RESULTS = DATA / "research_results"


def get_lead(number):
    for filename in ("intrigue_review_queue.csv", "intrigue_imported_leads.csv"):
        file = DATA / filename
        if file.exists():
            with file.open("r", newline="", encoding="utf-8-sig") as stream:
                for item in csv.DictReader(stream):
                    if item.get("lead_number") == number:
                        return item
    return None


def validate_website(url):
    """Deny obvious local/private destinations (not a replacement for an egress firewall)."""
    try:
        split = urlsplit(url)
        host = split.hostname or ""
        if split.scheme not in ("https", "http") or not host or split.username or split.password:
            return False
        if host.lower() in ("localhost",) or host.lower().endswith((".local", ".lan", ".internal")):
            return False
        addresses = socket.getaddrinfo(host, split.port or (443 if split.scheme == "https" else 80), type=socket.SOCK_STREAM)
        if not addresses:
            return False
        return all(ipaddress.ip_address(entry[4][0]).is_global for entry in addresses)
    except (ValueError, OSError, socket.gaierror):
        return False


def save_atomic(target, payload):
    target.parent.mkdir(parents=True, exist_ok=True)
    # Same-directory rename on Windows avoids exposing a partial result.
    fd, temporary = tempfile.mkstemp(prefix=".intrigue-", suffix=".tmp", dir=target.parent)
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as writer:
            json.dump(payload, writer, ensure_ascii=False, indent=2)
        os.replace(temporary, target)
    finally:
        if os.path.exists(temporary):
            os.remove(temporary)


def quote_in_evidence(result, evidence):
    source_url = str(result.get("source_url") or "").strip()
    quote = " ".join(str(result.get("source_quote") or "").split())
    if not source_url or not 6 <= len(quote.split()) <= 20:
        return False
    return any(
        str(page.get("url") or "") == source_url
        and quote.casefold() in " ".join(str(page.get("excerpt") or "").split()).casefold()
        for page in evidence.get("pages", [])
    )


def run(number, use_ai):
    lead = get_lead(number)
    if lead is None:
        raise ValueError("Lead is not present in the existing or imported review queue")
    # The imported analyst is the previously tested evidence collector.
    import lead_ai_analyst as analyst

    url = (lead.get("website") or "").strip()
    if not url:
        evidence = {"pages": [], "status": "no_website"}
    elif not validate_website(url) or not analyst.safe_url(url):
        evidence = {"pages": [], "status": "unsafe_or_unreachable_url"}
    else:
        evidence = analyst.gather(url)

    output = {
        "lead_number": number,
        "company": lead.get("company", ""),
        "website": url,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "evidence_status": evidence.get("status", "unknown"),
        "pages_read": len(evidence.get("pages", [])),
        "pages": evidence.get("pages", []),
        "ai_status": "evidence_only" if not use_ai else "insufficient_evidence",
        "fit_hypothesis": "",
        "confidence": "",
        "observed": "",
        "potential_opportunity": "",
        "discovery_question": "",
        "draft_for_manual_review": "",
        "source_url": "",
        "source_quote": "",
        "contact_permission": "NOT_ASSESSED_DO_NOT_SEND",
    }
    if use_ai and output["pages_read"]:
        key = os.getenv("OPENROUTER_API_KEY", "").strip()
        if not key:
            raise ValueError("OPENROUTER_API_KEY is not configured in the dashboard server process")
        model = os.getenv("OPENROUTER_MODEL", "openai/gpt-4o-mini")
        result = analyst.ask_ai(lead, evidence, model, key)
        output["source_url"] = str(result.get("source_url") or "")
        output["source_quote"] = str(result.get("source_quote") or "")
        if quote_in_evidence(result, evidence):
            output.update({
                "ai_status": "ai_review_required",
                "fit_hypothesis": str(result.get("fit") or "unknown"),
                "confidence": str(result.get("confidence") or "low"),
                "observed": str(result.get("observed") or ""),
                "potential_opportunity": str(result.get("opportunity") or ""),
                "discovery_question": str(result.get("question") or ""),
                "draft_for_manual_review": str(result.get("outreach_draft") or ""),
            })
        else:
            output["ai_status"] = "source_quote_unverified"
            # Do not publish a draft without validating the citation.
            output["source_url"] = ""
            output["source_quote"] = ""

    result_id = hashlib.sha256(number.encode("utf-8")).hexdigest()[:24]
    target = RESULTS / (result_id + ".json")
    save_atomic(target, output)
    print(json.dumps({"ok": True, "lead_number": number, "ai_status": output["ai_status"], "pages_read": output["pages_read"]}))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--lead-number", required=True)
    parser.add_argument("--ai", action="store_true")
    args = parser.parse_args()
    if not re.fullmatch(r"(?:[0-9]{1,5}|imp-[a-f0-9]{24})", args.lead_number):
        raise SystemExit("Invalid lead number")
    try:
        run(args.lead_number, args.ai)
    except Exception as err:
        # Avoid printing tokens or URL querystrings in logs.
        print(f"Research failed: {type(err).__name__}: {str(err)[:150]}", file=sys.stderr)
        raise SystemExit(1)
