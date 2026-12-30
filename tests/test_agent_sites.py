"""Finding a real estate agent's own website. No network: searches and pages are made up."""
import csv
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import agent_sites as sites
import intrigue_discovery_emails
import intrigue_email_enrichment as finder

JANE = {"company": "Jane Doe - Keller Williams Realty", "category": "Real estate agent", "phone": "+1 214-555-0147",
        "address": "1 Main St, Dallas, TX 75201, United States", "website": "https://janedoe.kw.com/", "email": ""}


def page(title: str, body: str) -> str:
    return f"<html><head><title>{title}</title></head><body>{body}</body></html>"


OWN = page("Jane Doe | Dallas Homes", "Jane Doe <a href='tel:+12145550147'>Call</a> <a href='/contact'>Contact</a>")


def make(pages: dict[str, str], urls: list[str], **kw):
    def read(url, host):
        if url not in pages:
            raise ValueError("not there")
        return pages[url], url
    search = mock.patch.object(sites.x_leads, "brave", lambda *a, **k: [{"url": u} for u in urls])
    return sites.SiteFinder("key", "Dallas", kw.get("limit", 10), read=read), search


class Names(unittest.TestCase):
    def test_person_names(self):
        for company, name in [("Jane Doe - Keller Williams Realty", ["jane", "doe"]), ("Sarah Lee, eXp Realty", ["sarah", "lee"]),
                              ("Federico Fernández | Compass", ["federico", "fernandez"]), ("Jane Doe Keller Williams", ["jane", "doe"]),
                              ("Jane Q. Doe, Realtor", ["jane", "doe"]), ("Jane Doe Realtor", ["jane", "doe"]),
                              ("The Smith Team at Keller Williams", []), ("Sunrise Homes", []), ("Compass", [])]:
            self.assertEqual(sites.person_name(company), name, company)

    def test_only_agents_without_a_site_of_their_own(self):
        self.assertTrue(sites.needs_own_site(JANE))
        self.assertTrue(sites.needs_own_site({**JANE, "website": ""}))
        self.assertFalse(sites.needs_own_site({**JANE, "website": "https://janedoe.com"}))
        self.assertFalse(sites.needs_own_site({**JANE, "email": "a@b.com"}))
        self.assertFalse(sites.needs_own_site({"company": "Joe Plumb", "category": "Plumber", "website": ""}))


class Ownership(unittest.TestCase):
    def find(self, pages, urls, lead=JANE):
        site, search = make(pages, urls)
        with search:
            return site.find(lead)

    def test_phone_and_name_prove_it(self):
        self.assertEqual(self.find({"https://janedoe.com/": OWN}, ["https://www.compass.com/agents/jane/", "https://janedoe.com/about"]),
                         ("https://janedoe.com/", "phone"))

    def test_phone_only_on_the_contact_page(self):
        home = page("Jane Doe", "Jane Doe <a href='/contact'>Contact</a>")
        pages = {"https://janedoe.com/": home, "https://janedoe.com/contact": page("Contact", "(214) 555-0147")}
        self.assertEqual(self.find(pages, ["https://janedoe.com/"])[1], "phone")

    def test_a_namesake_is_refused(self):
        other = page("Jane Doe Real Estate", "Jane Doe, real estate agent in Dallas with RE/MAX. 972-555-0000")
        self.assertEqual(self.find({"https://janedoe.com/": other}, ["https://janedoe.com/"]), ("", ""), "other brokerage and phone")
        away = page("Jane Doe Real Estate", "Jane Doe, real estate in Boston, Keller Williams")
        self.assertEqual(self.find({"https://janedoe.com/": away}, ["https://janedoe.com/"]), ("", ""), "other city")

    def test_name_city_and_brokerage_prove_it_without_the_phone(self):
        same = page("Jane Doe Real Estate", "Jane Doe, real estate agent in Dallas, Keller Williams")
        self.assertEqual(self.find({"https://janedoe.com/": same}, ["https://janedoe.com/"])[1], "name")
        self.assertEqual(self.find({"https://topagents.com/": same.replace("<title>Jane Doe Real Estate", "<title>Top agents")},
                                   ["https://topagents.com/"]), ("", ""))

    def test_an_office_site_listing_the_agent_is_refused(self):
        office = page("Preston Realty Office", "Our agents: Jane Doe 214-555-0147, John Roe 214-555-0100")
        self.assertEqual(self.find({"https://prestonrealty.com/": office}, ["https://prestonrealty.com/"]), ("", ""))

    def test_searches_stop_at_the_limit_and_after_a_refusal(self):
        site, search = make({}, [], limit=1)
        with search:
            site.find(JANE), site.find(JANE)
        self.assertEqual(site.searches, 1)
        site = sites.SiteFinder("key", "Dallas", 10)
        with mock.patch.object(sites.x_leads, "brave", side_effect=RuntimeError("limit reached")) as call:
            site.find(JANE), site.find(JANE)
        self.assertEqual(call.call_count, 1)

    def test_other_peoples_mailboxes_are_dropped(self):
        name = ["jane", "doe"]
        self.assertTrue(sites.email_is_theirs("info@janedoe.com", "janedoe.com", name))
        self.assertTrue(sites.email_is_theirs("jane.doe@compass.com", "janedoe.com", name))
        self.assertFalse(sites.email_is_theirs("hello@webdesigner.com", "janedoe.com", name))


