// Run from lead-hunter-dashboard/: npm test
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-test-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");

const db = await import("../app/lib/db.ts");
const store = await import("../app/proposal-store.ts");

const QUOTE = "Senden Sie uns Schadensbilder und wir ermitteln die anfallenden Kosten.";
const research = {
  ai_status: "evidence_only",
  evidence_status: "read",
  updated_at: "2026-11-09T10:00:00.000Z",
  pages: [{ url: "https://example.de/service", kind: "services", excerpt: `Intro. ${QUOTE} More text.` }],
};
// Phase 3 output: one opportunity whose evidence quotes the services page.
const opportunity = {
  service: "ai_automation", fit: 60, confidence: "medium", title: "Enquiry and quote handling looks manual",
  hypothesis: "h", insight_question: "q", reasons: ["Customers request quotes"],
  evidence: [{ signal: "quote_request", label: "Customers request quotes", url: "https://example.de/service", quote: QUOTE }],
};

async function seed() {
  const conn = db.openSqlite();
  conn.exec("DELETE FROM approval_events; DELETE FROM opportunities; DELETE FROM prospect_scores; DELETE FROM proposals; DELETE FROM research_results; DELETE FROM review_events; DELETE FROM reviews; DELETE FROM prospects;");
  await db.insertImportedProspects([{ lead_number: "imp-" + "a".repeat(24), company: "Example Karosserie", website: "https://www.example.de/", phone: "0211 1234567" }]);
  conn.prepare("INSERT INTO research_results (lead_number, data, ai_status, updated_at) VALUES (?, ?, ?, ?)")
    .run("imp-" + "a".repeat(24), JSON.stringify(research), research.ai_status, research.updated_at);
  conn.prepare(`INSERT INTO opportunities (lead_number, service, fit, confidence, title, hypothesis, insight_question,
    reasons, evidence, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'rules', ?)`)
    .run("imp-" + "a".repeat(24), opportunity.service, opportunity.fit, opportunity.confidence, opportunity.title,
      opportunity.hypothesis, opportunity.insight_question, JSON.stringify(opportunity.reasons),
      JSON.stringify(opportunity.evidence), research.updated_at);
}
const LEAD = "imp-" + "a".repeat(24);

