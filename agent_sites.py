"""Find a real estate agent's OWN website when their Google listing has none or only a brokerage page.

Compass and Keller Williams forbid automated reading of their sites, so those pages are never
opened for emails. Instead one web search per agent (Brave Search) looks for a website of their
own, and that website must prove it belongs to this agent before anything on it is used:
- it shows the phone number from the Google listing and the agent's name, or
- its address contains the agent's full name, and the page names the agent, the city, their
  brokerage and real estate.
Anything less is skipped: a missing email is better than an email to a stranger with the same name.

Search results are only held in memory and never saved. What is saved comes from the agent's website.
"""
from __future__ import annotations

import html
import re
import threading
from typing import Callable
from urllib.parse import urljoin, urlsplit

import requests

import x_leads
from intrigue_email_enrichment import ContactHTML, host_key, link_kind, public_url, read_public_page
from lead_db import PLATFORM_HOSTS, SHARED_HOSTS, normalize_name

# Sites that list many agents: never one agent's own website.
DIRECTORIES = ("har.com", "yellowpages.com", "yelp.com", "mapquest.com", "bbb.org", "linkedin.com", "facebook.com", "instagram.com",
               "youtube.com", "tiktok.com", "x.com", "twitter.com", "pinterest.com", "fastexpert.com", "ratemyagent.com",
               "homelight.com", "realtytrac.com", "movoto.com", "loopnet.com", "crexi.com", "har.net", "zoominfo.com", "rocketreach.co",
               "expertise.com", "chamberofcommerce.com", "manta.com", "nextdoor.com", "google.com", "bing.com", "wikipedia.org",
               "linktr.ee", "estately.com", "apartments.com", "nar.realtor", "opencorporates.com", "bizapedia.com")
REAL_ESTATE = re.compile(r"real\s*estate|realt(?:or|y)|immobilien", re.I)
BRANDS = {
    "keller williams": (r"keller\s*williams|\bkw\b", ("kw.com", "kwrealty.com")),
    "compass": (r"\bcompass\b", ("compass.com",)),
    "re/max": (r"\bre\s*/?\s*max\b", ("remax.com", "remax.de")),
    "coldwell banker": (r"coldwell\s*banker", ("coldwellbanker.com", "coldwellbankerhomes.com")),
    "century 21": (r"century\s*21", ("century21.com", "century21.de")),
    "exp realty": (r"\bexp\s+realty\b", ("exprealty.com",)),
    "sotheby's": (r"sotheby", ("sothebysrealty.com", "onesothebysrealty.com")),
    "berkshire hathaway": (r"berkshire\s+hathaway|\bbhhs\b", ("bhhs.com",)),
    "douglas elliman": (r"\belliman\b", ("elliman.com",)),
}
# Words in a listing name that are not part of a person's name.
NOT_NAME = set("""the of and at by in with realty realtor realtors real estate agent agents broker brokers brokerage associate associates
    group team office homes home house houses property properties luxury premier elite global international inc llc pllc ltd co company
    residential commercial listing specialist sales licensed certified your my sell buy buyer seller living land
    abr crs gri srs epro sres mba""".split())


def under(host: str, domains) -> bool:
    return any(host == d or host.endswith("." + d) for d in domains)


def is_real_estate(lead: dict[str, str]) -> bool:
    return bool(REAL_ESTATE.search(f"{lead.get('category', '')} {lead.get('company', '')}"))


def needs_own_site(lead: dict[str, str]) -> bool:
    """A real estate agent whose listing has no website, or only a page on a shared platform."""
    if lead.get("email") or not is_real_estate(lead):
        return False
    url = public_url(lead.get("website", ""))
    return not url or under(host_key(url), (*PLATFORM_HOSTS, *SHARED_HOSTS, *DIRECTORIES))


def person_name(company: str) -> list[str]:
    """["jane", "doe"] from "Jane Doe, Realtor - Keller Williams"; [] when it names no clear person."""
    text = company
    for pattern, _ in BRANDS.values():
        text = re.sub(pattern, " | ", text, flags=re.I)
    for part in re.split(r"\s+[-–—|·:]\s*|\s*[|,()]\s*|\s+(?:at|with)\s+|\s+@\s*", text, flags=re.I):
        words = normalize_name(part).split()
        # "The Smith Team" is not a person: any other word next to the name rules the part out,
        # except a job title after it ("Jane Doe Realtor").
        while words and words[-1] in ("realtor", "realtors", "broker", "agent", "realty", "estate", "real", "abr", "crs", "gri"):
            words.pop()
        words = [w for w in words if len(w) > 1]  # middle initials
        if 2 <= len(words) <= 3 and not any(w in NOT_NAME or not w.isalpha() for w in words):
            return words
    return []


def brokerage(lead: dict[str, str]) -> str:
    """Regular expression for the agent's brokerage, or ""."""
    host = host_key(public_url(lead.get("website", "")) or "")
    for pattern, hosts in BRANDS.values():
        if re.search(pattern, lead.get("company", ""), re.I) or (host and under(host, hosts)):
            return pattern
    return ""


def digits(value: str) -> str:
    """The last ten digits of a phone number: the same with and without the country code."""
    number = re.sub(r"\D", "", value or "")
    return number[-10:] if len(number) >= 10 else ""


def cities(lead: dict[str, str], city: str) -> set[str]:
    parts = [normalize_name(p) for p in lead.get("address", "").split(",")[1:]]
    return {c for c in [normalize_name(city), *parts] if len(c) > 3 and not re.search(r"\d", c)
            and c not in ("united states", "usa", "texas", "florida", "california")}


