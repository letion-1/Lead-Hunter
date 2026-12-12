// The Ask box: the AI's plan is cleaned before anything runs, and a hunt cannot start twice.
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-hunt-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");
process.env.LEAD_HUNTER_DATA_DIR = folder;
delete process.env.OPENROUTER_API_KEY;

const db = await import("../app/lib/db.ts");
const hunt = await import("../app/lib/hunt.ts");
const imports = await import("../app/lib/discovery-import.ts");
const files = await import("../app/lib/files.ts");

after(async () => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

describe("client search plan", () => {
  test("only runnable searches are kept, without repeats, at most six", () => {
    const plan = hunt.cleanPlan({ question: "find video clients", service: "ai_video_marketing", perSearch: 999, searches: [
      { industry: "Immobilienmakler", city: "Köln", country: "Germany", why: "New listings need video." },
      { industry: "immobilienmakler", city: "köln", country: "germany" },
      { industry: "<script>", city: "Köln", country: "Germany" },
      { industry: "Autohaus", city: "Düsseldorf" },
      ...Array.from({ length: 8 }, (_, i) => ({ industry: `Hotel ${i}`, city: "Bonn", country: "Germany" })),
    ] });
    assert.equal(plan.searches.length, 6);
    assert.equal(plan.searches[0].industry, "Immobilienmakler");
    assert.equal(plan.searches[1].country, "Germany", "a missing country defaults to Germany");
    assert.equal(plan.perSearch, 20);
    assert.equal(plan.service, "ai_video_marketing");
    assert.equal(hunt.cleanPlan({ service: "hacking" }).service, "");
  });

  test("without an AI key the plan is a starter plan for the lead service, in NRW", async () => {
    const plan = await hunt.planHunt("for my AI videos find me clients", (() => { throw new Error("no network"); }) as unknown as typeof fetch);
    assert.equal(plan.source, "starter");
    assert.ok(plan.searches.length >= 3);
    assert.ok(plan.searches.every(s => ["Düsseldorf", "Köln"].includes(s.city)));
  });

  test("the country in the question is recognised", () => {
    assert.equal(hunt.requestedMarket("Find real estate agents in USA who'd need AI videos")?.country, "United States");
    assert.equal(hunt.requestedMarket("dentists in the U.S.")?.country, "United States");
    assert.equal(hunt.requestedMarket("Immobilienmakler in Österreich")?.country, "Austria");
    assert.equal(hunt.requestedMarket("gyms in London, UK")?.country, "United Kingdom");
    assert.equal(hunt.requestedMarket("find us clients for AI videos"), null, "lower-case 'us' is not the country");
    assert.equal(hunt.requestedMarket("Which businesses in Düsseldorf need videos?"), null);
  });

  test("Asian countries are recognised and their city names are kept whole", () => {
    assert.equal(hunt.requestedMarket("interior designers in Japan")?.country, "Japan");
    assert.equal(hunt.requestedMarket("gyms in Seoul, South Korea")?.country, "South Korea");
    assert.equal(hunt.requestedMarket("real estate agents in Malaysia")?.english, true);
    // Korean, Thai and Japanese names survive: Hangul is not split into pieces, Thai vowel marks are allowed.
    assert.equal(hunt.plainCity("서울"), "서울");
    assert.equal(hunt.plainCity("Düsseldorf"), "Dusseldorf");
    assert.ok(hunt.validPart("กรุงเทพมหานคร"));
    assert.ok(hunt.validPart("東京"));
    const plan = hunt.cleanPlan({ searches: [{ industry: "インテリアデザイン", city: "東京", country: "Japan" }, { industry: "marketing agency", city: "กรุงเทพมหานคร", country: "Thailand" }] });
    assert.equal(plan.searches.length, 2);
  });

  test("without an AI key, a question about the USA gets English searches in US cities", async () => {
    const plan = await hunt.planHunt("Find real estate agents in USA who'd need AI videos", (() => { throw new Error("no network"); }) as unknown as typeof fetch);
    assert.ok(plan.searches.length >= 3);
    assert.ok(plan.searches.every(s => s.country === "United States"));
    assert.ok(plan.searches.every(s => !["Düsseldorf", "Köln"].includes(s.city)));
    assert.equal(plan.searches[0].industry, "real estate agent");
  });

  test("the AI's searches outside the asked-for country are dropped, and it is asked again if none are left", async () => {
    process.env.OPENROUTER_API_KEY = "test-key";
    const bodies: string[] = [];
    const answers = [
      { summary: "NRW", searches: [{ industry: "Immobilienmakler", city: "Düsseldorf", country: "Germany", why: "x" }] },
      { summary: "US", searches: [{ industry: "real estate agent", city: "Miami", country: "USA", why: "Listings need video." },
        { industry: "Immobilienmakler", city: "Köln", country: "Germany", why: "x" }] },
    ];
    const fake = (async (_url: string, init: RequestInit) => {
      bodies.push(String(init.body));
      const answer = answers[bodies.length - 1];
      return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }), { status: 200 });
    }) as unknown as typeof fetch;
    try {
      const plan = await hunt.planHunt("Find real estate agents in USA who'd need AI videos", fake);
      assert.equal(bodies.length, 2, "asked again after an all-Germany answer");
      assert.match(bodies[0], /United States/);
      assert.deepEqual(plan.searches.map(s => [s.industry, s.city, s.country]), [["real estate agent", "Miami", "United States"]]);
    } finally { delete process.env.OPENROUTER_API_KEY; }
  });

  test("an empty plan cannot start", async () => {
    await assert.rejects(hunt.startHunt({ searches: [] }), /at least one search/);
  });

  test("discovery rows already in the database are not added again", async () => {
    const jobId = "11111111-2222-3333-4444-555555555555";
    await files.writeStored(`discovery_jobs/${jobId}/leads.csv`,
      "company,website,phone,address,source_id\r\n\"Alt GmbH\",\"https://alt.de\",\"0211 1\",\"A\",\"c1\"\r\n\"Neu GmbH\",\"https://neu.de\",\"0211 2\",\"B\",\"c2\"\r\n");
    await db.insertImportedProspects([{ lead_number: "imp-" + "a".repeat(24), company: "Alt GmbH", website: "https://alt.de", source_id: "c1" }]);
    const candidates = await imports.discoveryCandidates(jobId);
    assert.deepEqual(candidates.map(c => [c.company, c.import_status]), [["Alt GmbH", "EXISTING"], ["Neu GmbH", "NEW"]]);
    const row = imports.prospectRow(candidates[1], jobId);
    assert.equal(row.contact_permission, "NOT_ASSESSED_DO_NOT_SEND");
    assert.equal(row.discovery_job_id, jobId);
  });

  test("a repeat search does not add the same business again, however it is written", async () => {
    const jobId = "22222222-3333-4444-5555-666666666666";
    await db.insertImportedProspects([{ lead_number: "imp-" + "b".repeat(24), company: "Autohaus Müller GmbH & Co. KG",
      website: "https://www.mueller-autos.de/", phone: "+49 211 1234567", source_id: "cid-mueller" }]);
    await files.writeStored(`discovery_jobs/${jobId}/leads.csv`, [
      "company,website,phone,address,source_id",
      // Same Maps place, different wording: same business.
      '"Autohaus Müller","","","Königsallee 1, 40212 Düsseldorf","cid-mueller"',
      // Same website, no place id (for example from OpenStreetMap): same business.
      '"Mueller Autos","http://mueller-autos.de/kontakt","","X","osm-1"',
      // Same name without the legal form and the same phone: same business.
      '"Autohaus Müller","","0211 1234567","Y",""',
      // Only the phone matches: a possible duplicate for a person to check, never added by a hunt.
      '"Zentrale Autohandel","","0211/1234567","Z","cid-z"',
      // Listed twice in this one search with different place ids: added once.
      '"Neu Media","https://neu-media.de","0211 7654321","Q","cid-n1"',
      '"Neu Media GmbH","https://www.neu-media.de/","","R","cid-n2"',
    ].join("\r\n") + "\r\n");
    const candidates = await imports.discoveryCandidates(jobId);
    assert.deepEqual(candidates.map(c => c.import_status),
      ["EXISTING", "EXISTING", "EXISTING", "POSSIBLE_DUPLICATE", "NEW", "EXISTING"]);
    assert.match(candidates[5].match_reason, /listed twice in this search/);
  });

  test("a deleted lead is gone, and a later search does not add it back; an emailed lead is kept", async () => {
    const gone = "imp-" + "c".repeat(24), mailed = "imp-" + "d".repeat(24);
    await db.insertImportedProspects([
      { lead_number: gone, company: "Weg Damit GmbH", website: "https://weg-damit.de", phone: "0211 9988776", source_id: "cid-weg" },
      { lead_number: mailed, company: "Schon Gemailt", website: "https://gemailt.de", source_id: "cid-mail" },
    ]);
    await db.database().run("INSERT INTO send_log (lead_number, to_email, subject, content_hash, mode, status, created_at) VALUES (?, 'a@gemailt.de', 's', 'h', 'live', 'sent', ?)", [mailed, db.now()]);
    const result = await db.deleteProspects([gone, mailed], "tester");
    assert.deepEqual(result.deleted, [gone]);
    assert.deepEqual(result.kept.map(k => k.lead_number), [mailed]);
    assert.equal(await db.getProspect(gone), null);
    assert.ok(await db.getProspect(mailed));

    const jobId = "33333333-4444-5555-6666-777777777777";
    await files.writeStored(`discovery_jobs/${jobId}/leads.csv`,
      "company,website,phone,address,source_id\r\n\"Weg Damit\",\"https://www.weg-damit.de/\",\"\",\"X\",\"cid-other\"\r\n");
    const [again] = await imports.discoveryCandidates(jobId);
    assert.equal(again.import_status, "EXISTING");
    assert.match(again.match_reason, /deleted this before/);
  });
});

