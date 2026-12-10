import csv
import os
import time
from pathlib import Path
from html.parser import HTMLParser
from urllib.parse import urlsplit
import requests

ROOT = Path(__file__).resolve().parent
SOURCE = Path(os.environ.get("LEAD_HUNTER_DATA") or ROOT / "lead_data") / "intrigue_leads_clean.csv"
OUTPUT = Path(os.environ.get("LEAD_HUNTER_DATA") or ROOT / "lead_data") / "intrigue_leads_researched.csv"

SIGNALS = {
    "appointments_mentioned": (
        "termin buchen", "termin vereinbaren",
        "terminbuchung", "online-termin",
        "online termin", "book an appointment"
    ),
    "quotes_mentioned": (
        "kostenvoranschlag", "angebot anfordern",
        "request a quote", "angebot einholen"
    ),
    "contact_forms_mentioned": (
        "kontaktformular", "nachricht senden",
        "anfrage senden", "contact form"
    )
}

class VisibleText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.ignored = 0
        self.parts = []

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "noscript", "svg"):
            self.ignored += 1

    def handle_endtag(self, tag):
        if tag in ("script", "style", "noscript", "svg"):
            self.ignored = max(0, self.ignored - 1)

    def handle_data(self, data):
        if not self.ignored and data.strip():
            self.parts.append(data.strip())

def inspect(url):
    if not url:
        return "no_website", "", "Find official website manually"

    if urlsplit(url).scheme not in ("http", "https"):
        return "invalid_website_url", "", "Verify website manually"

    try:
        with requests.get(
            url,
            timeout=(5, 12),
            stream=True,
            headers={
                "User-Agent": "INTRIGUE-LeadHunter-Prototype/0.1"
            }
        ) as response:
            response.raise_for_status()

            if "text/html" not in response.headers.get(
                "Content-Type", ""
            ).lower():
                return "not_html", "", "Inspect website manually"

            raw = bytearray()
            for chunk in response.iter_content(16384):
                raw.extend(chunk)
                if len(raw) >= 200_000:
                    break

            page = raw.decode(
                response.encoding or "utf-8",
                errors="replace"
            )

        parser = VisibleText()
        parser.feed(page)
        visible = " ".join(parser.parts).casefold()

        found = [
            label
            for label, phrases in SIGNALS.items()
            if any(phrase in visible for phrase in phrases)
        ]

        question = (
            "Which tools manage your appointments and enquiries?"
            if found else
            "How do customers book appointments and request quotes?"
        )

        return (
            "homepage_read",
            "; ".join(found) or "none_observed_on_homepage",
            question
        )

    except requests.RequestException as error:
        return (
            "website_request_failed",
            "",
            f"Manual review needed ({type(error).__name__})"
        )

    except Exception as error:
        return (
            "website_parse_failed",
            "",
            f"Manual review needed ({type(error).__name__})"
        )

def main():
    if not SOURCE.exists():
        raise SystemExit(f"Missing CSV: {SOURCE}")

    with SOURCE.open(
        newline="", encoding="utf-8-sig"
    ) as file:
        leads = list(csv.DictReader(file))

    if not leads:
        raise SystemExit("Input CSV is empty")

    results = []

    for lead in leads:
        company = lead.get("company", "Unnamed")
        print(f"Checking: {company}", flush=True)

        status, signals, question = inspect(
            (lead.get("website") or "").strip()
        )

        results.append({
            **lead,
            "website_status": status,
            "signals_found": signals,
            "discovery_question": question
        })

        print(
            f"  Status: {status}; Signals: {signals or 'none'}",
            flush=True
        )

        time.sleep(1)

    with OUTPUT.open(
        "w", newline="", encoding="utf-8-sig"
    ) as file:
        writer = csv.DictWriter(
            file, fieldnames=list(results[0].keys())
        )
        writer.writeheader()
        writer.writerows(results)

    print(f"\nResearched businesses: {len(results)}")
    print(f"Saved: {OUTPUT}")
    print("No emails sent.")

if __name__ == "__main__":
    main()