// These tests cover choosing between services, so the default "Only pitch" (AI films) lock is lifted.
before(async () => { db.openSqlite(); await (await import("../app/lib/business-profile.ts")).saveProfile({ only_service: "" }); });
beforeEach(seed);
after(async () => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

describe("prospects", () => {
  test("imported prospects get dedup keys and default to PENDING", async () => {
    const lead = await db.getProspect(LEAD);
    assert.ok(lead);
    assert.equal(lead.domain, "example.de");
    assert.equal(lead.phone_key, "492111234567");
    assert.equal(lead.human_decision, "PENDING");
    assert.equal(lead.origin, "imported");
  });

  test("a batch with a duplicate id inserts nothing", async () => {
    await assert.rejects(async () => (await db.insertImportedProspects([
      { lead_number: "imp-" + "b".repeat(24), company: "New One" },
      { lead_number: LEAD, company: "Duplicate" },
    ])));
    assert.equal((await db.getProspect("imp-" + "b".repeat(24))), null);
  });
});

describe("reviews", () => {
  test("saving a review stores the decision and appends history", async () => {
    await db.saveReview(LEAD, "NEEDS_RESEARCH", "Check opening hours", "tester");
    await db.saveReview(LEAD, "SHORTLIST", "Good fit", "tester");
    await db.saveReview(LEAD, "SHORTLIST", "Good fit", "tester"); // unchanged: no new event
    assert.equal((await db.getProspect(LEAD))?.human_decision, "SHORTLIST");
    const history = await db.reviewHistory(LEAD);
    assert.deepEqual(history.map(e => e.decision), ["SHORTLIST", "NEEDS_RESEARCH"]);
  });

  test("the schema rejects unknown decisions", async () => {
    await assert.rejects(async () => (await db.saveReview(LEAD, "APPROVED" as never, "", "tester")));
  });
});

describe("outreach approval", () => {
  async function draft() {
    const created = await store.createDraft(LEAD);
    assert.equal(created.code, 200);
    return (created as { proposal: { title: string } }).proposal;
  }

  test("approving a draft shortlists the prospect; a rejected prospect cannot be approved", async () => {
    await draft();
    assert.equal(await store.approvalBlocker(LEAD), null);
    assert.equal((await store.approveDraft(LEAD, store.contentHash((await store.readDraft(LEAD))!), "tester", "")).code, 200);
    assert.equal((await db.getReview(LEAD))?.decision, "SHORTLIST");
    await store.revokeApproval(LEAD, "tester", "");
    await db.saveReview(LEAD, "REJECTED", "", "tester");
    assert.match((await store.approvalBlocker(LEAD)) || "", /rejected/);
    assert.equal((await store.approveDraft(LEAD, store.contentHash((await store.readDraft(LEAD))!), "tester", "")).code, 409);
  });

  test("approval pins the exact content; an edit voids it", async () => {
    await draft();
    await db.saveReview(LEAD, "SHORTLIST", "", "tester");
    const proposal = (await store.readDraft(LEAD))!;
    assert.equal((await store.approveDraft(LEAD, "0".repeat(64), "tester", "")).code, 409, "stale hash is refused");
    assert.equal((await store.approveDraft(LEAD, store.contentHash(proposal), "tester", "Looks right")).code, 200);
    assert.equal((await store.isApprovedForOutreach((await store.readDraft(LEAD)))), true);

    // Saving identical content keeps the approval.
    const same = { title: proposal.title, body: proposal.body, reviewer_notes: "note", price_eur: proposal.price_eur,
      service_id: proposal.service_id, language: proposal.language };
    await store.saveDraftEdits(LEAD, same, "tester");
    assert.equal((await store.readDraft(LEAD))?.status, "APPROVED");

    // Changing the text voids it.
    await store.saveDraftEdits(LEAD, { ...same, body: proposal.body + "\nExtra line." }, "tester");
    assert.equal((await store.readDraft(LEAD))?.status, "DRAFT");
    assert.equal((await store.isApprovedForOutreach((await store.readDraft(LEAD)))), false);
    assert.deepEqual((await db.approvalHistory(LEAD)).map(e => e.action), ["INVALIDATED", "APPROVED"]);
  });

  test("a rerun that still finds the quote keeps the draft valid", async () => {
    await draft();
    await db.saveReview(LEAD, "SHORTLIST", "", "tester");
    db.openSqlite().prepare("UPDATE research_results SET data = ? WHERE lead_number = ?")
      .run(JSON.stringify({ ...research, updated_at: "2026-12-01T00:00:00.000Z" }), LEAD);
    assert.equal((await store.approvalBlocker(LEAD)), null);
  });

  test("evidence that disappears from the website blocks approval", async () => {
    await draft();
    await db.saveReview(LEAD, "SHORTLIST", "", "tester");
    db.openSqlite().prepare("UPDATE research_results SET data = ? WHERE lead_number = ?")
      .run(JSON.stringify({ ...research, pages: [{ url: "https://example.de/service", excerpt: "New text only." }] }), LEAD);
    assert.match((await store.approvalBlocker(LEAD)) || "", /evidence/);
    assert.equal((await store.saveDraftEdits(LEAD, { ...(await store.readDraft(LEAD))!, body: "Changed body text here" }, "t")).code, 409);
  });

  test("the draft opens with the quote, asks one question and names no price", async () => {
    await draft();
    const proposal = (await store.readDraft(LEAD))!;
    assert.equal(proposal.language, "de");
    assert.equal(proposal.service_id, "ai_automation");
    assert.ok(proposal.body.includes(`„${QUOTE}“`));
    assert.equal(proposal.body.split("?").length - 1, 1);
    assert.equal(proposal.price_eur, "");
    assert.doesNotMatch(proposal.body, /€|EUR/);
  });

  test("a service without evidence is refused; regenerating replaces an unapproved draft", async () => {
    assert.equal((await store.createDraft(LEAD, "ai_video_marketing")).code, 409);
    await draft();
    assert.equal((await store.createDraft(LEAD, "ai_automation", "en", true)).code, 200);
    assert.equal((await store.readDraft(LEAD))?.language, "en");
    await db.saveReview(LEAD, "SHORTLIST", "", "tester");
    (await store.approveDraft(LEAD, store.contentHash((await store.readDraft(LEAD))!), "tester", ""));
    assert.equal((await store.createDraft(LEAD, "ai_automation", "de", true)).code, 409, "approved drafts are never overwritten");
  });

  test("rejected prospects get no draft", async () => {
    await db.saveReview(LEAD, "REJECTED", "", "tester");
    assert.equal((await store.createDraft(LEAD)).code, 409);
  });

  test("revoking, or moving off the shortlist, withdraws approval", async () => {
    await draft();
    await db.saveReview(LEAD, "SHORTLIST", "", "tester");
    (await store.approveDraft(LEAD, store.contentHash((await store.readDraft(LEAD))!), "tester", ""));
    assert.equal((await store.revokeApproval(LEAD, "tester", "Changed my mind")).code, 200);
    assert.equal((await store.readDraft(LEAD))?.status, "DRAFT");

    (await store.approveDraft(LEAD, store.contentHash((await store.readDraft(LEAD))!), "tester", ""));
    await db.saveReview(LEAD, "REJECTED", "Not a fit", "tester");
    await store.revokeIfRejected(LEAD, "REJECTED", "tester");
    assert.equal((await store.readDraft(LEAD))?.status, "DRAFT");
    assert.deepEqual((await db.approvalHistory(LEAD)).map(e => e.action), ["REVOKED", "APPROVED", "REVOKED", "APPROVED"]);
  });

  test("a second draft for the same prospect is refused", async () => {
    await draft();
    assert.equal((await store.createDraft(LEAD, "ai_automation", "en")).code, 409);
  });
});

describe("identity keys", async () => {
  const { domainKey, normalizeName, phoneKey } = await import("../app/lib/identity.ts");
  test("match lead_db.py", async () => {
    assert.equal(domainKey("https://WWW.Example.de/path"), "example.de");
    assert.equal(domainKey("https://www.facebook.com/shop"), "");
    assert.equal(phoneKey("+49 (0)211 1234567"), "492111234567");
    assert.equal(phoneKey("0211 1234567"), "492111234567");
    assert.equal(normalizeName("Müller & Söhne"), "muller sohne");
  });
});

describe("opportunity ranking", () => {
  test("ranks by score, attaches opportunities and leaves out rejected prospects", async () => {
    const B = "imp-" + "b".repeat(24);
    await db.insertImportedProspects([{ lead_number: B, company: "Second Business" }]);
    const conn = db.openSqlite();
    const score = conn.prepare(`INSERT INTO prospect_scores (lead_number, score, breakdown, reasons, top_service,
      research_status, scored_at) VALUES (?, ?, '{"fit":1,"evidence":1,"activity":1,"reachability":1}', '["r"]', ?, 'read', ?)`);
    score.run(LEAD, 40, "ai_receptionist", db.now());
    score.run(B, 70, "ai_automation", db.now());
    conn.prepare(`INSERT INTO opportunities (lead_number, service, fit, confidence, title, hypothesis, reasons, evidence,
      source, created_at) VALUES (?, 'ai_automation', 80, 'high', 't', 'h', '["a"]', '[]', 'rules', ?)`).run(B, db.now());

    const ranked = await db.rankedProspects(30);
    assert.deepEqual(ranked.map(r => [r.rank, r.lead_number]), [[1, B], [2, LEAD]]);
    assert.equal(ranked[0].opportunities[0].reasons[0], "a");
    assert.deepEqual((await db.researchCoverage()), { prospects: 2, researched: 2, unreadable: 0, rejected: 0 });

    await db.saveReview(B, "REJECTED", "", "tester");
    assert.deepEqual((await db.rankedProspects(30)).map(r => r.lead_number), [LEAD]);
    assert.ok(db.serviceCatalogue().some(s => s.id === "ai_receptionist"));
  });
});