def has_words(text: str, phrase: str) -> bool:
    return f" {phrase} " in f" {text} "


def names_person(text: str, name: list[str]) -> bool:
    """First and last name together, allowing one middle name or initial between them."""
    return bool(re.search(rf"\b{re.escape(name[0])} (?:[a-z]+ )?{re.escape(name[-1])}\b", text))


def belongs_to(lead: dict[str, str], city: str, host: str, title: str, pages: list[str]) -> str:
    """Why this website is the agent's own ("phone" or "name"), or "" when that is not proven."""
    name = person_name(lead.get("company", ""))
    raw = " ".join(pages)
    text = normalize_name(raw)
    known = names_person(text, name) if name else has_words(text, normalize_name(lead.get("company", "")))
    if not known:
        return ""
    letters = re.sub(r"[^a-z]", "", host)
    heading = normalize_name(title)
    # An office's website can show the agent and the same phone number. The agent's own site is
    # also named after them, in its address or its title.
    company = normalize_name(lead.get("company", ""))
    named_after = (name[-1] in letters or names_person(heading, name)) if name else \
        (has_words(heading, company) or re.sub(r"[^a-z]", "", company) in letters)
    if not named_after:
        return ""
    phone = digits(lead.get("phone", ""))
    numbers = {digits(m) for m in re.findall(r"\+?\d[\d\s().\-]{8,18}\d", raw)}
    if phone and phone in numbers:
        return "phone"
    brand = brokerage(lead)
    if (name and brand and name[0] in letters and name[-1] in letters and REAL_ESTATE.search(raw)
            and re.search(brand, raw, re.I) and any(has_words(text, c) for c in cities(lead, city))):
        return "name"
    return ""


def page_text(document: str) -> tuple[str, list[tuple[str, str]]]:
    parser = ContactHTML()
    parser.feed(document)
    # Phone numbers are often only in tel: links.
    phones = " | ".join(href[4:] for href in parser.links if href.lower().startswith("tel:"))
    return " ".join(parser.text) + " | " + phones, list(zip(parser.links, parser.link_text))


def email_is_theirs(email: str, host: str, name: list[str]) -> bool:
    """On the agent's own web address, or an outside mailbox carrying their name (not the web designer's)."""
    local, domain = email.lower().rsplit("@", 1)
    if domain == host or domain.endswith("." + host) or host.endswith("." + domain):
        return True
    return any(len(part) > 2 and part in local for part in name)


class SiteFinder:
    """One paid search per agent, one at a time, and none after the search service refuses."""

    def __init__(self, key: str, city: str, limit: int, get: Callable = requests.get, read: Callable = read_public_page):
        self.key, self.city, self.limit, self.get, self.read = key, city, limit, get, read
        self.lock = threading.Lock()
        self.searches = 0
        self.stopped = ""

    def search(self, query: str) -> list[dict]:
        with self.lock:
            if self.stopped or self.searches >= self.limit:
                return []
            self.searches += 1
            try:
                return x_leads.brave(query, self.key, self.get, count=8)
            except (requests.RequestException, RuntimeError, ValueError) as error:
                # Never print the request itself: only what went wrong.
                self.stopped = str(error) if type(error) is RuntimeError else type(error).__name__
                print(f"Search for agents' own websites stopped: {self.stopped}", flush=True)
                return []

    def find(self, lead: dict[str, str]) -> tuple[str, str]:
        """(website, proof) of the agent's own website, or ("", "")."""
        name = person_name(lead.get("company", ""))
        if not name and not digits(lead.get("phone", "")):
            return "", ""  # nothing to prove ownership with, so don't pay for a search
        who = " ".join(name) if name else re.sub(r'["\s]+', " ", lead["company"]).strip()
        tried: set[str] = set()
        for result in self.search(f'"{who}" {self.city} real estate agent website'):
            url = public_url(str(result.get("url") or ""))
            host = host_key(url) if url else ""
            if not host or host in tried or under(host, (*PLATFORM_HOSTS, *SHARED_HOSTS, *DIRECTORIES)):
                continue
            if len(tried) == 3:
                break
            tried.add(host)
            split = urlsplit(url)
            home = f"{split.scheme}://{split.netloc}/"
            proof = self.check(lead, home, host)
            if proof:
                return home, proof
        return "", ""

    def check(self, lead: dict[str, str], home: str, host: str) -> str:
        """Read the home page, and its contact page when the home page alone proves nothing."""
        try:
            document, final = self.read(home, host)
        except (ValueError, OSError):
            return ""
        text, links = page_text(document)
        found = re.search(r"<title[^>]*>(.*?)</title>", document, re.I | re.S)
        title = html.unescape(found.group(1)) if found else ""
        proof = belongs_to(lead, self.city, host, title, [text])
        if proof:
            return proof
        # A company's site that lists this agent among others is not the agent's own website, so
        # only a site whose home page already names them is looked at further.
        name = person_name(lead.get("company", ""))
        if not name or not names_person(normalize_name(text), name):
            return ""
        for href, label in links:
            page = public_url(urljoin(final, href))
            if page and host_key(page) == host and link_kind(urlsplit(page).path, label) == 0:
                try:
                    return belongs_to(lead, self.city, host, title, [text, page_text(self.read(page, host)[0])[0]])
                except (ValueError, OSError):
                    return ""
        return ""