class Lookup(unittest.TestCase):
    def test_brokerage_pages_are_never_opened(self):
        with mock.patch.object(finder, "read_public_page", side_effect=AssertionError("opened")):
            for url in ("https://www.compass.com/agents/jane-doe/", "https://janedoe.kw.com/", "https://kw.com/agent/jane"):
                rows, ok = finder.scan({"lead_number": "1", "website": url})
                self.assertTrue(ok)
                self.assertEqual(rows[0]["email"], "")

    def run_lookup(self, switch: str):
        def read(url, host):
            if host != "janedoe.com":
                raise ValueError("not there")
            return OWN.replace("</body>", "jane@janedoe.com hello@webdesigner.com</body>"), url
        with tempfile.TemporaryDirectory() as data:
            leads = Path(data) / "discovery_jobs" / "j" / "leads.csv"
            leads.parent.mkdir(parents=True)
            with leads.open("w", encoding="utf-8-sig", newline="") as f:
                heads = ["company", "category", "address", "phone", "website", "email", "emails", "email_status"]
                writer = csv.DictWriter(f, fieldnames=heads)
                writer.writeheader()
                writer.writerow({k: JANE.get(k, "") for k in heads})
            env = {"LEAD_HUNTER_DATA": data, "BRAVE_SEARCH_API_KEY": "key", "AGENT_SITE_SEARCH": switch}
            with mock.patch.dict(os.environ, env), mock.patch("sys.argv", ["x", str(leads), "Dallas"]), \
                    mock.patch.object(finder, "read_public_page", read), \
                    mock.patch.object(sites.SiteFinder.__init__, "__defaults__", (sites.requests.get, read)), \
                    mock.patch.object(sites.x_leads, "brave", return_value=[{"url": "https://janedoe.com/"}]) as search:
                self.assertEqual(intrigue_discovery_emails.main(), 0)
            with leads.open(encoding="utf-8-sig") as f:
                return next(csv.DictReader(f)), search.call_count

    def test_the_whole_lookup(self):
        row, searches = self.run_lookup("1")
        self.assertEqual((row["website"], row["emails"], searches), ("https://janedoe.com/", "jane@janedoe.com", 1))

    def test_off_means_no_paid_search(self):
        row, searches = self.run_lookup("")
        self.assertEqual((row["website"], row["email"], searches), (JANE["website"], "", 0))


if __name__ == "__main__":
    unittest.main()
