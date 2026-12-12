"""Website research for Lead Hunter: a small, polite crawler plus evidence-backed signals.

crawl(url)            reads the homepage and up to five relevant pages on the same site
                      (contact, services, booking, about, careers, prices/FAQ), honouring
                      robots.txt, with a delay between requests and size limits.
detect_signals(site)  turns what was read into named signals. Every present signal carries
                      the page URL and a short literal quote from that page, so a person can
                      check it, or, for technical signals, a plain description of what was seen.

Nothing here sends data anywhere except HTTP GET requests to the business's own website.
"""
from __future__ import annotations

import ipaddress
import re
import socket
import time
from dataclasses import dataclass, field
from datetime import datetime, timezone
from html.parser import HTMLParser
from urllib import robotparser
from urllib.parse import urljoin, urlsplit, urlunsplit

import requests

USER_AGENT = "INTRIGUE-LeadHunter-Research/0.2 (+https://intriguestudios.de)"
MAX_PAGES = 6
MAX_BYTES = 400_000
TEXT_LIMIT = 12_000
DELAY_SECONDS = 0.8
TIMEOUT = (5, 15)

# Which secondary pages to read, best first. Matched against the link path and text.
PAGE_KINDS = (
    ("contact", ("kontakt", "contact", "anfahrt", "inquiry", "お問い合わせ", "問い合わせ", "联系", "聯絡", "문의", "연락처", "ติดต่อ", "hubungi", "liên hệ")),
    ("services", ("leistungen", "leistung", "services", "service", "angebot", "produkte", "products", "behandlungen")),
    ("booking", ("termin", "booking", "buchen", "reserv", "appointment", "online-termin")),
    ("about", ("ueber-uns", "uber-uns", "über-uns", "about", "team", "unternehmen", "wir", "会社概要", "会社案内", "关于我们", "關於我們", "회사소개", "เกี่ยวกับ", "tentang")),
    ("careers", ("karriere", "jobs", "stellen", "career", "ausbildung")),
    ("prices", ("preise", "prices", "pricing", "faq", "haeufige", "häufige")),
)
SKIP_PATH = re.compile(r"\.(pdf|jpe?g|png|gif|webp|svg|zip|docx?|xlsx?|mp4|mp3)$|impressum|datenschutz|privacy|agb|cookie", re.I)


# ---------------------------------------------------------------- safety

def host_is_public(host: str, port: int) -> bool:
    """Deny local and private destinations (resolves DNS). Not a replacement for an egress firewall."""
    host = (host or "").lower()
    if not host or host == "localhost" or host.endswith((".localhost", ".local", ".lan", ".internal")):
        return False
    try:
        addresses = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError, OSError):
        return False
    return bool(addresses) and all(ipaddress.ip_address(entry[4][0]).is_global for entry in addresses)


def safe_url(url: str) -> bool:
    try:
        split = urlsplit(url)
    except ValueError:
        return False
    if split.scheme not in ("http", "https") or not split.hostname or split.username or split.password:
        return False
    return host_is_public(split.hostname, split.port or (443 if split.scheme == "https" else 80))


TRANSIENT = {"ReadTimeout", "ConnectTimeout", "ConnectionError", "ChunkedEncodingError", "Timeout"}
BLOCKED = {"http_403", "http_429"}


def retry_after_hours(status: str) -> float | None:
    """None when the outcome is final and can be scored; otherwise when to try again."""
    if status in TRANSIENT or status.startswith("http_5"):
        return 6
    if status in BLOCKED:
        return 24 * 7
    return None


def site_key(url: str) -> str:
    host = (urlsplit(url).hostname or "").lower()
    return host[4:] if host.startswith("www.") else host


# ---------------------------------------------------------------- parsing

