r"""Phase 3 research, signals, opportunities and scoring. No network: pages come from fixtures.

Run from the repo root: .venv\\Scripts\\python -m unittest discover tests
"""
import json
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import lead_db
import lead_research_batch
import lead_research_one
import opportunity
import research_engine

HOME = """<!doctype html><html lang="de"><head><title>Autohaus Beispiel</title>
<meta name="generator" content="Jimdo"></head><body>
<nav><a href="/kontakt">Kontakt</a> <a href="/leistungen">Leistungen</a> <a href="/karriere">Karriere</a>
<a href="/impressum">Impressum</a> <a href="https://www.instagram.com/beispiel">Instagram</a></nav>
<h1>Ihre Werkstatt in Düsseldorf</h1>
<p>Termine vereinbaren Sie bitte telefonisch unter 0211 123456.</p>
<p>Senden Sie uns Fotos vom Schaden und wir erstellen Ihnen einen Kostenvoranschlag.</p>
<p>Öffnungszeiten: Mo-Fr 8-18 Uhr</p>
<footer>© 2019 Autohaus Beispiel</footer></body></html>"""
CONTACT = """<html><body><h1>Kontakt</h1><form action="/send"><input name="name"><textarea name="msg"></textarea></form>
<p>Wir freuen uns auf Ihre Nachricht.</p></body></html>"""
SERVICES = """<html><body><h1>Leistungen</h1><p>Unfallinstandsetzung, Lackierung und Smart Repair für alle Marken.</p>
<p>Unsere Standorte in Düsseldorf und Neuss sind für Sie da.</p></body></html>"""
CAREERS = """<html><body><h1>Karriere</h1><p>Wir suchen ab sofort einen Kfz-Mechatroniker (m/w/d).</p></body></html>"""
BASE = "https://www.beispiel.de/"


class FakeFetcher:
    def __init__(self, pages):
        self.pages = pages
        self.requested = []

    def allowed(self, url):
        return "impressum" not in url

    def get(self, url, accept_text=False):
        self.requested.append(url)
        key = url.rstrip("/")
        for name, body in self.pages.items():
            if name.rstrip("/") == key:
                return url, body, "read"
        return url, "", "http_404"


def fake_site():
    fetcher = FakeFetcher({BASE: HOME, BASE + "kontakt": CONTACT, BASE + "leistungen": SERVICES, BASE + "karriere": CAREERS})
    with mock.patch.object(research_engine, "safe_url", return_value=True):
        return research_engine.crawl(BASE, fetcher), fetcher


class CrawlAndSignalsTest(unittest.TestCase):
    def test_crawl_reads_relevant_pages_only(self):
        site, fetcher = fake_site()
        self.assertEqual(site.status, "read")
        self.assertEqual([p.kind for p in site.pages], ["home", "contact", "services", "careers"])
        self.assertFalse(any("impressum" in u or "instagram" in u for u in fetcher.requested))

    def test_signals_carry_literal_quotes(self):
        site, _ = fake_site()
        signals = research_engine.signals_by_id(research_engine.detect_signals(site, now_year=2026))
        present = {k for k, v in signals.items() if v["present"]}
        for expected in ("phone_booking", "quote_request", "contact_form", "hiring", "multi_location",
                         "opening_hours", "social_profiles", "not_mobile_friendly", "outdated_site", "legacy_builder"):
            self.assertIn(expected, present)
        for absent in ("online_booking", "chat_widget", "video_content", "no_https", "emergency_service"):
            self.assertNotIn(absent, present)
        pages = {p.url: p.text for p in site.pages}
        for signal in signals.values():
            if signal.get("quote"):
                self.assertIn(" ".join(signal["quote"].split()), " ".join(pages[signal["url"]].split()))
        self.assertIn("telefonisch", signals["phone_booking"]["quote"])

    def test_unreachable_and_missing_websites(self):
        self.assertEqual(research_engine.crawl("").status, "no_website")
        self.assertEqual(research_engine.crawl("http://127.0.0.1/").status, "unsafe_or_unreachable_url")
        self.assertFalse(research_engine.safe_url("http://localhost:3000/"))


