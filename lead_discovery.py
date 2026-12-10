import csv
import os
import requests
from pathlib import Path

ROOT = Path(__file__).resolve().parent
OUTPUT = Path(os.environ.get("LEAD_HUNTER_DATA") or ROOT / "lead_data") / "leads.csv"
OUTPUT.parent.mkdir(parents=True, exist_ok=True)

# First test: automotive businesses in Düsseldorf
CITY = "Düsseldorf"
CATEGORY = "Automotive"

OVERPASS_URL = "https://overpass.private.coffee/api/interpreter"

QUERY = """
[out:json][timeout:25];
nwr["shop"~"^(car_repair|car)$"](around:4000,51.2277,6.7735);
out center 12;
"""

def main():
    print("INTRIGUE AI LEAD HUNTER")
    print("Mode: Discovery only")
    print("Location:", CITY)
    print("No emails will be sent.\n")

    try:
        response = requests.post(
            OVERPASS_URL,
            data={"data": QUERY},
            timeout=90,
            headers={
                "User-Agent": "INTRIGUE-LeadHunter-Prototype/0.1"
            }
        )
        response.raise_for_status()
        data = response.json()
    except (requests.RequestException, ValueError) as error:
        print("Discovery failed:", error)
        return

    leads = []
    seen = set()

    for item in data.get("elements", []):
        tags = item.get("tags", {})
        name = tags.get("name", "").strip()

        if not name:
            continue

        website = (
            tags.get("website")
            or tags.get("contact:website")
            or ""
        )

        phone = (
            tags.get("phone")
            or tags.get("contact:phone")
            or ""
        )

        key = (name.lower(), website.lower())

        if key in seen:
            continue

        seen.add(key)

        leads.append({
            "company": name,
            "industry": CATEGORY,
            "city": CITY,
            "website": website,
            "phone": phone,
            "osm_type": item.get("type", ""),
            "osm_id": item.get("id", ""),
            "status": "discovered",
        })

    columns = [
        "company",
        "industry",
        "city",
        "website",
        "phone",
        "osm_type",
        "osm_id",
        "status",
    ]

    with OUTPUT.open("w", newline="", encoding="utf-8-sig") as file:
        writer = csv.DictWriter(file, fieldnames=columns)
        writer.writeheader()
        writer.writerows(leads)

    print(f"Businesses discovered: {len(leads)}")
    print(f"CSV saved: {OUTPUT}")

    print("\nFirst five businesses:")
    for lead in leads[:5]:
        print(f"- {lead['company']} | {lead['website']}")

    print("\nNo emails sent.")

if __name__ == "__main__":
    main()

