"""X lead source: read-only search in both modes, and its post used as research evidence."""
from __future__ import annotations

import csv
import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

import lead_db  # noqa: E402
import lead_research_one  # noqa: E402
import research_engine  # noqa: E402
import x_leads  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent


class Response:
    def __init__(self, data, status=200):
        self.data, self.status_code = data, status

    def json(self):
        return self.data

    def raise_for_status(self):
        if self.status_code >= 400:
            raise x_leads.requests.HTTPError(str(self.status_code))


API_RESULT = {
    "data": [
        {"id": "111", "author_id": "u1", "text": "We are hiring a receptionist, the phones never stop ringing!"},
        {"id": "112", "author_id": "u1", "text": "Second post from the same business"},
        {"id": "113", "author_id": "u2", "text": "Anyone know a good dentist in Lyon?"},
    ],
    "includes": {"users": [
        {"id": "u1", "name": "Cabinet Dentaire Soleil", "username": "dentsoleil", "location": "Lyon",
         "entities": {"url": {"urls": [{"url": "https://t.co/x", "expanded_url": "https://dentaire-soleil.fr"}]}}},
        {"id": "u2", "name": "Marie", "username": "marie", "location": "Lyon"},
    ]},
}


class XLeadsTest(unittest.TestCase):
    def setUp(self):
        x_leads.PAUSE = 0
        self.calls = []

    def get(self, responses):
        def fake(url, params=None, headers=None, timeout=None):
            self.calls.append((url, params, headers))
            return responses.pop(0)
        return fake

    def test_api_mode_keeps_one_row_per_business_with_a_website(self):
        rows = x_leads.search_api("dentist", "Lyon", "France", 10, "token", self.get([Response(API_RESULT)]))
        self.assertEqual(len(rows), 1)  # the second post is the same business; Marie has no website
        row = rows[0]
        self.assertEqual(row["website"], "https://dentaire-soleil.fr")
        self.assertEqual(row["source_url"], "https://x.com/dentsoleil/status/111")
        self.assertIn("receptionist", row["signal"])
        url, params, headers = self.calls[0]
        self.assertEqual(url, x_leads.X_SEARCH)
        self.assertEqual(headers["Authorization"], "Bearer token")
        self.assertIn("-is:retweet", params["query"])
        self.assertLessEqual(len(params["query"]), 512)
        self.assertEqual(params["max_results"], "10")  # billed per post read: never more than the target

    def test_api_mode_explains_missing_credit(self):
        with self.assertRaises(RuntimeError):
            x_leads.search_api("dentist", "Lyon", "France", 10, "t", self.get([Response({}, 402)]))

    def test_brave_mode_finds_handles_and_websites(self):
        search = Response({"web": {"results": [
            {"url": "https://x.com/dentsoleil/status/111", "title": "Cabinet Dentaire Soleil on X: \"We are hiring\"",
             "description": "We are <strong>hiring</strong> a receptionist"},
            {"url": "https://x.com/search?q=dentist", "title": "Search"},
            {"url": "https://x.com/DentSoleil", "title": "Cabinet Dentaire Soleil (@DentSoleil) / X"},
        ]}})
        website = Response({"web": {"results": [
            {"url": "https://www.facebook.com/dentsoleil", "title": "Cabinet Dentaire Soleil"},
            {"url": "https://www.dentaire-soleil.fr/contact", "title": "Cabinet Dentaire Soleil - Lyon"},
        ]}})
        rows = x_leads.search_brave("dentist", "Lyon", "France", 10, "key", self.get([search, website]))
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0]["title"], "Cabinet Dentaire Soleil")
        self.assertEqual(rows[0]["website"], "https://www.dentaire-soleil.fr/")
        self.assertEqual(rows[0]["signal"], "We are hiring a receptionist")
        self.assertEqual(rows[0]["data_source"], "x_brave")
        self.assertTrue(self.calls[0][1]["q"].startswith("site:x.com dentist Lyon"))

    def test_main_needs_credentials_and_writes_only_inside_a_job(self):
        with tempfile.TemporaryDirectory(dir=ROOT / "lead_data" / "discovery_jobs") as job:
            out = Path(job) / "raw.csv"
            args = ["--industry", "dentist", "--city", "Lyon", "--country", "France", "--target", "10", "--output", str(out)]
            with mock.patch.dict(os.environ, {"X_BEARER_TOKEN": "", "BRAVE_SEARCH_API_KEY": ""}):
                self.assertEqual(x_leads.main(["--mode", "api"] + args), 1)
                self.assertEqual(x_leads.main(["--mode", "brave"] + args), 1)
            with mock.patch.dict(os.environ, {"X_BEARER_TOKEN": "t"}):
                self.assertEqual(x_leads.main(["--mode", "api"] + args, get=self.get([Response(API_RESULT)])), 0)
            with out.open(encoding="utf-8-sig") as f:
                self.assertEqual(next(csv.DictReader(f))["cid"], "x:u1")
        self.assertEqual(x_leads.main(["--mode", "api", "--industry", "a b", "--city", "c d", "--country", "e f",
                                       "--target", "10", "--output", str(ROOT / "raw.csv")]), 2)

    def test_post_becomes_research_evidence(self):
        lead = {"data_source": "x_api", "source_quote": "We are hiring a receptionist",
                "discovery_source_url": "https://x.com/dentsoleil/status/111"}
        page = lead_research_one.x_post_page(lead)
        self.assertEqual(page.kind, "x_post")
        self.assertIsNone(lead_research_one.x_post_page({**lead, "data_source": "google_maps"}))
        self.assertIsNone(lead_research_one.x_post_page({**lead, "discovery_source_url": "https://evil.example/"}))

    def test_research_cites_the_post_and_notes_it_in_the_score(self):
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
            conn = lead_db.connect(Path(tmp) / "t.db")
            self.addCleanup(conn.close)
            stamp = lead_db.now()
            conn.execute("INSERT INTO prospects (lead_number, company, website, data_source, source_quote, "
                         "discovery_source_url, created_at, updated_at) VALUES ('x1', 'Soleil', 'https://soleil.example/', "
                         "'x_api', 'We are hiring a receptionist because we miss calls', "
                         "'https://x.com/dentsoleil/status/111', ?, ?)", (stamp, stamp))
            html = "<html><head><title>Soleil</title></head><body><p>Dentist in Lyon.</p></body></html>"

            class Fetcher:
                def allowed(self, url):
                    return True

                def get(self, url):
                    return url, html, "read"

            with mock.patch.object(research_engine, "safe_url", return_value=True):
                lead_research_one.research("x1", False, conn=conn, fetcher=Fetcher())
            data = lead_db.get_research(conn, "x1")
            self.assertTrue(any(p["kind"] == "x_post" for p in data["pages"]))
            hiring = next(s for s in data["signals"] if s["id"] == "hiring")
            self.assertTrue(hiring["present"])
            self.assertEqual(hiring["url"], "https://x.com/dentsoleil/status/111")
            reasons = conn.execute("SELECT reasons FROM prospect_scores WHERE lead_number = 'x1'").fetchone()[0]
            self.assertIn("Posted about a need on X", reasons)


if __name__ == "__main__":
    unittest.main()