class OpportunityTest(unittest.TestCase):
    lead = {"company": "Autohaus Beispiel", "phone": "0211 123456", "review_count": "140", "review_rating": "4.7"}

    def setUp(self):
        site, _ = fake_site()
        self.site = site
        self.signals = research_engine.signals_by_id(research_engine.detect_signals(site, now_year=2026))
        self.pages = [p.excerpt() for p in site.pages]

    def test_rules_match_services_with_reasons(self):
        opps = {o.service: o for o in opportunity.match_services(self.lead, self.signals, "read")}
        self.assertIn("ai_receptionist", opps)
        self.assertIn("ai_automation", opps)
        self.assertIn("web_development", opps)
        receptionist = opps["ai_receptionist"]
        self.assertGreaterEqual(receptionist.fit, 60)
        self.assertIn("Appointments or enquiries are handled by phone", receptionist.reasons)
        self.assertTrue(all(o.evidence for o in opps.values()))

    def test_absence_alone_creates_nothing(self):
        signals = {"video_content": {"id": "video_content", "present": False},
                   "online_booking": {"id": "online_booking", "present": False}}
        self.assertEqual(opportunity.match_services({"company": "X"}, signals, "read"), [])

    def test_no_website_suggests_a_website(self):
        opps = opportunity.match_services({"company": "X"}, {}, "no_website")
        self.assertEqual([o.service for o in opps], ["web_development"])

    def test_ai_findings_are_kept_only_with_verified_quotes(self):
        rules = opportunity.match_services(self.lead, self.signals, "read")
        ai = {"opportunities": [
            {"service": "ai_automation", "hypothesis": "Photo-based damage quotes could be pre-filled automatically.",
             "evidence_url": BASE, "evidence_quote": "Senden Sie uns Fotos vom Schaden und wir erstellen",
             "confidence": "high", "insight_question": "How many photo enquiries do you get per week?"},
            {"service": "custom_app", "hypothesis": "Invented", "evidence_url": BASE,
             "evidence_quote": "We have twelve locations across Germany and Austria today", "confidence": "high"},
            {"service": "not_a_service", "evidence_url": BASE, "evidence_quote": "Termine vereinbaren Sie bitte telefonisch unter"},
        ]}
        merged, verified, rejected = opportunity.merge_ai(rules, ai, self.pages)
        self.assertEqual((verified, rejected), (1, 2))
        automation = next(o for o in merged if o.service == "ai_automation")
        self.assertEqual(automation.source, "rules+ai")
        self.assertEqual(automation.confidence, "high")
        self.assertEqual(automation.insight_question, "How many photo enquiries do you get per week?")
        self.assertFalse(any(e.get("quote", "").startswith("We have twelve") for o in merged for e in o.evidence))

    def test_score_is_bounded_and_explained(self):
        opps = opportunity.match_services(self.lead, self.signals, "read")
        score = opportunity.score_prospect(self.lead, self.signals, opps, "read", ai_verified=1)
        self.assertTrue(0 <= score["score"] <= 100)
        self.assertEqual(score["score"], sum(score["breakdown"].values()))
        self.assertTrue(score["reasons"][0].startswith("Best fit:"))
        empty = opportunity.score_prospect({}, {}, [], "no_website")
        self.assertEqual(empty["score"], 0)


class WorkerTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.conn = lead_db.connect(Path(self.tmp.name) / "t.db")
        stamp = lead_db.now()
        for number, company, website in (("1", "Autohaus Beispiel", BASE), ("2", "Rejected GmbH", BASE),
                                         ("3", "Draft KG", BASE), ("4", "No Site", "")):
            self.conn.execute("INSERT INTO prospects (lead_number, company, website, phone, created_at, updated_at) "
                              "VALUES (?, ?, ?, '0999 7777', ?, ?)", (number, company, website, stamp, stamp))
        self.conn.execute("INSERT INTO reviews VALUES ('2', 'REJECTED', '', 't', ?)", (stamp,))
        self.conn.execute("INSERT INTO proposals (lead_number, company, service_id, language, title, body, evidence_hash, "
                          "created_at, updated_at) VALUES ('3', 'Draft KG', 'crm', 'de', 't', 'b', 'h', ?, ?)", (stamp, stamp))

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def run_research(self, number, ai=False, post=None):
        fetcher = FakeFetcher({BASE: HOME, BASE + "kontakt": CONTACT, BASE + "leistungen": SERVICES, BASE + "karriere": CAREERS})
        with mock.patch.object(research_engine, "safe_url", return_value=True), \
             mock.patch.dict(os.environ, {"OPENROUTER_API_KEY": "test-key" if ai else ""}):
            return lead_research_one.research(number, ai, conn=self.conn, fetcher=fetcher, post=post)

    def test_research_stores_opportunities_and_score(self):
        result = self.run_research("1")
        self.assertGreater(result["opportunities"], 0)
        row = self.conn.execute("SELECT score, top_service FROM prospect_scores WHERE lead_number = '1'").fetchone()
        self.assertEqual(row["score"], result["score"])
        data = lead_db.get_research(self.conn, "1")
        self.assertEqual(data["ai_status"], "evidence_only")
        self.assertTrue(data["signals"])
        # A second run replaces, not duplicates, the opportunities.
        self.run_research("1")
        count = self.conn.execute("SELECT COUNT(*) FROM opportunities WHERE lead_number = '1'").fetchone()[0]
        self.assertEqual(count, result["opportunities"])

    def test_ai_run_feeds_the_proposal_fields(self):
        class Reply:
            def raise_for_status(self):
                pass

            def json(self):
                content = json.dumps({"summary": "A body shop in Düsseldorf.", "opportunities": [
                    {"service": "ai_automation", "hypothesis": "Photo quotes could be automated.", "evidence_url": BASE,
                     "evidence_quote": "Senden Sie uns Fotos vom Schaden und wir erstellen Ihnen einen Kostenvoranschlag",
                     "confidence": "medium", "insight_question": "What happens after a customer sends photos?"}]})
                return {"choices": [{"message": {"content": content}}]}

        sent = {}

        def post(url, json=None, timeout=None, headers=None):
            sent.update(json=json, url=url)
            return Reply()

        self.run_research("1", ai=True, post=post)
        data = lead_db.get_research(self.conn, "1")
        self.assertEqual(data["ai_status"], "ai_review_required")
        self.assertEqual(data["source_url"], BASE)
        self.assertIn("Kostenvoranschlag", data["source_quote"])
        self.assertIn("openrouter.ai", sent["url"])
        self.assertNotIn("0999 7777", json.dumps(sent["json"]["messages"][1]))  # listing phone is not sent

    def test_timeout_is_stored_unscored_and_retried(self):
        class Timeout(FakeFetcher):
            def get(self, url, accept_text=False):
                return url, "", "ReadTimeout"
        with mock.patch.object(research_engine, "safe_url", return_value=True):
            result = lead_research_one.research("1", False, conn=self.conn, fetcher=Timeout({}))
        self.assertIsNone(result["score"])
        self.assertIsNone(self.conn.execute("SELECT 1 FROM prospect_scores WHERE lead_number = '1'").fetchone())
        self.assertEqual(lead_db.get_research(self.conn, "1")["evidence_status"], "ReadTimeout")
        # Not due again straight away...
        self.assertNotIn("1", [r["lead_number"] for r in lead_research_batch.select(self.conn, 10, 30, False, [])])
        # ...but due once the retry window has passed.
        self.conn.execute("UPDATE research_results SET data = json_set(data, '$.updated_at', '2020-01-01T00:00:00+00:00')")
        self.assertIn("1", [r["lead_number"] for r in lead_research_batch.select(self.conn, 10, 30, False, [])])

    def test_rescore_uses_stored_research_only(self):
        self.run_research("1")
        self.conn.execute("DELETE FROM opportunities")
        self.conn.execute("UPDATE prospect_scores SET score = 0")
        with mock.patch.object(research_engine.Fetcher, "get", side_effect=AssertionError("no network")):
            score = lead_research_one.rescore("1", self.conn)
        self.assertGreater(score["score"], 0)
        self.assertGreater(self.conn.execute("SELECT COUNT(*) FROM opportunities").fetchone()[0], 0)

    def test_no_website(self):
        result = self.run_research("4")
        self.assertEqual(result["evidence_status"], "no_website")
        self.assertEqual(result["top_service"], "web_development")

    def test_batch_with_chosen_leads_reads_only_those(self):
        with mock.patch.object(lead_db, "list_prospects", side_effect=AssertionError("whole table")):
            picked = [r["lead_number"] for r in lead_research_batch.select(self.conn, 10, 30, False, ["4", "1", "nope"])]
        self.assertEqual(picked, ["1", "4"])

    def test_batch_skips_rejected_and_drafted(self):
        picked = [r["lead_number"] for r in lead_research_batch.select(self.conn, 10, 30, False, [])]
        self.assertEqual(picked, ["1", "4"])
        self.assertIn("3", [r["lead_number"] for r in lead_research_batch.select(self.conn, 10, 30, True, [])])
        self.run_research("1")
        self.assertEqual([r["lead_number"] for r in lead_research_batch.select(self.conn, 10, 30, False, [])], ["4"])

    def test_evidence_only_rerun_keeps_a_still_valid_ai_finding(self):
        previous = {"ai_status": "ai_review_required", "source_url": BASE, "updated_at": "2026-11-01T00:00:00Z",
                    "source_quote": "Termine vereinbaren Sie bitte telefonisch unter 0211 123456.",
                    "potential_opportunity": "x"}
        lead_db.upsert_research(self.conn, "1", previous)
        self.run_research("1")
        data = lead_db.get_research(self.conn, "1")
        self.assertEqual(data["ai_status"], "ai_review_required")
        self.assertEqual(data["ai_carried_from"], "2026-11-01T00:00:00Z")


if __name__ == "__main__":
    unittest.main()
