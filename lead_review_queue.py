import csv
import os
import re
from pathlib import Path
from urllib.parse import urlparse
from collections import Counter

ROOT = Path(__file__).resolve().parent
SOURCE = Path(os.environ.get("LEAD_HUNTER_DATA") or ROOT / "lead_data") / "intrigue_ai_review.csv"
OUTPUT = Path(os.environ.get("LEAD_HUNTER_DATA") or ROOT / "lead_data") / "intrigue_review_queue.csv"

def domain(url):
    try:
        value = urlparse(url.strip())
        return (value.hostname or "").lower().removeprefix("www.")
    except ValueError:
        return ""

def normalized_phone(phone):
    return re.sub(r"\D", "", phone or "")

def review_status(row):
    status = row.get("ai_status", "")

    if status == "source_quote_unverified":
        return "VERIFY_EVIDENCE"

    if status == "insufficient_evidence":
        return "MORE_RESEARCH_NEEDED"

    if status == "ai_review_required":
        return "MANUAL_REVIEW"

    return "INVESTIGATE"

def main():
    if not SOURCE.exists():
        raise SystemExit(f"Missing source: {SOURCE}")

    with SOURCE.open(
        newline="", encoding="utf-8-sig"
    ) as file:
        records = list(csv.DictReader(file))

    if not records:
        raise SystemExit("No records found.")

    seen = {}
    output = []

    for index, row in enumerate(records, 1):
        name = (row.get("company") or "").strip()
        website = (row.get("website") or "").strip()
        phone = (row.get("phone") or "").strip()

        host = domain(website)
        digits = normalized_phone(phone)

        # Conservative duplicate detection:
        # same website host AND same phone number.
        duplicate_key = (
            (host, digits)
            if host and len(digits) >= 7
            else None
        )

        possible_duplicate = ""

        if duplicate_key:
            if duplicate_key in seen:
                possible_duplicate = seen[duplicate_key]
            else:
                seen[duplicate_key] = name

        state = review_status(row)

        if possible_duplicate:
            state = "CHECK_POSSIBLE_DUPLICATE"

        output.append({
            "lead_number": index,
            "company": name,
            "website": website,
            "phone": phone,
            "source_url": row.get("source_url", ""),
            "source_quote": row.get("source_quote", ""),
            "fit_hypothesis": row.get("fit_hypothesis", ""),
            "confidence": row.get("confidence", ""),
            "potential_opportunity": row.get(
                "potential_opportunity", ""
            ),
            "discovery_question": row.get(
                "discovery_question", ""
            ),
            "proposal_draft": row.get(
                "draft_for_manual_review", ""
            ),
            "ai_status": row.get("ai_status", ""),
            "review_status": state,
            "possible_duplicate_of": possible_duplicate,
            "human_decision": "PENDING",
            "contact_permission": "NOT_ASSESSED_DO_NOT_SEND",
            "reviewer_notes": "",
        })

    with OUTPUT.open(
        "w", newline="", encoding="utf-8-sig"
    ) as file:
        writer = csv.DictWriter(
            file, fieldnames=list(output[0].keys())
        )
        writer.writeheader()
        writer.writerows(output)

    print("\nINTRIGUE LEAD REVIEW QUEUE")
    print("=" * 45)

    for status, count in Counter(
        item["review_status"] for item in output
    ).items():
        print(f"{status}: {count}")

    print(f"\nTotal records preserved: {len(output)}")
    print(f"Saved: {OUTPUT}")
    print("No emails sent. No leads automatically approved.")

if __name__ == "__main__":
    main()
