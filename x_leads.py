#!/usr/bin/env python3
"""Find businesses on X (Twitter) that post about needs Lead Hunter's services solve.

Read-only. It searches public posts and never posts, replies, likes, follows
or sends messages.

Two modes:
- api   (paid): the official X API v2 recent search (last 7 days). Needs
        X_BEARER_TOKEN. Billed per post read, so each run reads at most
        `--target` posts (100 posts cost about $0.50).
- brave (free credits): Brave Search for public x.com posts. Needs
        BRAVE_SEARCH_API_KEY, and BRAVE_STORAGE_RIGHTS_CONFIRMED=1 because
        saving search results needs a Brave plan with storage rights.
        Brave does not give the business's website, so a second search looks
        for it; those websites are unverified and marked for manual checking.

Writes raw.csv in the Discovery columns plus `signal` (the post text). After
import, research_one adds the post as evidence next to the website pages.
"""
from __future__ import annotations

import argparse
import csv
import os
import re
import sys
import time
from pathlib import Path
from typing import Callable
from urllib.parse import urlsplit

import requests

FIELDS = ["title", "category", "address", "website", "phone", "review_rating", "review_count",
          "link", "cid", "data_source", "source_url", "signal"]
X_SEARCH = "https://api.x.com/2/tweets/search/recent"
BRAVE_SEARCH = "https://api.search.brave.com/res/v1/web/search"
USER_AGENT = "INTRIGUE-LeadHunter-XLeads/0.1"
PAUSE = 1.1  # seconds between Brave requests (the base plan allows one per second)

# Things a business says when it needs one of the five services (English and German).
NEEDS = ["hiring", "receptionist", "\"missed calls\"", "\"new website\"", "booking", "appointments",
         "\"looking for\"", "\"we are growing\"", "Rezeption", "Termine", "\"neue Website\"",
         "\"wir suchen\"", "Verstärkung", "Anrufe"]
SKIP_HOSTS = re.compile(r"(^|\.)(x|twitter|t|facebook|instagram|linkedin|youtube|tiktok|google|bing|wikipedia|"
                        r"yelp|tripadvisor|trustpilot|pinterest|reddit|threads|linktr|linktree|bsky)\.", re.I)
RESERVED = {"i", "home", "search", "explore", "hashtag", "intent", "share", "settings", "messages", "notifications"}

Get = Callable[..., requests.Response]


def need_query(industry: str, city: str) -> str:
    return f"{industry} {city} ({' OR '.join(NEEDS)})"


def first_website(user: dict) -> str:
    """The website on an X profile (the API gives t.co links expanded in entities)."""
    for item in (user.get("entities", {}).get("url", {}).get("urls") or []):
        url = item.get("expanded_url") or item.get("url") or ""
        if url.startswith(("http://", "https://")) and not SKIP_HOSTS.search(urlsplit(url).hostname or ""):
            return url
    return ""


def search_api(industry: str, city: str, country: str, target: int, token: str, get: Get) -> list[dict]:
    query = f"{need_query(industry, city)} -is:retweet -is:reply"
    params = {"query": query[:512], "max_results": str(min(100, max(10, target))),
              "expansions": "author_id", "tweet.fields": "created_at,lang,author_id",
              "user.fields": "name,username,description,location,url,entities"}
    response = get(X_SEARCH, params=params, timeout=30,
                   headers={"Authorization": f"Bearer {token}", "User-Agent": USER_AGENT})
    if response.status_code == 402 or response.status_code == 403:
        raise RuntimeError("The X API refused the search: the account needs pay-per-use credit or search access.")
    if response.status_code == 429:
        raise RuntimeError("The X API rate limit was reached. Try again in 15 minutes.")
    response.raise_for_status()
    data = response.json()
    users = {u["id"]: u for u in data.get("includes", {}).get("users", [])}
    rows, seen = [], set()
    for post in data.get("data", []):
        user = users.get(post.get("author_id"))
        if not user or user["id"] in seen:
            continue
        website = first_website(user)
        if not website:  # without a website it is usually a person, not a business we can research
            continue
        seen.add(user["id"])
        link = f"https://x.com/{user['username']}/status/{post['id']}"
        rows.append({
            "title": user.get("name") or user["username"], "category": industry,
            "address": user.get("location") or f"{city}, {country}", "website": website,
            "phone": "", "review_rating": "", "review_count": "",
            "link": f"https://x.com/{user['username']}", "cid": f"x:{user['id']}",
            "data_source": "x_api", "source_url": link, "signal": " ".join(post.get("text", "").split())[:500],
        })
    return rows