class PageParser(HTMLParser):
    SKIP = {"script", "style", "svg", "noscript", "template"}

    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self._skip = 0
        self._link: dict | None = None
        self.text: list[str] = []
        self.links: list[dict] = []
        self.resources: list[str] = []   # script/iframe/link sources
        self.forms: list[dict] = []
        self.meta: dict[str, str] = {}
        self.lang = ""
        self.title = ""
        self._in_title = False
        self.video_tags = 0

    def handle_starttag(self, tag, attrs):
        a = {k.lower(): (v or "") for k, v in attrs}
        if tag in self.SKIP:
            self._skip += 1
            if tag == "script" and a.get("src"):
                self.resources.append(a["src"])
            return
        if tag == "html":
            self.lang = a.get("lang", "")[:10]
        elif tag == "title":
            self._in_title = True
        elif tag == "meta":
            name = (a.get("name") or a.get("property") or "").lower()
            if name:
                self.meta[name] = a.get("content", "")[:300]
        elif tag == "a":
            self._link = {"href": a.get("href", ""), "text": ""}
            self.links.append(self._link)
        elif tag in ("iframe", "embed", "source"):
            if a.get("src"):
                self.resources.append(a["src"])
        elif tag == "link" and a.get("href"):
            self.resources.append(a["href"])
        elif tag == "video":
            self.video_tags += 1
        elif tag == "form":
            self.forms.append({"action": a.get("action", ""), "fields": [], "textarea": False})
        elif tag in ("input", "select") and self.forms:
            self.forms[-1]["fields"].append((a.get("name") or a.get("type") or "")[:40].lower())
        elif tag == "textarea" and self.forms:
            self.forms[-1]["textarea"] = True
        if tag in ("p", "div", "li", "br", "h1", "h2", "h3", "h4", "h5", "tr", "td", "th", "section", "article",
                   "header", "footer", "nav", "aside", "main", "label", "button", "dt", "dd", "table", "ul", "ol"):
            self.text.append("\n")
        elif tag in ("a", "span", "strong", "em", "b", "img"):
            self.text.append(" ")

    def handle_endtag(self, tag):
        if tag in self.SKIP:
            self._skip = max(0, self._skip - 1)
        elif tag == "a":
            self._link = None
        elif tag == "title":
            self._in_title = False

    def handle_data(self, data):
        if self._skip or not data.strip():
            return
        if self._in_title:
            self.title += data.strip()
            return
        self.text.append(data)
        if self._link is not None:
            self._link["text"] = (self._link["text"] + " " + data.strip())[:120]


@dataclass
class Page:
    url: str
    kind: str
    title: str = ""
    text: str = ""
    links: list[dict] = field(default_factory=list)
    resources: list[str] = field(default_factory=list)
    forms: list[dict] = field(default_factory=list)
    meta: dict[str, str] = field(default_factory=dict)
    lang: str = ""
    video_tags: int = 0

    def excerpt(self) -> dict:
        return {"url": self.url, "kind": self.kind, "title": self.title, "excerpt": self.text}


@dataclass
class Site:
    website: str
    status: str
    pages: list[Page] = field(default_factory=list)
    final_url: str = ""
    fetched_at: str = ""


def parse_html(url: str, kind: str, html: str) -> Page:
    parser = PageParser()
    try:
        parser.feed(html)
    except Exception:  # malformed HTML: keep what was parsed
        pass
    lines = (" ".join(chunk.split()) for chunk in "".join(parser.text).split("\n"))
    text = "\n".join(line for line in lines if line)[:TEXT_LIMIT]
    return Page(url=url, kind=kind, title=" ".join(parser.title.split())[:200], text=text,
                links=parser.links, resources=parser.resources, forms=parser.forms,
                meta=parser.meta, lang=parser.lang, video_tags=parser.video_tags)


# ---------------------------------------------------------------- fetching

class Fetcher:
    def __init__(self, session: requests.Session | None = None, delay: float = DELAY_SECONDS):
        self.session = session or requests.Session()
        self.session.headers.update({"User-Agent": USER_AGENT, "Accept-Language": "de,en;q=0.8"})
        self.delay = delay
        self._robots: dict[str, robotparser.RobotFileParser | None] = {}
        self._last = 0.0

    def _wait(self):
        pause = self.delay - (time.monotonic() - self._last)
        if pause > 0:
            time.sleep(pause)
        self._last = time.monotonic()

    def get(self, url: str, accept_text: bool = False) -> tuple[str, str, str]:
        """Return (final_url, body, status). Follows up to 4 redirects, checking every hop."""
        current = url
        for _ in range(5):
            if not safe_url(current):
                return current, "", "unsafe_url"
            self._wait()
            try:
                with self.session.get(current, timeout=TIMEOUT, stream=True, allow_redirects=False) as response:
                    if response.status_code in (301, 302, 303, 307, 308):
                        location = response.headers.get("location", "")
                        if not location:
                            return current, "", "bad_redirect"
                        current = urljoin(current, location)
                        continue
                    if response.status_code >= 400:
                        return current, "", f"http_{response.status_code}"
                    kind = response.headers.get("content-type", "").lower()
                    if "html" not in kind and not (accept_text and "text/plain" in kind):
                        return current, "", "not_html"
                    data = bytearray()
                    for chunk in response.iter_content(16384):
                        data.extend(chunk)
                        if len(data) >= MAX_BYTES:
                            break
                    return current, bytes(data).decode(response.encoding or "utf-8", errors="replace"), "read"
            except requests.RequestException as error:
                return current, "", type(error).__name__
        return current, "", "too_many_redirects"

    def allowed(self, url: str) -> bool:
        split = urlsplit(url)
        origin = f"{split.scheme}://{split.netloc}"
        if origin not in self._robots:
            final, body, status = self.get(origin + "/robots.txt", accept_text=True)
            parser = None
            if status == "read" and site_key(final) == site_key(origin):
                parser = robotparser.RobotFileParser()
                parser.parse(body.splitlines())
            self._robots[origin] = parser
        rules = self._robots[origin]
        return rules is None or rules.can_fetch(USER_AGENT, url)


