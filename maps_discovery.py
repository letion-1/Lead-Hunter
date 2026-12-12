#!/usr/bin/env python3
"""Google Maps business discovery for any industry, city and country.

Runs the gosom google-maps-scraper in its fast mode around the place's
coordinates. Google changed the Maps results page in late 2026 and the
scraper's normal (scrolling) mode now returns nothing, while fast mode still
works. Fast mode returns up to about 20 places per search point, so bigger
targets search several points spread over the city.

Writes raw.csv in the columns the Discovery pipeline expects (title, category,
address, website, phone, review_rating, review_count, link, cid, ...).
Read-only: it looks businesses up and never contacts anyone.
"""
from __future__ import annotations

import os

import argparse
import csv
import math
import subprocess
import sys
import urllib.parse
from pathlib import Path

from intrigue_osm_discovery import NOMINATIM, request_json

FIELDS = ["title", "category", "address", "website", "phone", "review_rating", "review_count",
          "link", "cid", "data_source", "source_url"]
PER_POINT = 20
# Where to search inside the place's bounding box, as (south-north, west-east) fractions.
SPREAD = [(0.5, 0.5), (0.3, 0.3), (0.7, 0.7), (0.3, 0.7), (0.7, 0.3), (0.5, 0.15), (0.5, 0.85), (0.15, 0.5), (0.85, 0.5)]


def geocode(city: str, country: str) -> tuple[float, float, float, float]:
    """South, west, north, east of the place, from one Nominatim lookup."""
    query = urllib.parse.urlencode({"q": f"{city}, {country}", "format": "jsonv2", "limit": "1"})
    places = request_json(f"{NOMINATIM}?{query}", timeout=25)
    if not isinstance(places, list) or not places:
        raise ValueError(f"Could not find {city}, {country} on the map. Check the spelling.")
    south, north, west, east = map(float, places[0]["boundingbox"])
    return city_box((south, west, north, east), float(places[0]["lat"]), float(places[0]["lon"]))


# Some places' official borders are huge: Tokyo's reach 1,800 km south to Pacific islands, so the middle of
# its box is open sea. Search within about 30 km of the place's own centre point instead.
MAX_HALF_DEG = 0.27


def city_box(bbox: tuple[float, float, float, float], lat: float, lon: float) -> tuple[float, float, float, float]:
    south, west, north, east = bbox
    half_lon = MAX_HALF_DEG / max(0.2, math.cos(math.radians(lat)))
    if not (south <= lat <= north and west <= lon <= east):
        return lat - MAX_HALF_DEG, lon - half_lon, lat + MAX_HALF_DEG, lon + half_lon
    return (max(south, lat - MAX_HALF_DEG), max(west, lon - half_lon),
            min(north, lat + MAX_HALF_DEG), min(east, lon + half_lon))


def search_points(bbox: tuple[float, float, float, float], target: int) -> tuple[list[tuple[float, float]], int]:
    south, west, north, east = bbox
    count = min(len(SPREAD), max(1, math.ceil(target / PER_POINT) + (1 if target > PER_POINT else 0)))
    points = [(south + (north - south) * a, west + (east - west) * b) for a, b in SPREAD[:count]]
    # Radius: about a third of the place's size, between 3 and 15 km.
    height_m = (north - south) * 111_000
    width_m = (east - west) * 111_000 * math.cos(math.radians((north + south) / 2))
    radius = int(min(15_000, max(3_000, max(height_m, width_m) / 3)))
    return points, radius


def cid_from(data_id: str) -> str:
    """The place's CID, the second half of data_id ("0x...:0x<cid in hex>")."""
    try:
        return str(int(data_id.split(":")[1], 16))
    except (IndexError, ValueError):
        return ""


def convert(rows: list[dict], industry: str) -> list[dict]:
    out = []
    for row in rows:
        title = (row.get("title") or "").strip()
        if not title:
            continue
        cid = (row.get("cid") or "").strip() or cid_from(row.get("data_id") or "")
        link = (row.get("link") or "").strip() or (f"https://maps.google.com/?cid={cid}" if cid else "")
        out.append({
            "title": title,
            "category": (row.get("category") or "").strip() or industry,
            "address": (row.get("address") or "").strip(),
            "website": (row.get("website") or "").strip(),
            "phone": (row.get("phone") or "").strip(),
            "review_rating": (row.get("review_rating") or "").strip(),
            "review_count": (row.get("review_count") or "").strip(),
            "link": link, "cid": cid, "data_source": "google_maps", "source_url": link,
        })
    return out


def run_point(binary: str, industry: str, lang: str, point: tuple[float, float], radius: int,
              folder: Path, index: int, log) -> list[dict]:
    query = folder / f"maps_query_{index}.txt"
    result = folder / f"maps_point_{index}.csv"
    query.write_text(industry + "\n", encoding="utf-8")
    command = [binary, "-input", str(query), "-results", str(result), "-fast-mode",
               "-geo", f"{point[0]:.5f},{point[1]:.5f}", "-radius", str(radius), "-zoom", "13",
               "-depth", "1", "-c", "1", "-lang", lang, "-exit-on-inactivity", "1m"]
    try:
        subprocess.run(command, stdout=log, stderr=log, timeout=240, check=False)
    except subprocess.TimeoutExpired:
        print(f"MAPS: point {index} timed out", file=log, flush=True)
    if not result.exists():
        return []
    with result.open(encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Google Maps discovery (fast mode) for any location")
    parser.add_argument("--binary", required=True)
    parser.add_argument("--industry", required=True)
    parser.add_argument("--city", required=True)
    parser.add_argument("--country", required=True)
    parser.add_argument("--target", type=int, required=True)
    parser.add_argument("--lang", default="en")
    parser.add_argument("--output", type=Path, required=True)
    args = parser.parse_args(argv)
    root = Path(__file__).resolve().parent
    output = args.output.resolve()
    jobs = (Path(os.environ.get("LEAD_HUNTER_DATA") or root / "lead_data") / "discovery_jobs").resolve()
    if output.name != "raw.csv" or not output.is_relative_to(jobs) or output.parent == jobs or not output.parent.is_dir():
        print("Refusing output path outside a Discovery job raw.csv", file=sys.stderr)
        return 2
    try:
        bbox = geocode(args.city, args.country)
    except Exception as exc:  # network or lookup failure: the caller falls back
        print(f"MAPS: location lookup failed: {exc}", file=sys.stderr)
        return 1
    points, radius = search_points(bbox, args.target)
    print(f"MAPS: {args.industry} around {args.city}, {args.country}: {len(points)} point(s), radius {radius} m", flush=True)
    seen, rows = set(), []
    with (output.parent / "scraper.log").open("a", encoding="utf-8") as log:
        for index, point in enumerate(points):
            found = convert(run_point(args.binary, args.industry, args.lang, point, radius, output.parent, index, log),
                            args.industry)
            for row in found:
                key = row["cid"] or (row["title"].casefold(), row["address"].casefold())
                if key not in seen:
                    seen.add(key)
                    rows.append(row)
            print(f"MAPS: point {index + 1}/{len(points)}: {len(found)} places, {len(rows)} unique so far", flush=True)
            if len(rows) >= args.target * 1.5:
                break
    if not rows:
        print("MAPS: no places found", file=sys.stderr)
        return 1
    temp = output.with_suffix(".maps.tmp")
    with temp.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    temp.replace(output)
    print(f"MAPS SUCCESS: {len(rows)} businesses", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
