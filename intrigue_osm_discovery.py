#!/usr/bin/env python3
"""One-shot, low-volume OpenStreetMap category discovery for LOCAL testing.

Uses Nominatim to resolve one city and a public Overpass endpoint for one
bounded tag query. This is not a semantic Google Maps replacement.

Outputs Google-compatible raw.csv so the existing INTRIGUE two-stage Discovery
pipeline can create its normal leads.csv and enrich website emails separately.
Only run via the local Discovery dashboard or with explicit local CLI args.

Attribution: © OpenStreetMap contributors, https://www.openstreetmap.org/copyright
Data license: ODbL 1.0. For production use a licensed provider/self-hosted instance.
"""
from __future__ import annotations

import os

import argparse
import csv
import json
import re
import sys
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

USER_AGENT = "INTRIGUELeadHunter-LocalPrototype/0.1 (https://intriguestudios.de; OSM attribution: https://www.openstreetmap.org/copyright)"
NOMINATIM = "https://nominatim.openstreetmap.org/search"
OVERPASS = "https://overpass-api.de/api/interpreter"
# Public mirrors, tried in turn when the main server is busy (it often answers 502/504).
OVERPASS_MIRRORS = [OVERPASS, "https://overpass.private.coffee/api/interpreter", "https://maps.mail.ru/osm/tools/overpass/api/interpreter"]
FIELDS = ["title", "category", "address", "website", "phone", "review_rating", "review_count", "link", "cid", "data_source", "source_url"]

# Intentionally small allowlist: never silently turn arbitrary keyword queries
# into an unrelated OSM category. These are approximate CATEGORY matches.
CATEGORY_GROUPS = [
    (re.compile(r"car.*(repair|service|garage)|auto.*(repair|service|werkstatt)|kfz|werkstatt|mechanic|body.?shop|carrosserie|karosserie", re.I), [("shop", "car_repair"), ("craft", "car_repair")], "Car repair / workshop"),
    (re.compile(r"fashion|clothing|clothes|boutique|bekleidung|modegeschäft|apparel", re.I), [("shop", "clothes"), ("shop", "fashion"), ("shop", "boutique")], "Clothing / fashion retail"),
    (re.compile(r"barber|barbershop|friseur|hairdresser|hair salon", re.I), [("shop", "hairdresser")], "Hairdresser / barber"),
    (re.compile(r"bicycle|bike shop|fahrrad", re.I), [("shop", "bicycle")], "Bicycle shop"),
    (re.compile(r"restaurant|gaststätte|eatery", re.I), [("amenity", "restaurant")], "Restaurant"),
    (re.compile(r"hotel|lodging|accommodation", re.I), [("tourism", "hotel")], "Hotel"),
    (re.compile(r"gym|fitness|fitnessstudio", re.I), [("leisure", "fitness_centre")], "Fitness centre"),
    (re.compile(r"dentist|dental|zahnarzt", re.I), [("amenity", "dentist"), ("healthcare", "dentist")], "Dentist"),
    (re.compile(r"doctor|physician|clinic|arzt|praxis", re.I), [("amenity", "doctors"), ("amenity", "clinic")], "Doctor / clinic"),
    (re.compile(r"physio|physiotherap", re.I), [("healthcare", "physiotherapist")], "Physiotherapist"),
    (re.compile(r"beauty|cosmetic|kosmetik|nail|spa\b", re.I), [("shop", "beauty")], "Beauty salon"),
    (re.compile(r"cafe|café|coffee", re.I), [("amenity", "cafe")], "Cafe"),
    (re.compile(r"bakery|bäckerei|baeckerei", re.I), [("shop", "bakery")], "Bakery"),
    (re.compile(r"lawyer|attorney|law firm|rechtsanwalt|anwalt|kanzlei", re.I), [("office", "lawyer")], "Lawyer"),
    (re.compile(r"accountant|tax advis|steuerberater|bookkeep", re.I), [("office", "accountant"), ("office", "tax_advisor")], "Accountant / tax adviser"),
    (re.compile(r"real estate|estate agent|realtor|immobilien|makler", re.I), [("office", "estate_agent")], "Estate agent"),
    (re.compile(r"insurance|versicherung", re.I), [("office", "insurance")], "Insurance office"),
    (re.compile(r"plumb|sanitär|sanitaer|heating|heizung", re.I), [("craft", "plumber"), ("craft", "hvac")], "Plumber / heating"),
    (re.compile(r"electrician|elektriker", re.I), [("craft", "electrician")], "Electrician"),
    (re.compile(r"car dealer|autohaus|car sales", re.I), [("shop", "car")], "Car dealer"),
    (re.compile(r"optician|optiker", re.I), [("shop", "optician")], "Optician"),
    (re.compile(r"florist|blumen", re.I), [("shop", "florist")], "Florist"),
    (re.compile(r"furniture|möbel|moebel", re.I), [("shop", "furniture")], "Furniture shop"),
    (re.compile(r"veterinar|vet\b|tierarzt", re.I), [("amenity", "veterinary")], "Veterinary"),
    (re.compile(r"driving school|fahrschule", re.I), [("amenity", "driving_school")], "Driving school"),
]