def normalise_link(base: str, href: str) -> str:
    href = (href or "").strip()
    if not href or href.startswith(("mailto:", "tel:", "javascript:", "#", "data:")):
        return ""
    split = urlsplit(urljoin(base, href))
    if split.scheme not in ("http", "https"):
        return ""
    return urlunsplit((split.scheme, split.netloc.lower(), split.path or "/", split.query, ""))


def choose_pages(home: Page, limit: int) -> list[tuple[str, str]]:
    base = site_key(home.url)
    seen = {home.url.rstrip("/")}
    chosen: list[tuple[str, str]] = []
    for kind, words in PAGE_KINDS:
        best = None
        for link in home.links:
            url = normalise_link(home.url, link["href"])
            if not url or site_key(url) != base or url.rstrip("/") in seen or SKIP_PATH.search(urlsplit(url).path):
                continue
            haystack = (urlsplit(url).path + " " + link["text"]).lower()
            if any(word in haystack for word in words):
                best = url
                break
        if best:
            seen.add(best.rstrip("/"))
            chosen.append((kind, best))
        if len(chosen) >= limit:
            break
    return chosen


def crawl(website: str, fetcher: Fetcher | None = None, max_pages: int = MAX_PAGES) -> Site:
    stamp = datetime.now(timezone.utc).isoformat()
    website = (website or "").strip()
    if not website:
        return Site(website, "no_website", fetched_at=stamp)
    if not website.startswith(("http://", "https://")):
        website = "https://" + website
    if not safe_url(website):
        return Site(website, "unsafe_or_unreachable_url", fetched_at=stamp)
    fetcher = fetcher or Fetcher()
    if not fetcher.allowed(website):
        return Site(website, "robots_disallowed", fetched_at=stamp)
    final, html, status = fetcher.get(website)
    if status != "read":
        return Site(website, status, fetched_at=stamp)
    home = parse_html(final, "home", html)
    site = Site(website, "read", [home], final, stamp)
    for kind, url in choose_pages(home, max_pages - 1):
        if not fetcher.allowed(url):
            continue
        final_sub, body, sub_status = fetcher.get(url)
        if sub_status == "read" and site_key(final_sub) == site_key(final):
            site.pages.append(parse_html(final_sub, kind, body))
    return site


# ---------------------------------------------------------------- signals

@dataclass
class Signal:
    id: str
    label: str
    present: bool
    url: str = ""
    quote: str = ""      # literal text from the page (verifiable), or ""
    detail: str = ""     # what was observed, for technical signals

    def as_dict(self) -> dict:
        return {k: v for k, v in self.__dict__.items() if v not in ("", None) or k in ("id", "present")}


