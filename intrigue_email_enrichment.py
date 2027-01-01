#!/usr/bin/env python3
"""INTRIGUE Lead Hunter: local-only, published business-email discovery.

Reads the application's existing 20+imported lead CSVs, visits a few public pages
per company, and writes a separate contact CSV. Never sends email. No API key.
"""
from __future__ import annotations

import argparse
import csv
import html
import ipaddress
import os
import re
import socket
import sys
import tempfile
import time
import unicodedata
from datetime import datetime, timezone
from html.parser import HTMLParser
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import unquote, urljoin, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

import lead_db

ROOT = Path(__file__).resolve().parent
DATA = Path(os.environ.get("LEAD_HUNTER_DATA") or ROOT / "lead_data")
DEST = DATA / "intrigue_email_contacts.csv"
COLUMNS = ["lead_number", "company", "website", "email", "source_url", "contact_type", "status", "checked_at", "notes"]
EMAIL = re.compile(r"(?<![\w.+-])([A-Z0-9][A-Z0-9._%+\-]{0,62}@[A-Z0-9][A-Z0-9.\-]{1,250}\.[A-Z]{2,24})(?![\w.-])", re.I)
GENERIC = {"info", "kontakt", "contact", "hello", "office", "service", "support", "sales", "mail", "team", "anfrage", "anfragen", "reception", "booking", "bookings", "customer", "kundenservice", "verwaltung", "admin"}
# Contact, about and legal pages in the languages of the markets searched, matched against the
# link's address AND its visible text (Asian sites often use /page-12 with the text お問い合わせ).
CONTACT_WORDS = ("kontakt", "contact", "inquiry", "enquiry", "toiawase", "otoiawase", "lianxi",
                 "お問い合わせ", "お問合せ", "問い合わせ", "問合せ", "联系", "聯繫", "聯絡", "联络", "문의", "연락처", "오시는",
                 "ติดต่อ", "hubungi", "liên hệ", "lien-he", "lienhe", "kontak", "makipag-ugnayan")
OTHER_WORDS = ("impressum", "about", "ueber-uns", "uber-uns", "legal", "team", "company", "profile", "access",
               "会社概要", "会社案内", "企業情報", "特定商取引", "关于我们", "關於我們", "公司简介", "公司介紹", "회사소개", "회사 소개",
               "เกี่ยวกับ", "tentang", "về chúng", "gioi-thieu", "tungkol")