describe("found emails", async () => {
  const quality = await import("../app/lib/email-quality.ts");
  test("website-software and placeholder addresses are dropped; the business's own domain comes first", () => {
    assert.deepEqual(quality.usableEmails("bugreport@moatable.com; jenna@gmail.com; info@chariff.com; abc@example.com", "https://www.chariff.com/"),
      ["info@chariff.com", "jenna@gmail.com"]);
    assert.ok(quality.isJunkEmail("noreply@makler.de"));
    assert.ok(quality.isJunkEmail("605a7baede844d278b89dc95ae0a9123@sentry-next.wixpress.com"));
    assert.equal(quality.matchesWebsite("team@mail.makler.de", "https://makler.de"), true);
  });

  test("an imported lead keeps its usable emails and loses junk ones", () => {
    const row = imports.prospectRow({ key: "e".repeat(24), company: "Chariff", website: "https://chariff.com", email: "bugreport@moatable.com",
      emails: "bugreport@moatable.com; jenna@chariff.com", import_status: "NEW", match_reason: "" }, "job");
    assert.equal(row.email, "jenna@chariff.com");
    assert.equal(row.emails, "jenna@chariff.com");
    const junkOnly = imports.prospectRow({ key: "f".repeat(24), company: "Miami Realty", website: "https://mrsg.com", email: "bugreport@moatable.com",
      emails: "bugreport@moatable.com", import_status: "NEW", match_reason: "" }, "job");
    assert.equal(junkOnly.email, "");
    assert.equal(junkOnly.email_status, "not_found");
  });

  test("a client search adds only businesses with an email unless switched off", () => {
    assert.equal(hunt.cleanPlan({ searches: [] }).emailOnly, true);
    assert.equal(hunt.cleanPlan({ searches: [], emailOnly: false }).emailOnly, false);
  });
});

describe("search size", () => {
  test("a client search can ask for up to 100 businesses per search", () => {
    assert.equal(hunt.cleanPlan({ searches: [], perSearch: 100 }).perSearch, 100);
    assert.equal(hunt.cleanPlan({ searches: [], perSearch: 50 }).perSearch, 50);
    assert.equal(hunt.cleanPlan({ searches: [], perSearch: 101 }).perSearch, 20);
    assert.equal(hunt.HUNT_VERSION, 4);
  });
});
