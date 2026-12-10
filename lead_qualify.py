import csv
import os
from pathlib import Path
from collections import Counter

ROOT = Path(__file__).resolve().parent
SOURCE = Path(os.environ.get("LEAD_HUNTER_DATA") or ROOT / "lead_data") / "intrigue_leads_researched.csv"
OUTPUT = Path(os.environ.get("LEAD_HUNTER_DATA") or ROOT / "lead_data") / "intrigue_leads_qualified.csv"

def recommend(category):
    category = category.casefold()

    if any(word in category for word in (
        "autohändler", "automobile", "autohandel"
    )):
        return (
            "Lead capture + CRM follow-ups",
            "How are vehicle enquiries tracked from first contact to sale?"
        )

    if any(word in category for word in (
        "autopflege", "tuning", "fahrzeuglackiererei"
    )):
        return (
            "AI enquiry assistant + quotation intake",
            "How are custom-service enquiries and estimates handled?"
        )

    if any(word in category for word in (
        "werkstatt", "reparatur", "karosserie"
    )):
        return (
            "AI receptionist + appointment and quote intake",
            "What happens to missed calls and after-hours requests?"
        )

    return (
        "Customer enquiry and CRM automation",
        "Which customer enquiries require the most manual work?"
    )

def main():
    if not SOURCE.exists():
        raise SystemExit(f"Missing research file: {SOURCE}")

    with SOURCE.open(
        newline="", encoding="utf-8-sig"
    ) as file:
        leads = list(csv.DictReader(file))

    if not leads:
        raise SystemExit("Research CSV is empty.")

    qualified = []

    for lead in leads:
        category = (lead.get("category") or "").strip()
        website = (lead.get("website") or "").strip()
        phone = (lead.get("phone") or "").strip()
        status = (lead.get("website_status") or "").strip()

        raw_signals = lead.get("signals_found") or ""
        signals = [
            s.strip()
            for s in raw_signals.split(";")
            if s.strip() and not s.strip().startswith("none_")
        ]

        try:
            reviews = int(float(lead.get("review_count") or 0))
        except ValueError:
            reviews = 0

        offer, question = recommend(category)

        # This measures research readiness, NOT likelihood to buy.
        score = 0
        reasons = []

        if status == "homepage_read":
            score += 25
            reasons.append("Homepage accessible")

        if website:
            score += 10
            reasons.append("Website listed")

        if phone:
            score += 10
            reasons.append("Business phone listed")

        if category:
            score += 20
            reasons.append("Business category known")

        if reviews >= 100:
            score += 10
            reasons.append("100+ public reviews")
        elif reviews >= 20:
            score += 5
            reasons.append("20+ public reviews")

        if signals:
            score += min(15, 5 * len(signals))
            reasons.append("Customer workflow terms observed")

        if status != "homepage_read":
            priority = "RESEARCH_FIRST"
        elif score >= 65:
            priority = "HIGH_RESEARCH_PRIORITY"
        elif score >= 45:
            priority = "MEDIUM_RESEARCH_PRIORITY"
        else:
            priority = "LOW_RESEARCH_PRIORITY"

        evidence = (
            "Homepage keyword signals: " + ", ".join(signals)
            if signals
            else "No workflow signals confirmed"
        )

        qualified.append({
            **lead,
            "research_score": score,
            "priority": priority,
            "suggested_service": offer,
            "evidence_summary": evidence,
            "score_reasons": "; ".join(reasons),
            "discovery_question": question,
            "qualification_status": "requires_manual_review",
            "contact_permission": "not_assessed_do_not_send",
        })

    qualified.sort(
        key=lambda row: row["research_score"],
        reverse=True
    )

    with OUTPUT.open(
        "w", newline="", encoding="utf-8-sig"
    ) as file:
        writer = csv.DictWriter(
            file,
            fieldnames=list(qualified[0].keys())
        )
        writer.writeheader()
        writer.writerows(qualified)

    print("\nINTRIGUE LEAD QUALIFICATION")
    print("=" * 45)
    print(f"Businesses assessed: {len(qualified)}")

    for priority, count in Counter(
        lead["priority"] for lead in qualified
    ).items():
        print(f"{priority}: {count}")

    print("\nTOP 5 RESEARCH CANDIDATES")

    for lead in qualified[:5]:
        print(f"\n{lead['company']}")
        print(f"Research score: {lead['research_score']}/90")
        print(f"Priority: {lead['priority']}")
        print(f"Service hypothesis: {lead['suggested_service']}")
        print(f"Evidence: {lead['evidence_summary']}")

    print(f"\nCSV saved: {OUTPUT}")
    print("No emails sent. All leads require review.")

if __name__ == "__main__":
    main()