def brave(query: str, key: str, get: Get, count: int = 20) -> list[dict]:
    response = get(BRAVE_SEARCH, params={"q": query, "count": str(count)}, timeout=20,
                   headers={"Accept": "application/json", "X-Subscription-Token": key, "User-Agent": USER_AGENT})
    if response.status_code == 429:
        raise RuntimeError("Brave Search rate limit or monthly credit reached.")
    response.raise_for_status()
    time.sleep(PAUSE)
    return (response.json().get("web") or {}).get("results") or []


def x_handle(url: str) -> str:
    split = urlsplit(url)
    if (split.hostname or "").lower().removeprefix("www.").removeprefix("mobile.") not in ("x.com", "twitter.com"):
        return ""
    parts = [p for p in split.path.split("/") if p]
    if not parts or parts[0].lower() in RESERVED or not re.fullmatch(r"[A-Za-z0-9_]{1,15}", parts[0]):
        return ""
    return parts[0]


def clean_name(title: str, handle: str) -> str:
    title = re.sub(r"<[^>]+>", "", title or "")
    name = re.split(r"\s+(?:on X|on Twitter|\(@)|\s+/\s+X$", title)[0].strip(" \"'")
    return name[:140] or handle


def find_website(name: str, city: str, key: str, get: Get) -> str:
    words = [w for w in re.findall(r"[\w]+", name.lower()) if len(w) > 3]
    for result in brave(f"\"{name}\" {city}", key, get, count=5):
        url = result.get("url") or ""
        host = (urlsplit(url).hostname or "").lower()
        if not url.startswith(("http://", "https://")) or SKIP_HOSTS.search(host):
            continue
        if not words or any(w in host or w in (result.get("title") or "").lower() for w in words):
            split = urlsplit(url)
            return f"{split.scheme}://{split.netloc}/"
    return ""


def search_brave(industry: str, city: str, country: str, target: int, key: str, get: Get) -> list[dict]:
    rows, seen = [], set()
    for result in brave(f"site:x.com {need_query(industry, city)}", key, get):
        handle = x_handle(result.get("url") or "")
        if not handle or handle.lower() in seen:
            continue
        seen.add(handle.lower())
        name = clean_name(result.get("title") or "", handle)
        rows.append({
            "title": name, "category": industry, "address": f"{city}, {country}",
            "website": find_website(name, city, key, get), "phone": "", "review_rating": "", "review_count": "",
            "link": f"https://x.com/{handle}", "cid": f"x:{handle.lower()}", "data_source": "x_brave",
            "source_url": result.get("url") or "",
            "signal": " ".join(re.sub(r"<[^>]+>", "", result.get("description") or "").split())[:500],
        })
        if len(rows) >= target:
            break
    return rows


def main(argv=None, get: Get = requests.get) -> int:
    parser = argparse.ArgumentParser(description="Read-only X lead search")
    parser.add_argument("--mode", choices=["api", "brave"], required=True)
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
    root = Path(__file__).resolve().parent
    output = args.output.resolve()
    jobs = (Path(os.environ.get("LEAD_HUNTER_DATA") or root / "lead_data") / "discovery_jobs").resolve()
    if output.name != "raw.csv" or not output.is_relative_to(jobs) or output.parent == jobs or not output.parent.is_dir():
        print("Refusing output path outside a Discovery job raw.csv", file=sys.stderr)
        return 2
    try:
        if args.mode == "api":
            token = os.environ.get("X_BEARER_TOKEN", "").strip()
            if not token:
                raise RuntimeError("X_BEARER_TOKEN is not set in lead-hunter-dashboard/.env.local.")
            rows = search_api(args.industry, args.city, args.country, args.target, token, get)
        else:
            key = os.environ.get("BRAVE_SEARCH_API_KEY", "").strip()
            if not key or os.environ.get("BRAVE_STORAGE_RIGHTS_CONFIRMED") != "1":
                raise RuntimeError("Brave X search needs BRAVE_SEARCH_API_KEY and BRAVE_STORAGE_RIGHTS_CONFIRMED=1.")
            rows = search_brave(args.industry, args.city, args.country, args.target, key, get)
    except (RuntimeError, requests.RequestException, ValueError) as exc:
        print(f"X search failed: {exc}", file=sys.stderr)
        return 1
    if not rows:
        print("X search found no business posts for this search.", file=sys.stderr)
        return 1
    with output.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=FIELDS)
        writer.writeheader()
        writer.writerows(rows)
    print(f"X SUCCESS ({args.mode}): {len(rows)} businesses. Read-only; nothing was posted or sent.", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