def category_for(industry: str):
    for pattern, tags, label in CATEGORY_GROUPS:
        if pattern.search(industry):
            return tags, label
    raise ValueError(
        "No OpenStreetMap category mapping for this search. "
        "Install the Google Maps scraper (see README) to search any industry, "
        "or try a common category such as restaurant, dentist, lawyer, beauty salon or car repair."
    )


def request_json(url: str, data: bytes | None = None, timeout: int = 35):
    req = urllib.request.Request(url, data=data, headers={
        "User-Agent": USER_AGENT,
        "Accept": "application/json",
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
    }, method="POST" if data is not None else "GET")
    with urllib.request.urlopen(req, timeout=timeout) as response:
        if response.status != 200:
            raise RuntimeError(f"Provider returned HTTP {response.status}")
        raw = response.read(3_000_001)
        if len(raw) > 3_000_000:
            raise ValueError("Provider response exceeded 3 MB limit")
        return json.loads(raw.decode("utf-8"))


def resolve_bbox(city: str, country: str):
    # One geocoding request, no autocomplete / grid queries.
    query = urllib.parse.urlencode({"q": f"{city}, {country}", "format": "jsonv2", "limit": "3", "addressdetails": "1"})
    places = request_json(f"{NOMINATIM}?{query}", timeout=25)
    if not isinstance(places, list) or not places:
        raise ValueError("City not found by OpenStreetMap Nominatim. Verify city/country.")
    # Prefer a municipality with matching normalized display name.
    first = places[0]
    for place in places:
        address = place.get("address") or {}
        if any(str(address.get(part, "")).casefold() == city.casefold()
               for part in ("city", "town", "municipality")):
            first = place
            break
    values = first.get("boundingbox")
    if not isinstance(values, list) or len(values) != 4:
        raise ValueError("City bounding box missing")
    south, north, west, east = map(float, values)
    if not (-90 < south < north < 90 and -180 < west < east < 180):
        raise ValueError("Invalid city coordinates")
    if north - south > 0.85 or east - west > 1.4:
        raise ValueError("City/region too large for a small public Overpass test. Choose a smaller city.")
    return south, west, north, east


def build_query(tags: list[tuple[str, str]], bbox: tuple[float, float, float, float], limit: int = 60):
    south, west, north, east = bbox
    lines = ["[out:json][timeout:25];", "("]
    for key, val in tags:
        lines.append(f'  nwr["{key}"="{val}"]({south:.6f},{west:.6f},{north:.6f},{east:.6f});')
    lines.extend([");", f"out center {min(200, max(10, limit))};"])
    return "\n".join(lines)


def readable_tags(tags: dict[str, str], city: str, country: str):
    pieces = [" ".join(filter(None, [tags.get("addr:street", ""), tags.get("addr:housenumber", "")])).strip(),
              " ".join(filter(None, [tags.get("addr:postcode", ""), tags.get("addr:city", "")])).strip()]
    return ", ".join([p for p in pieces if p] + [city, country])


def safe_web(value: str) -> str:
    if not isinstance(value, str) or not value.strip():
        return ""
    value = value.strip()
    if value.startswith("www."):
        value = "https://" + value
    try:
        parsed = urllib.parse.urlsplit(value)
        if parsed.scheme.lower() not in ("http", "https") or not parsed.hostname:
            return ""
        return value
    except ValueError:
        return ""


