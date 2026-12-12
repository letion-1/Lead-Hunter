"""Asian searches: the search area, and finding emails on Asian websites. No network.

Run from the repo root: .venv\\Scripts\\python -m unittest discover tests
"""
import csv
import os
import tempfile
import unittest
from pathlib import Path
from unittest import mock

import intrigue_discovery_emails
import intrigue_email_enrichment as finder
import maps_discovery

JAPANESE = """<html><body><nav><a href="/page-12">お問い合わせ</a> <a href="/p/3">会社概要</a> <a href="/news">ニュース</a></nav>
<p>メール：ｉｎｆｏ＠ｅｘａｍｐｌｅ．ｃｏ．ｊｐ</p><p>採用: recruit★example.co.jp</p>
<p>評価 4.5 ★ example.com ★★★★</p></body></html>"""
CHINESE = """<html><body><a href="/lianxi.html">联系我们</a><a href="/about.html">关于我们</a>
<p>sales [at] example [dot] cn</p></body></html>"""
OTHER = """<html><body><a href="/a">문의하기</a><a href="/b">ติดต่อเรา</a><a href="/c">Hubungi Kami</a><a href="/d"><img alt="Contact"></a></body></html>"""


class EmailFinder(unittest.TestCase):
    def test_japanese_contact_page_and_full_width_email(self):
        emails, links = finder.collect_candidates("https://www.example.co.jp/", JAPANESE)
        self.assertEqual(emails, {"info@example.co.jp", "recruit@example.co.jp"})
        self.assertEqual(links, ["https://www.example.co.jp/page-12", "https://www.example.co.jp/p/3"])

    def test_chinese_contact_page_and_written_out_email(self):
        emails, links = finder.collect_candidates("https://example.cn/", CHINESE)
        self.assertEqual(emails, {"sales@example.cn"})
        self.assertEqual(links[0], "https://example.cn/lianxi.html")

    def test_korean_thai_malay_and_image_links(self):
        _, links = finder.collect_candidates("https://example.com/", OTHER)
        self.assertEqual(sorted(links), [f"https://example.com/{x}" for x in "abcd"])


class SearchArea(unittest.TestCase):
    def test_tokyo_is_searched_around_the_city_not_the_pacific(self):
        # Nominatim's box for Tokyo runs to islands 1,800 km south.
        south, west, north, east = maps_discovery.city_box((20.21, 135.85, 35.90, 154.21), 35.68, 139.76)
        self.assertLess(north - south, 0.6)
        self.assertTrue(south < 35.68 < north and west < 139.76 < east)
        points, _ = maps_discovery.search_points((south, west, north, east), 40)
        self.assertTrue(all(35.3 < lat < 36.0 and 139.3 < lon < 140.2 for lat, lon in points))

    def test_a_normal_city_keeps_its_box(self):
        box = (51.12, 6.68, 51.35, 6.94)
        self.assertEqual(maps_discovery.city_box(box, 51.22, 6.77), box)


class EmailLookupSize(unittest.TestCase):
    def test_a_search_of_40_businesses_gets_its_emails_looked_up(self):
        with tempfile.TemporaryDirectory() as data:
            job = Path(data) / "discovery_jobs" / "job1"
            job.mkdir(parents=True)
            leads = job / "leads.csv"
            heads = ["company", "website", "email", "emails", "email_status"]
            with leads.open("w", encoding="utf-8-sig", newline="") as f:
                writer = csv.DictWriter(f, fieldnames=heads)
                writer.writeheader()
                writer.writerows({"company": f"Firm {i}", "website": f"https://firm{i}.jp/", "email": "", "emails": "", "email_status": ""} for i in range(40))
            fake = lambda row: ([{"email": "info@" + row["website"][8:-1], "contact_type": "generic", "status": "published_unverified", "source_url": row["website"]}], True)
            with mock.patch.dict(os.environ, {"LEAD_HUNTER_DATA": data}), mock.patch.object(intrigue_discovery_emails, "scan", fake), \
                    mock.patch("sys.argv", ["x", str(leads)]):
                self.assertEqual(intrigue_discovery_emails.main(), 0)
            with leads.open(encoding="utf-8-sig") as f:
                rows = list(csv.DictReader(f))
            self.assertEqual(sum(1 for r in rows if r["email"]), 40)


if __name__ == "__main__":
    unittest.main()
