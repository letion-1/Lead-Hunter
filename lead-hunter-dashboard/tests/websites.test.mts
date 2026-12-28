// Websites service, Phase 1: who needs a new website, how much, and can they pay.
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-websites-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");
process.env.LEAD_HUNTER_DATA_DIR = folder;
delete process.env.PAGESPEED_API_KEY;

const db = await import("../app/lib/db.ts");
const web = await import("../app/lib/website-need.ts");
const hunt = await import("../app/lib/hunt.ts");

after(async () => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

const signal = (id: string, present = true, detail = "") => ({ id, present, detail });
const read = (...signals: ReturnType<typeof signal>[]) => ({ evidence_status: "read", signals });

describe("what kind of website a business has", () => {
  test("no website, social pages, dead Google sites, free builders and own sites", () => {
    assert.equal(web.siteKind("").kind, "none");
    assert.deepEqual([web.siteKind("https://www.facebook.com/salon.anna").kind, web.siteKind("https://www.facebook.com/salon.anna").label], ["social", "Facebook"]);
    assert.equal(web.siteKind("instagram.com/barber").kind, "social");
    assert.equal(web.siteKind("https://m.facebook.com/x").kind, "social");
    assert.equal(web.siteKind("https://anna-friseur.business.site/").kind, "google_site");
    assert.equal(web.siteKind("https://annafriseur.wixsite.com/home").kind, "free_builder");
    assert.equal(web.siteKind("https://www.friseur-anna.de/").kind, "own");
    assert.equal(web.siteKind("https://notfacebook.com/").kind, "own", "only the real domain counts");
  });
});

describe("needs a website score", () => {
  const lead = { website: "https://www.example.de", review_count: "40", review_rating: "4.6", category: "Friseur" };

  test("no website ranks above Facebook-only, above a dead Google site, above any own site", () => {
    const none = web.websiteNeed({ ...lead, website: "" }, null, null);
    const social = web.websiteNeed({ ...lead, website: "https://facebook.com/x" }, null, null);
    const google = web.websiteNeed({ ...lead, website: "https://x.business.site" }, null, null);
    const worst = web.websiteNeed(lead, read(signal("not_mobile_friendly"), signal("outdated_site", true, "Latest copyright year on the site: 2016"),
      signal("no_https"), signal("thin_content"), signal("legacy_builder")), null);
    assert.equal(none.score, 95);
    assert.equal(none.summary, "Has no website at all.");
    assert.equal(social.score, 90);
    assert.match(social.summary, /only Facebook/);
    assert.equal(google.score, 88);
    assert.ok(worst.score === 85 && worst.score < google.score!, "an own website is capped at 85");
    assert.equal(worst.level, "high");
    assert.ok(worst.problems.some(p => p.label === "Last updated 2016"));
    assert.equal(worst.problems[0].id, "not_mobile", "biggest problem first");
  });

  test("a good website scores low, an unread one is 'not checked yet'", () => {
    const fine = web.websiteNeed(lead, read(signal("not_mobile_friendly", false), signal("contact_form", true)), null);
    assert.equal(fine.score, 0);
    assert.equal(fine.level, "low");
    assert.equal(fine.next, "speed", "a readable site can still get a phone speed check");
    const unread = web.websiteNeed(lead, null, null);
    assert.equal(unread.score, null);
    assert.equal(unread.level, "unknown");
    assert.equal(unread.next, "research");
  });

  test("broken, insecure, timed-out and blocking websites", () => {
    assert.equal(web.websiteNeed(lead, { evidence_status: "http_404", signals: [signal("website_unreadable", true, "http_404")] }, null).problems[0].id, "broken");
    assert.equal(web.websiteNeed(lead, { evidence_status: "ConnectionError", signals: [] }, null).problems[0].id, "broken");
    assert.equal(web.websiteNeed(lead, { evidence_status: "SSLError", signals: [signal("ssl_error")] }, null).problems[0].label, "Shows a security warning");
    assert.equal(web.websiteNeed(lead, { evidence_status: "ReadTimeout", signals: [] }, null).problems[0].id, "timeout");
    const blocked = web.websiteNeed(lead, { evidence_status: "http_403", signals: [] }, null);
    assert.equal(blocked.score, null, "a site that turns robots away is not judged");
    assert.equal(blocked.next, "speed");
  });

  test("a slow phone result adds to the score and names the seconds", () => {
    const speed = { method: "pagespeed" as const, status: "ok" as const, mobile_score: 22, load_seconds: 8.4, detail: "", checked_at: "", website: lead.website };
    const need = web.websiteNeed(lead, read(signal("not_mobile_friendly", false)), speed);
    assert.equal(need.score, 30);
    assert.equal(need.problems[0].label, "Very slow on phones (8.4 s to show)");
    assert.equal(need.next, "");
    assert.equal(web.speedProblem({ ...speed, mobile_score: 85 }), null);
    assert.equal(web.speedProblem({ ...speed, method: "basic", mobile_score: null, load_seconds: 7 })?.label, "Slow to load (7.0 s)");
  });
});

describe("can they pay?", () => {
  test("from the number of reviews and the trade", () => {
    assert.equal(web.payHint("140", "4.7", "Friseur").level, "likely");
    assert.match(web.payHint("140", "4.7", "Friseur").reason, /140 Google reviews/);
    assert.equal(web.payHint("30", "4.2", "Nagelstudio").level, "maybe");
    assert.equal(web.payHint("3", "5", "Maler").level, "unsure");
    assert.equal(web.payHint("3", "5", "Zahnarzt").level, "maybe", "a dentist with few reviews still might pay");
    assert.equal(web.payHint("", "", "").reason, "Small or new: No Google reviews yet");
    assert.match(web.payHint("50", "2.9", "Restaurant").reason, /rating only 2.9/);
  });
});

describe("web addresses the speed check may open", () => {
  test("only public sites", () => {
    assert.equal(web.checkableUrl("example.de"), "https://example.de/");
    assert.equal(web.checkableUrl("http://127.0.0.1/"), "");
    assert.equal(web.checkableUrl("http://localhost:3000"), "");
    assert.equal(web.checkableUrl("https://user:pw@example.de"), "");
    assert.equal(web.checkableUrl("https://example.de:8443/"), "");
    assert.equal(web.checkableUrl("ftp://example.de"), "");
  });
});

describe("Websites search plan", () => {
  test("one search per trade, no email filter by default, marked as a Websites search", () => {
    const plan = hunt.cleanPlan(web.websitesPlan({ trades: ["Friseur", "Maler", "friseur ", "Friseur"], city: "Düsseldorf", country: "Germany", perSearch: 30, emailOnly: false }));
    assert.equal(plan.purpose, "websites");
    assert.equal(plan.emailOnly, false);
    assert.equal(plan.service, "web_development");
    assert.equal(plan.perSearch, 30);
    assert.deepEqual(plan.searches.map(s => s.industry), ["Friseur", "Maler"], "repeats are dropped, whatever the case");
    assert.equal(hunt.cleanPlan({ searches: [] }).purpose, undefined, "Ask box plans stay as they were");
  });
});

describe("the Websites list and speed checks", () => {
  const A = "imp-" + "a".repeat(24), B = "imp-" + "b".repeat(24), C = "imp-" + "c".repeat(24), D = "imp-" + "d".repeat(24);

  test("ranked best first, rejected businesses left out, emailed ones marked", async () => {
    await db.insertImportedProspects([
      { lead_number: A, company: "Salon Anna", website: "", review_count: "120" },
      { lead_number: B, company: "Maler Berg", website: "https://facebook.com/malerberg", review_count: "12" },
      { lead_number: C, company: "Café Chic", website: "https://cafe-chic.de/", review_count: "300" },
      { lead_number: D, company: "Weg GmbH", website: "" },
    ]);
    await db.database().run("INSERT INTO research_results (lead_number, data, ai_status, updated_at) VALUES (?, ?, 'evidence_only', ?)",
      [C, JSON.stringify({ website: "https://cafe-chic.de/", ...read(signal("not_mobile_friendly")) }), db.now()]);
    await db.saveReview(D, "REJECTED", "", "test");
    await db.database().run("INSERT INTO send_log (lead_number, to_email, subject, content_hash, mode, status, created_at) VALUES (?, 'a@b.de', 's', 'h', 'live', 'sent', ?)", [B, db.now()]);
    const leads = await web.websiteLeads();
    assert.deepEqual(leads.map(l => l.company), ["Salon Anna", "Maler Berg", "Café Chic"]);
    assert.equal(leads[1].contacted, true);
    assert.equal(leads[2].need.score, 30);
  });

  test("research of an older website address is ignored", async () => {
    await db.database().run("UPDATE prospects SET website = 'https://new-cafe.de/' WHERE lead_number = ?", [C]);
    const cafe = (await web.websiteLeads()).find(l => l.lead_number === C)!;
    assert.equal(cafe.need.score, null);
    await db.database().run("UPDATE prospects SET website = 'https://cafe-chic.de/' WHERE lead_number = ?", [C]);
  });

  test("without a key the basic check times the homepage and is saved", async () => {
    const fake = (async () => new Response("<html>hi</html>", { status: 200, headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
    const check = await web.checkSpeed(C, fake);
    assert.equal(check.method, "basic");
    assert.equal(check.status, "ok");
    const cafe = (await web.websiteLeads()).find(l => l.lead_number === C)!;
    assert.equal(cafe.speed?.method, "basic");
    await assert.rejects(web.checkSpeed(A, fake), /no website of its own/);
  });

  test("with a key, PageSpeed's phone score and seconds are read", async () => {
    let asked = "";
    const fake = (async (url: string) => {
      asked = String(url);
      return Response.json({ lighthouseResult: { categories: { performance: { score: 0.27 } }, audits: { "largest-contentful-paint": { numericValue: 8412 } } } });
    }) as unknown as typeof fetch;
    const result = await web.pageSpeed("https://cafe-chic.de/", "KEY", fake);
    assert.match(asked, /strategy=mobile/);
    assert.deepEqual([result.status, result.mobile_score, result.load_seconds], ["ok", 27, 8.4]);
    const limited = (async () => Response.json({ error: { code: 429, message: "Quota" } }, { status: 429 })) as unknown as typeof fetch;
    await assert.rejects(web.pageSpeed("https://cafe-chic.de/", "KEY", limited), /daily limit/);
  });
});

describe("Websites search over several cities", () => {
  test("several cities typed: kinds mixed with cities, at most 6 searches", () => {
    const plan = web.websitesPlan({ trades: ["Friseur", "Maler"], city: "Düsseldorf, Köln; Essen, düsseldorf", country: "Germany", perSearch: 20, emailOnly: false });
    assert.deepEqual(plan.searches.map(s => `${s.industry}@${s.city}`),
      ["Friseur@Düsseldorf", "Maler@Düsseldorf", "Friseur@Köln", "Maler@Köln", "Friseur@Essen", "Maler@Essen"]);
  });
  test("no city: the biggest cities of the country are picked", () => {
    const plan = web.websitesPlan({ trades: ["plumber"], city: "", country: "United Kingdom", perSearch: 20, emailOnly: false });
    assert.equal(plan.searches.length, 6);
    assert.ok(plan.searches.every(s => s.country === "United Kingdom"));
    assert.deepEqual(plan.searches.slice(0, 2).map(s => s.city), ["London", "Manchester"]);
    assert.match(plan.summary, /biggest cities in United Kingdom/);
  });
});

describe("Websites search over several countries", () => {
  test("biggest cities of each country in turns, trades in each country's words", () => {
    const plan = web.websitesPlan({ trades: ["Friseur"], city: "ignored", countries: ["Germany", "United Kingdom"], perSearch: 20, emailOnly: false });
    assert.equal(plan.searches.length, 6);
    assert.deepEqual(plan.searches.slice(0, 4).map(s => `${s.industry}@${s.city}@${s.country}`),
      ["Friseur@Düsseldorf@Germany", "hair salon@London@United Kingdom", "Friseur@Köln@Germany", "hair salon@Manchester@United Kingdom"]);
    assert.equal(web.tradeFor("plumber", "Austria"), "Klempner");
    assert.equal(web.tradeFor("Hundesalon", "United Kingdom"), "Hundesalon", "a kind typed by hand stays as typed");
    assert.equal(web.SUGGESTED_TRADES.de.length, web.SUGGESTED_TRADES.en.length);
    assert.equal(web.tradeFor("painter", "Germany"), "Maler");
  });
});

describe("search for businesses with a website and an email", () => {
  test("keeps the choice through the saved plan and turns the email filter on", () => {
    const plan = hunt.cleanPlan(web.websitesPlan({ trades: ["roofer"], city: "Austin", country: "United States", perSearch: 20, emailOnly: false, ownSiteOnly: true }));
    assert.equal(plan.ownSiteOnly, true);
    assert.equal(plan.emailOnly, true);
    const plain = hunt.cleanPlan(web.websitesPlan({ trades: ["roofer"], city: "Austin", country: "United States", perSearch: 20, emailOnly: true }));
    assert.equal(plain.ownSiteOnly, undefined);
  });
  test("counts old builder and own sites, not social pages or nothing", () => {
    assert.equal(hunt.hasOwnSite("https://smith-roofing.com"), true);
    assert.equal(hunt.hasOwnSite("smithroofing.wixsite.com/home"), true);
    assert.equal(hunt.hasOwnSite("https://www.facebook.com/smithroofing"), false);
    assert.equal(hunt.hasOwnSite(""), false);
  });
});