# Addresses written so that bots miss them: info[at]x.com, info (at) x.com, info＠x.co.jp (full width).
AT_WORDS = re.compile(r"\s*(?:\[\s*at\s*\]|\(\s*at\s*\)|\{\s*at\s*\}|\[@\]|\(@\))\s*", re.I)
# Japanese sites often write info★example.co.jp ("replace ★ with @"); only directly between address parts.
AT_STARS = re.compile(r"(?<=[A-Za-z0-9._-])[★☆◎●](?=[A-Za-z0-9-]+\.[A-Za-z])")
DOT_WORDS = re.compile(r"\s*(?:\[\s*dot\s*\]|\(\s*dot\s*\))\s*", re.I)
# Brokerages whose terms forbid automated reading of their pages: never opened for emails.
NO_READ_HOSTS = ("compass.com", "kw.com", "kwrealty.com")
BAD_ENDINGS = (".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".js", ".css", ".woff", ".pdf")


def public_url(raw: str) -> str | None:
    try:
        p = urlsplit(raw.strip())
        if p.scheme not in ("https", "http") or not p.hostname or p.username or p.password:
            return None
        host = p.hostname.lower().strip(".")
        if host in ("localhost",) or host.endswith((".local", ".localhost", ".internal", ".test", ".invalid")):
            return None
        if "." not in host:
            return None
        port = p.port
        if port is not None and port not in (80, 443):
            return None
        # Reject literal private/link-local addresses. DNS-resolved addresses are
        # checked separately immediately before each request.
        try:
            ip = ipaddress.ip_address(host)
            if not ip.is_global:
                return None
        except ValueError:
            pass
        return urlunsplit((p.scheme, p.netloc, p.path or "/", p.query, ""))
    except (ValueError, TypeError):
        return None


def host_key(url: str) -> str:
    return (urlsplit(url).hostname or "").lower().removeprefix("www.")


def hostname_is_public(host: str, port: int = 443) -> bool:
    try:
        addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
        return bool(addresses) and all(ipaddress.ip_address(item[4][0]).is_global for item in addresses)
    except (OSError, ValueError):
        return False


class SafeRedirects(HTTPRedirectHandler):
    def __init__(self, domain: str):
        self.domain = domain

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        url = public_url(newurl)
        if not url or host_key(url) != self.domain:
            raise URLError("Redirect outside original business website blocked")
        p = urlsplit(url)
        if not hostname_is_public(p.hostname or "", p.port or (443 if p.scheme == "https" else 80)):
            raise URLError("Unsafe redirect blocked")
        return super().redirect_request(req, fp, code, msg, headers, url)


class ContactHTML(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.text: list[str] = []
        self.links: list[str] = []
        self.link_text: list[str] = []
        self.mailto: list[str] = []
        self.silent = 0
        self.in_link = False

    def handle_starttag(self, tag, attrs):
        if tag in ("script", "style", "svg", "noscript"):
            self.silent += 1
        if tag == "a":
            values = dict(attrs)
            href = values.get("href", "") or ""
            if href.lower().startswith("mailto:"):
                self.mailto.append(unquote(href[7:].split("?", 1)[0]))
            else:
                self.links.append(href)
                self.link_text.append(" ".join(filter(None, [values.get("title") or "", values.get("aria-label") or ""])))
                self.in_link = True
        if tag == "img" and self.in_link and self.link_text:
            self.link_text[-1] += " " + (dict(attrs).get("alt") or "")

    def handle_endtag(self, tag):
        if tag in ("script", "style", "svg", "noscript") and self.silent > 0:
            self.silent -= 1
        if tag == "a":
            self.in_link = False

    def handle_data(self, data):
        if not self.silent:
            self.text.append(data)
            if self.in_link and self.link_text:
                self.link_text[-1] += " " + data


def readable_emails(text: str) -> set[str]:
    """Emails in page text, also full-width (ｉｎｆｏ＠ｘ．ｊｐ) and written as info[at]x[dot]com."""
    text = unicodedata.normalize("NFKC", text)
    text = DOT_WORDS.sub(".", AT_STARS.sub("@", AT_WORDS.sub("@", text)))
    return {m.group(1).lower() for m in EMAIL.finditer(text)}


def link_kind(path: str, label: str) -> int | None:
    """0 for a contact page, 1 for an about or legal page, None for other pages."""
    words = (unquote(path) + " " + label).casefold()
    if any(word in words for word in CONTACT_WORDS):
        return 0
    if any(word in words for word in OTHER_WORDS):
        return 1
    return None


def collect_candidates(url: str, document: str) -> tuple[set[str], list[str]]:
    parser = ContactHTML()
    parser.feed(document)
    text = html.unescape(" ".join(parser.text))
    emails = readable_emails(text)
    for field in parser.mailto:
        emails.update(readable_emails(field))
    emails = {email.strip(".,;:") for email in emails if not email.lower().endswith(BAD_ENDINGS)}
    ranked: list[tuple[int, int, str]] = []
    for href, label in zip(parser.links, parser.link_text):
        absolute = public_url(urljoin(url, href))
        if absolute and host_key(absolute) == host_key(url):
            kind = link_kind(urlsplit(absolute).path, label)
            if kind is not None and absolute not in (r[2] for r in ranked):
                legal = 0 if "impressum" in absolute.lower() else 1
                ranked.append((kind * 2 + (legal if kind else 0), len(absolute), absolute))
    links = [absolute for _, _, absolute in sorted(ranked)]
    return emails, links


def read_public_page(url: str, domain: str) -> tuple[str, str]:
    valid = public_url(url)
    if not valid or host_key(valid) != domain:
        raise ValueError("Unsafe website address")
    p = urlsplit(valid)
    if not hostname_is_public(p.hostname or "", p.port or (443 if p.scheme == "https" else 80)):
        raise ValueError("Website host is not a public Internet address")
    opener = build_opener(SafeRedirects(domain))
    req = Request(valid, headers={"User-Agent": "INTRIGUE-LeadHunter-Research/1.0 (public website contact lookup)", "Accept": "text/html,application/xhtml+xml"})
    # 20 s: sites far away (Asia from Europe) often needed longer than the old 9 s and were skipped as unreadable.
    with opener.open(req, timeout=20) as response:
        kind = response.headers.get("Content-Type", "").lower()
        if "html" not in kind:
            raise ValueError("Page is not HTML")
        final_url = response.geturl()
        if host_key(final_url) != domain:
            raise ValueError("Unexpected external redirect")
        # Large pages (lots of built-in scripts) used to be skipped entirely; read the first 3 MB instead.
        raw = response.read(3_000_000)
        charset = response.headers.get_content_charset() or "utf-8"
        return raw.decode(charset, errors="replace"), final_url


def classify(address: str, domain: str) -> tuple[str, str]:
    local, email_domain = address.rsplit("@", 1)
    generic = local in GENERIC or local.startswith(("info.", "kontakt.", "contact."))
    category = "generic" if generic else "named_or_role"
    status = "published_unverified" if email_domain == domain or email_domain.endswith("." + domain) else "external_domain_review"
    return category, status


def load_leads(only: str = "") -> list[dict[str, str]]:
    conn = lead_db.connect()
    try:
        return [{k: "" if v is None else str(v) for k, v in row.items()} for row in
                (lead_db.list_some_prospects(conn, [only]) if only else lead_db.list_prospects(conn))]
    finally:
        conn.close()


def load_existing() -> list[dict[str, str]]:
    if not DEST.exists():
        return []
    with DEST.open("r", encoding="utf-8-sig", newline="") as f:
        return list(csv.DictReader(f))


def save_rows(rows: list[dict[str, str]]) -> None:
    DATA.mkdir(parents=True, exist_ok=True)
    # Atomic replacement. Originals (all lead/source/review CSVs) are untouched.
    fd, name = tempfile.mkstemp(prefix="contacts_", suffix=".tmp", dir=DATA)
    try:
        with os.fdopen(fd, "w", encoding="utf-8-sig", newline="") as f:
            writer = csv.DictWriter(f, fieldnames=COLUMNS, extrasaction="ignore")
            writer.writeheader()
            writer.writerows(rows)
        # On Windows the replace fails while another program reads the file; retry briefly.
        for attempt in range(50):
            try:
                os.replace(name, DEST)
                break
            except PermissionError:
                if attempt == 49:
                    raise
                time.sleep(0.2)
    finally:
        if os.path.exists(name):
            os.unlink(name)


def scan(lead: dict[str, str]) -> tuple[list[dict[str, str]], bool]:
    site = lead.get("website", "").strip()
    started = datetime.now(timezone.utc).isoformat()
    base = {"lead_number": lead["lead_number"], "company": lead.get("company", ""), "website": site, "email": "", "source_url": "", "contact_type": "", "status": "", "checked_at": started, "notes": ""}
    url = public_url(site)
    if not url:
        return [{**base, "status": "no_public_website", "notes": "No usable public company website"}], True
    domain = host_key(url)
    if any(domain == host or domain.endswith("." + host) for host in NO_READ_HOSTS):
        return [{**base, "status": "not_found", "notes": "Brokerage page not opened: its terms forbid automated reading"}], True
    targets = [url]
    # Prioritize contact/legal links, avoiding full-site crawling.
    discovered: list[str] = []
    found: dict[str, dict[str, str]] = {}
    fetched = 0
    failures = []
    while targets and fetched < 5 and len(failures) < 8:
        page = targets.pop(0)
        if page in discovered:
            continue
        discovered.append(page)
        try:
            document, final_url = read_public_page(page, domain)
            fetched += 1
            addresses, links = collect_candidates(final_url, document)
            for address in addresses:
                if address in found:
                    continue
                ctype, status = classify(address, domain)
                found[address] = {**base, "email": address, "source_url": final_url, "contact_type": ctype, "status": status, "notes": "Found in public HTML or mailto link; deliverability not verified"}
            for link in links:
                if link not in targets and link not in discovered:
                    targets.append(link)
            # If the site's menu is JS-only, try common contact/legal URLs (German, English, Asian sites).
            if page == url and not targets:
                targets.extend(urljoin(url, p) for p in ("/contact", "/kontakt", "/impressum", "/contact-us", "/inquiry", "/company"))
        except (ValueError, HTTPError, URLError, OSError, UnicodeError) as exc:
            failures.append(str(exc)[:125])
        time.sleep(0.2)
    if found:
        return sorted(found.values(), key=lambda row: (row["contact_type"] != "generic", row["status"] != "published_unverified", row["email"]))[:12], True
    if fetched:
        return [{**base, "status": "not_found", "notes": f"Read {fetched} public page(s); no plain-text email visible"}], True
    return [{**base, "status": "site_unavailable", "notes": (failures[0] if failures else "No readable website page")[:180]}], False


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="Find publicly listed business emails for INTRIGUE prospects; never send email")
    selection = parser.add_mutually_exclusive_group(required=True)
    selection.add_argument("--lead-id", help="One exact prospect record ID, e.g. 4 or imp-...")
    selection.add_argument("--limit", type=int, help="Scan first N prospects, maximum 30")
    selection.add_argument("--all", action="store_true", help="Scan the complete local lead list")
    args = parser.parse_args(argv)
    if args.limit is not None and not 1 <= args.limit <= 30:
        parser.error("--limit must be between 1 and 30")
    leads = load_leads(args.lead_id or "")
    if args.lead_id:
        leads = [row for row in leads if row["lead_number"] == args.lead_id]
        if not leads:
            print("Lead ID not found in local CSVs", file=sys.stderr)
            return 2
    elif args.limit:
        leads = leads[:args.limit]
    prior = load_existing()
    other = prior
    for idx, lead in enumerate(leads, 1):
        rows, okay = scan(lead)
        if okay:
            other = [row for row in other if row.get("lead_number") != lead["lead_number"]] + rows
            save_rows(other)
        print(f"[{idx}/{len(leads)}] {lead.get('company','(unnamed)')}: {len([r for r in rows if r['email']])} email(s), {rows[0]['status']}; {'saved' if okay else 'previous results kept'}", flush=True)
    print(f"Output: {DEST}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