def quote_around(text: str, match: re.Match, max_words: int = 22) -> str:
    """The sentence (or line) containing the match, trimmed to max_words around it."""
    separators = ("\n", ". ", "! ", "? ")
    starts = [text.rfind(s, 0, match.start()) + len(s) for s in separators if text.rfind(s, 0, match.start()) != -1]
    start = max(starts, default=0)
    ends = [text.find(s, match.end()) + 1 for s in separators if text.find(s, match.end()) != -1]
    end = min(ends, default=len(text))
    sentence = " ".join(text[start:end].split()).strip()
    words = sentence.split()
    if len(words) <= max_words:
        return sentence
    hit = " ".join(match.group(0).split()).split()[0] if match.group(0).split() else ""
    index = next((i for i, w in enumerate(words) if hit.lower() in w.lower()), 0)
    first = max(0, min(index - max_words // 3, len(words) - max_words))
    return " ".join(words[first:first + max_words])


def find_text(site: Site, pattern: re.Pattern, kinds: tuple[str, ...] | None = None) -> tuple[str, str]:
    for page in site.pages:
        if kinds and page.kind not in kinds:
            continue
        match = pattern.search(page.text)
        if match:
            return page.url, quote_around(page.text, match)
    return "", ""


def find_resource(site: Site, hosts: tuple[str, ...]) -> tuple[str, str]:
    for page in site.pages:
        for item in page.resources + [link["href"] for link in page.links]:
            lowered = item.lower()
            for host in hosts:
                if host in lowered:
                    return page.url, host
    return "", ""


R = lambda p: re.compile(p, re.I)  # noqa: E731

BOOKING_TOOLS = ("calendly.com", "doctolib", "shore.com", "treatwell", "etermin", "terminland", "simplybook",
                 "timify", "bookingkit", "acuityscheduling", "opentable", "resmio", "quandoo", "salonized",
                 "planity", "termin-direkt", "samedi", "jameda", "studiobookr", "booksy", "fresha")
CHAT_TOOLS = ("intercom", "tawk.to", "crisp.chat", "zdassets", "zendesk", "livechatinc", "userlike", "smartsupp",
              "tidio", "js.hs-scripts", "drift.com", "chatbase", "botpress", "moin.ai", "landbot")
VIDEO_HOSTS = ("youtube.com/embed", "youtube-nocookie", "player.vimeo", "wistia", "vimeo.com/", "youtu.be")
SOCIAL_HOSTS = ("instagram.com", "facebook.com", "tiktok.com", "linkedin.com", "youtube.com", "xing.com")

PATTERNS = {
    "online_booking_text": R(r"online[\s-]?(termin|buch)|jetzt (termin )?buchen|termin online|book (an appointment )?online|online booking"),
    "phone_booking": R(r"termin\w*\s+(\w+\s+){0,4}(telefonisch|per telefon|unter der (telefon)?nummer)|"
                       r"rufen sie uns (gerne )?an|(telefonisch|per telefon)\s+(\w+\s+){0,3}(termin|vereinbar|erreich)|"
                       r"nach (telefonischer )?vereinbarung|call us (to|for)"),
    "quote_request": R(r"angebot anfordern|kostenvoranschlag|kostenlose[sn]? angebot|unverbindliche[sn]? angebot|"
                       r"angebot einholen|anfrage (senden|stellen)|preisanfrage|request a quote|get a quote|"
                       r"(fotos|bilder|schadensbilder)\s+(\w+\s+){0,3}(senden|schicken|zusenden)|senden sie uns (\w+\s+){0,2}(fotos|bilder)"),
    "hiring": R(r"stellenangebot|wir suchen (dich|sie|verstärkung|ab sofort)|(ausbildung|job)s? bei uns|"
                r"karriere bei|offene stellen|(m/w/d)|we.?re hiring|we are hiring|now hiring|hiring now|join our team|aushilfe gesucht|"
                r"nous recrutons|on recrute"),
    "multi_location": R(r"\b(unsere|alle) (standorte|filialen|niederlassungen|praxen|studios)\b|weitere[rn]? standort|"
                        r"\b\d+ standorte\b|our locations"),
    "online_shop": R(r"warenkorb|in den warenkorb|zur kasse|onlineshop|online-shop|add to cart|checkout"),
    "customer_portal": R(r"kundenportal|kundenlogin|kunden-login|mein konto|patientenportal|customer portal|log ?in to your account"),
    "faq": R(r"häufig gestellte fragen|haeufig gestellte fragen|\bfaq\b|frequently asked"),
    "opening_hours": R(r"öffnungszeiten|oeffnungszeiten|sprechzeiten|opening hours|geschäftszeiten"),
    "emergency_service": R(r"notdienst|notfallservice|24/7|24 stunden (am tag |täglich )?(erreichbar|für sie da|im einsatz|service)|"
                           r"rund um die uhr (erreichbar|für sie|im einsatz)|emergency (service|call)"),
    "testimonials": R(r"kundenstimmen|bewertungen|rezensionen|erfahrungsberichte|testimonials|was unsere kunden"),
    "newsletter": R(r"newsletter"),
}
COPYRIGHT = re.compile(r"(?:©|&copy;|copyright)\s*(?:\d{4}\s*[-–]\s*)?((?:19|20)\d{2})", re.I)
OLD_BUILDERS = ("jimdo", "homepage-baukasten", "1&1", "ionos", "strato", "webnode", "frontpage", "joomla! 1", "typo3 cms 6")


def detect_signals(site: Site, now_year: int | None = None) -> list[Signal]:
    now_year = now_year or datetime.now(timezone.utc).year
    signals: list[Signal] = []

    def text_signal(sid: str, label: str, pattern_key: str, kinds=None):
        url, quote = find_text(site, PATTERNS[pattern_key], kinds)
        signals.append(Signal(sid, label, bool(url), url, quote))

    if not site.pages:
        if site.status == "SSLError":
            return [Signal("ssl_error", "Security certificate error", True, site.website, "",
                           "Browsers warn visitors that the connection is not secure")]
        return [Signal("website_unreadable", "Website could not be read", True, site.website, "", site.status)]

    home = site.pages[0]
    url, tool = find_resource(site, BOOKING_TOOLS)
    if url:
        signals.append(Signal("online_booking", "Online booking available", True, url, "", f"Booking tool on the page: {tool}"))
    else:
        url, quote = find_text(site, PATTERNS["online_booking_text"])
        signals.append(Signal("online_booking", "Online booking available", bool(url), url, quote))
    text_signal("phone_booking", "Appointments or enquiries by phone", "phone_booking")
    text_signal("quote_request", "Customers request quotes or send details", "quote_request")

    form_page = next((p for p in site.pages for f in p.forms if f["textarea"]), None)
    signals.append(Signal("contact_form", "Contact form on the website", form_page is not None,
                          form_page.url if form_page else "", "", "A form with a message field" if form_page else ""))

    url, tool = find_resource(site, CHAT_TOOLS)
    signals.append(Signal("chat_widget", "Live chat or chatbot", bool(url), url, "", f"Chat tool: {tool}" if url else ""))
    url, _ = find_resource(site, ("wa.me/", "api.whatsapp.com", "whatsapp.com/send"))
    signals.append(Signal("whatsapp_contact", "WhatsApp contact offered", bool(url), url, "", "WhatsApp link" if url else ""))

    text_signal("hiring", "Currently hiring", "hiring")
    text_signal("multi_location", "Several locations", "multi_location")
    text_signal("online_shop", "Online shop", "online_shop")
    text_signal("customer_portal", "Customer login or portal", "customer_portal")
    text_signal("faq", "FAQ section", "faq")
    text_signal("emergency_service", "Emergency or 24/7 service", "emergency_service")
    text_signal("opening_hours", "Publishes opening hours", "opening_hours")
    text_signal("testimonials", "Shows customer reviews", "testimonials")

    url, host = find_resource(site, VIDEO_HOSTS)
    video_page = url or next((p.url for p in site.pages if p.video_tags), "")
    signals.append(Signal("video_content", "Video on the website", bool(video_page), video_page, "",
                          f"Embedded video ({host or 'video tag'})" if video_page else ""))
    socials = sorted({h.split(".")[0] for p in site.pages for l in p.links for h in SOCIAL_HOSTS if h in l["href"].lower()})
    signals.append(Signal("social_profiles", "Links to social profiles", bool(socials), home.url if socials else "", "",
                          ", ".join(socials)))

    # Technical quality of the website itself.
    https = urlsplit(site.final_url or home.url).scheme == "https"
    signals.append(Signal("no_https", "Website not served over HTTPS", not https, home.url, "",
                          "Homepage loads over plain http" if not https else ""))
    viewport = any("viewport" in p.meta for p in site.pages)
    signals.append(Signal("not_mobile_friendly", "No mobile layout declared", not viewport, home.url, "",
                          "No viewport meta tag on the homepage" if not viewport else ""))
    years = [int(m.group(1)) for p in site.pages for m in COPYRIGHT.finditer(p.text)]
    latest = max(years) if years else None
    old = latest is not None and latest <= now_year - 3
    signals.append(Signal("outdated_site", "Website looks outdated", old, home.url, "",
                          f"Latest copyright year on the site: {latest}" if old else ""))
    generator = next((p.meta.get("generator", "") for p in site.pages if p.meta.get("generator")), "")
    builder = generator.lower()
    signals.append(Signal("site_builder", "Built with a website builder or CMS", bool(generator), home.url if generator else "",
                          "", f"Generator: {generator}" if generator else ""))
    signals.append(Signal("legacy_builder", "Built with a basic website builder", any(b in builder for b in OLD_BUILDERS),
                          home.url, "", f"Generator: {generator}" if any(b in builder for b in OLD_BUILDERS) else ""))
    words = sum(len(p.text.split()) for p in site.pages)
    thin = words < 400
    signals.append(Signal("thin_content", "Very little information on the website", thin, home.url, "",
                          f"About {words} words across {len(site.pages)} pages" if thin else ""))
    english = home.lang.lower().startswith("en") or any(
        re.search(r"/en(/|$)|lang=en", l["href"].lower()) for l in home.links)
    signals.append(Signal("english_version", "English version available", english, home.url if english else "", "",
                          "English page or language switch" if english else ""))
    return signals


def signals_by_id(signals: list[Signal | dict]) -> dict[str, dict]:
    return {(s.id if isinstance(s, Signal) else s["id"]): (s.as_dict() if isinstance(s, Signal) else s) for s in signals}
