r"""Run from the repo root: .venv\Scripts\python -m unittest discover tests"""
import csv
import hashlib
import json
import tempfile
import unittest
from pathlib import Path

import lead_db
import lead_db_migrate as migrate

QUEUE_COLUMNS = ["lead_number", "company", "website", "phone", "ai_status", "human_decision", "reviewer_notes"]


def write_csv(path: Path, columns, rows):
    with path.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.DictWriter(f, fieldnames=columns)
        writer.writeheader()
        writer.writerows(rows)


def file_key(number: str) -> str:
    return hashlib.sha256(number.encode()).hexdigest()[:24]


class MigrationTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.data = Path(self.tmp.name)
        self.lead = {"lead_number": "1", "company": "Jet Repair", "website": "https://www.jet-repair.de/",
                     "phone": "", "ai_status": "ai_review_required", "human_decision": "PENDING", "reviewer_notes": ""}
        write_csv(self.data / migrate.PIPELINE_CSV, QUEUE_COLUMNS, [
            self.lead,
            {**self.lead, "lead_number": "2", "company": "Second GmbH", "website": "", "phone": "0211 555 1234",
             "human_decision": "REJECTED", "reviewer_notes": "Closed"},
        ])
        write_csv(self.data / migrate.IMPORTED_CSV, QUEUE_COLUMNS + ["imported_at"], [
            {**self.lead, "lead_number": "imp-" + "c" * 24, "company": "Imported KG", "website": "https://imported.de",
             "imported_at": "2026-11-08T23:48:57.770Z"},
        ])
        write_csv(self.data / migrate.QUALIFIED_CSV, ["company", "website", "research_score", "priority"], [
            {"company": "Jet Repair", "website": "https://www.jet-repair.de/", "research_score": "90", "priority": "HIGH"},
        ])
        key = migrate.legacy_review_key(self.lead)
        (self.data / migrate.DECISIONS_JSON).write_text(json.dumps({
            key: {"company": "Jet Repair", "decision": "SHORTLIST", "notes": "", "updated_at": "2026-11-08T16:57:20.077Z"},
            "f" * 64: {"company": "Gone", "decision": "REJECTED", "notes": "", "updated_at": "2026-11-01T00:00:00Z"},
        }), encoding="utf-8")
        (self.data / "research_results").mkdir()
        (self.data / "research_results" / f"{file_key('1')}.json").write_text(
            json.dumps({"ai_status": "ai_review_required", "updated_at": "2026-11-09T05:06:00Z"}), encoding="utf-8")
        (self.data / "proposal_drafts").mkdir()
        (self.data / "proposal_drafts" / f"{file_key('1')}.json").write_text(json.dumps({
            "lead_number": "1", "company": "Jet Repair", "service_id": "quotation", "language": "de",
            "price_eur": "1500", "title": "Entwurf", "body": "Text " * 10, "evidence_hash": "e" * 64,
            "created_at": "2026-11-09T15:10:38Z", "updated_at": "2026-11-09T15:10:38Z"}), encoding="utf-8")
        self.conn = lead_db.connect(self.data / "test.db")

    def tearDown(self):
        self.conn.close()
        self.tmp.cleanup()

    def run_migration(self):
        self.conn.execute("BEGIN IMMEDIATE")
        summary = migrate.migrate(self.conn, self.data)
        self.conn.execute("COMMIT")
        return summary

    def test_imports_everything_once(self):
        first = self.run_migration()
        self.assertEqual(first["prospects_inserted"], 3)
        self.assertEqual(first["reviews_imported"], 2)  # JSON decision + CSV REJECTED
        self.assertEqual(first["research_imported"], 1)
        self.assertEqual(first["proposals_imported"], 1)
        self.assertEqual(first["orphan_review_keys"], ["f" * 64])

        second = self.run_migration()
        self.assertEqual(second["prospects_inserted"], 0)
        self.assertEqual(second["prospects_updated"], 3)
        self.assertEqual((second["reviews_imported"], second["research_imported"], second["proposals_imported"]), (0, 0, 0))
        self.assertEqual(self.conn.execute("SELECT COUNT(*) FROM review_events").fetchone()[0], 2)

    def test_maps_fields_and_scores(self):
        self.run_migration()
        jet = lead_db.get_prospect(self.conn, "1")
        self.assertEqual(jet["human_decision"], "SHORTLIST")
        self.assertEqual(jet["research_score"], 90)
        self.assertEqual(jet["domain"], "jet-repair.de")
        second = lead_db.get_prospect(self.conn, "2")
        self.assertEqual((second["human_decision"], second["reviewer_notes"]), ("REJECTED", "Closed"))
        self.assertEqual(second["phone_key"], "492115551234")
        imported = lead_db.get_prospect(self.conn, "imp-" + "c" * 24)
        self.assertEqual((imported["origin"], imported["created_at"]), ("imported", "2026-11-08T23:48:57.770Z"))

    def test_newer_database_review_is_kept(self):
        self.run_migration()
        self.conn.execute("UPDATE reviews SET decision = 'REJECTED', updated_at = '2026-12-01T00:00:00Z' WHERE lead_number = '1'")
        self.run_migration()
        self.assertEqual(lead_db.get_prospect(self.conn, "1")["human_decision"], "REJECTED")

    def test_database_proposal_is_never_overwritten(self):
        self.run_migration()
        self.conn.execute("UPDATE proposals SET title = 'Edited in dashboard' WHERE lead_number = '1'")
        self.run_migration()
        self.assertEqual(self.conn.execute("SELECT title FROM proposals").fetchone()[0], "Edited in dashboard")


class IdentityTest(unittest.TestCase):
    def test_keys(self):
        self.assertEqual(lead_db.domain_key("https://WWW.Example.de/path"), "example.de")
        self.assertEqual(lead_db.domain_key("https://www.facebook.com/shop"), "")
        self.assertEqual(lead_db.phone_key("+49 (0)211 1234567"), "492111234567")
        self.assertEqual(lead_db.phone_key("0211 1234567"), "492111234567")
        self.assertEqual(lead_db.normalize_name("Müller & Söhne"), "muller sohne")


if __name__ == "__main__":
    unittest.main()