def normalize_rows(elements: list[dict], label: str, city: str, country: str, target: int):
    rows, seen = [], set()
    for element in elements:
        tags = element.get("tags") or {}
        name = str(tags.get("name") or tags.get("name:en") or "").strip()
        if not name or not isinstance(tags, dict):
            continue
        osm_type = element.get("type")
        osm_id = element.get("id")
        if osm_type not in ("node", "way", "relation") or not isinstance(osm_id, int):
            continue
        dedup = (name.casefold(), (tags.get("addr:street") or "").casefold(), (tags.get("addr:housenumber") or "").casefold())
        if dedup in seen:
            continue
        seen.add(dedup)
        source = f"https://www.openstreetmap.org/{osm_type}/{osm_id}"
        rows.append({
            "title": name,
            "category": label + " (OSM category match; specialty not verified)",
            "address": readable_tags(tags, city, country),
            "website": safe_web(tags.get("contact:website") or tags.get("website") or tags.get("url") or ""),
            "phone": str(tags.get("contact:phone") or tags.get("phone") or "").strip(),
            "review_rating": "", "review_count": "", "link": "",
            "cid": f"osm:{osm_type}:{osm_id}", "data_source": "openstreetmap",
            "source_url": source,
        })
        if len(rows) >= target:
            break
    return rows


def discover(industry: str, city: str, country: str, target: int):
    tags, label = category_for(industry)
    bbox = resolve_bbox(city, country)
    print(f"OSM locality: {city}, {country}; category: {label} (NOT exact keyword search)", flush=True)
    query = build_query(tags, bbox, min(200, max(30, target * 2)))
    response, last_error = None, None
    for server in OVERPASS_MIRRORS:
        try:
            response = request_json(server, data=urllib.parse.urlencode({"data": query}).encode(), timeout=40)
            break
        except (urllib.error.URLError, TimeoutError, RuntimeError, json.JSONDecodeError) as exc:
            last_error = exc
            print(f"Overpass server {server} unavailable: {exc}", flush=True)
    if response is None:
        raise RuntimeError(f"All Overpass servers failed: {last_error}")
    elements = response.get("elements", []) if isinstance(response, dict) else []
    if not isinstance(elements, list):
        raise ValueError("Overpass did not return a valid elements list")
    return normalize_rows(elements, label, city, country, target)


def main(argv=None):
    parser = argparse.ArgumentParser(description="One-shot OSM category discovery, max 100 leads")
    parser.add_argument("--industry", required=True)
    parser.add_argument("--city", required=True)
    parser.add_argument("--country", required=True)
    # Any size from 1 to 200: client searches ask for twice the leads wanted (40, 60, 200) when only
    # businesses with an email are kept, and the old fixed list refused those, so this fallback never ran.
    parser.add_argument("--target", type=int, required=True)
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    if not 1 <= args.target <= 200:
        parser.error("--target must be between 1 and 200")
    # Never write outside discovery_jobs; refuse symlinked or parent output.
    root = Path(__file__).resolve().parent
    output = args.output.resolve()
    parent = (Path(os.environ.get("LEAD_HUNTER_DATA") or root / "lead_data") / "discovery_jobs").resolve()
    if output.name != "raw.csv" or not output.is_relative_to(parent) or output.parent == parent:
        print("Refusing output path outside a Discovery job raw.csv", file=sys.stderr)
        return 2
    if not output.parent.is_dir():
        print("Discovery job folder not found", file=sys.stderr)
        return 2
    try:
        rows = discover(args.industry, args.city, args.country, args.target)
        if not rows:
            raise RuntimeError("OpenStreetMap returned no tagged businesses for this category and city")
        temp = output.with_suffix(".osm.tmp")
        try:
            with temp.open("w", encoding="utf-8-sig", newline="") as f:
                writer = csv.DictWriter(f, fieldnames=FIELDS)
                writer.writeheader()
                writer.writerows(rows)
            temp.replace(output)
        finally:
            temp.unlink(missing_ok=True)
        print(f"OSM SUCCESS: {len(rows)} actual OSM business records. Attribution: © OpenStreetMap contributors (ODbL).", flush=True)
        return 0
    except (ValueError, RuntimeError, urllib.error.URLError, TimeoutError, OSError, json.JSONDecodeError) as exc:
        print(f"OSM fallback unavailable: {exc}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
