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

function seed() {
  const conn = db.getDb();
  conn.exec("DELETE FROM approval_events; DELETE FROM opportunities; DELETE FROM prospect_scores; DELETE FROM proposals; DELETE FROM research_results; DELETE FROM review_events; DELETE FROM reviews; DELETE FROM prospects;");
  db.insertImportedProspects([{ lead_number: "imp-" + "a".repeat(24), company: "Example Karosserie", website: "https://www.example.de/", phone: "0211 1234567" }]);
  conn.prepare("INSERT INTO research_results (lead_number, data, ai_status, updated_at) VALUES (?, ?, ?, ?)")
    .run("imp-" + "a".repeat(24), JSON.stringify(research), research.ai_status, research.updated_at);
  conn.prepare(`INSERT INTO opportunities (lead_number, service, fit, confidence, title, hypothesis, insight_question,
    reasons, evidence, source, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'rules', ?)`)
    .run("imp-" + "a".repeat(24), opportunity.service, opportunity.fit, opportunity.confidence, opportunity.title,
      opportunity.hypothesis, opportunity.insight_question, JSON.stringify(opportunity.reasons),
      JSON.stringify(opportunity.evidence), research.updated_at);
}
const LEAD = "imp-" + "a".repeat(24);

before(() => db.getDb());
beforeEach(seed);
after(() => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

describe("prospects", () => {
  test("imported prospects get dedup keys and default to PENDING", () => {
    const lead = db.getProspect(LEAD);
    assert.ok(lead);
    assert.equal(lead.domain, "example.de");
    assert.equal(lead.phone_key, "492111234567");
    assert.equal(lead.human_decision, "PENDING");
    assert.equal(lead.origin, "imported");
  });

  test("a batch with a duplicate id inserts nothing", () => {
    assert.throws(() => db.insertImportedProspects([
      { lead_number: "imp-" + "b".repeat(24), company: "New One" },
      { lead_number: LEAD, company: "Duplicate" },
    ]));
    assert.equal(db.getProspect("imp-" + "b".repeat(24)), null);
  });
});

describe("reviews", () => {
  test("saving a review stores the decision and appends history", () => {
    db.saveReview(LEAD, "NEEDS_RESEARCH", "Check opening hours", "tester");
    db.saveReview(LEAD, "SHORTLIST", "Good fit", "tester");
    db.saveReview(LEAD, "SHORTLIST", "Good fit", "tester"); // unchanged: no new event
    assert.equal(db.getProspect(LEAD)?.human_decision, "SHORTLIST");
    const history = db.reviewHistory(LEAD);
    assert.deepEqual(history.map(e => e.decision), ["SHORTLIST", "NEEDS_RESEARCH"]);
  });

  test("the schema rejects unknown decisions", () => {
    assert.throws(() => db.saveReview(LEAD, "APPROVED" as never, "", "tester"));
  });
});

describe("outreach approval", () => {
  function draft() {
    const created = store.createDraft(LEAD);
    assert.equal(created.code, 200);
    return (created as { proposal: { title: string } }).proposal;
  }

  test("cannot approve before the prospect is shortlisted", () => {
    draft();
    assert.match(store.approvalBlocker(LEAD) || "", /Shortlist/);
    const result = store.approveDraft(LEAD, store.contentHash(store.readDraft(LEAD)!), "tester", "");
    assert.equal(result.code, 409);
  });

  test("approval pins the exact content; an edit voids it", () => {
    draft();
    db.saveReview(LEAD, "SHORTLIST", "", "tester");
    const proposal = store.readDraft(LEAD)!;
    assert.equal(store.approveDraft(LEAD, "0".repeat(64), "tester", "").code, 409, "stale hash is refused");
    assert.equal(store.approveDraft(LEAD, store.contentHash(proposal), "tester", "Looks right").code, 200);
    assert.equal(store.isApprovedForOutreach(store.readDraft(LEAD)), true);

    // Saving identical content keeps the approval.
    const same = { title: proposal.title, body: proposal.body, reviewer_notes: "note", price_eur: proposal.price_eur,
      service_id: proposal.service_id, language: proposal.language };
    store.saveDraftEdits(LEAD, same, "tester");
    assert.equal(store.readDraft(LEAD)?.status, "APPROVED");

    // Changing the text voids it.
    store.saveDraftEdits(LEAD, { ...same, body: proposal.body + "\nExtra line." }, "tester");
    assert.equal(store.readDraft(LEAD)?.status, "DRAFT");
    assert.equal(store.isApprovedForOutreach(store.readDraft(LEAD)), false);
    assert.deepEqual(db.approvalHistory(LEAD).map(e => e.action), ["INVALIDATED", "APPROVED"]);
  });

  test("a rerun that still finds the quote keeps the draft valid", () => {
    draft();
    db.saveReview(LEAD, "SHORTLIST", "", "tester");
    db.getDb().prepare("UPDATE research_results SET data = ? WHERE lead_number = ?")
      .run(JSON.stringify({ ...research, updated_at: "2026-12-01T00:00:00.000Z" }), LEAD);
    assert.equal(store.approvalBlocker(LEAD), null);
  });

  test("evidence that disappears from the website blocks approval", () => {
    draft();
    db.saveReview(LEAD, "SHORTLIST", "", "tester");
    db.getDb().prepare("UPDATE research_results SET data = ? WHERE lead_number = ?")
      .run(JSON.stringify({ ...research, pages: [{ url: "https://example.de/service", excerpt: "New text only." }] }), LEAD);
    assert.match(store.approvalBlocker(LEAD) || "", /evidence/);
    assert.equal(store.saveDraftEdits(LEAD, { ...store.readDraft(LEAD)!, body: "Changed body text here" }, "t").code, 409);
  });

  test("the draft opens with the quote, asks one question and names no price", () => {
    draft();
    const proposal = store.readDraft(LEAD)!;
    assert.equal(proposal.language, "de");
    assert.equal(proposal.service_id, "ai_automation");
    assert.ok(proposal.body.includes(`„${QUOTE}“`));
    assert.equal(proposal.body.split("?").length - 1, 1);
    assert.equal(proposal.price_eur, "");
    assert.doesNotMatch(proposal.body, /€|EUR/);
  });

  test("a service without evidence is refused; regenerating replaces an unapproved draft", () => {
    assert.equal(store.createDraft(LEAD, "ai_video_marketing").code, 409);
    draft();
    assert.equal(store.createDraft(LEAD, "ai_automation", "en", true).code, 200);
    assert.equal(store.readDraft(LEAD)?.language, "en");
    db.saveReview(LEAD, "SHORTLIST", "", "tester");
    store.approveDraft(LEAD, store.contentHash(store.readDraft(LEAD)!), "tester", "");
    assert.equal(store.createDraft(LEAD, "ai_automation", "de", true).code, 409, "approved drafts are never overwritten");
  });

  test("rejected prospects get no draft", () => {
    db.saveReview(LEAD, "REJECTED", "", "tester");
    assert.equal(store.createDraft(LEAD).code, 409);
  });

  test("revoking, or moving off the shortlist, withdraws approval", () => {
    draft();
    db.saveReview(LEAD, "SHORTLIST", "", "tester");
    store.approveDraft(LEAD, store.contentHash(store.readDraft(LEAD)!), "tester", "");
    assert.equal(store.revokeApproval(LEAD, "tester", "Changed my mind").code, 200);
    assert.equal(store.readDraft(LEAD)?.status, "DRAFT");

    store.approveDraft(LEAD, store.contentHash(store.readDraft(LEAD)!), "tester", "");
    db.saveReview(LEAD, "REJECTED", "Not a fit", "tester");
    store.revokeIfRejected(LEAD, "REJECTED", "tester");
    assert.equal(store.readDraft(LEAD)?.status, "DRAFT");
    assert.deepEqual(db.approvalHistory(LEAD).map(e => e.action), ["REVOKED", "APPROVED", "REVOKED", "APPROVED"]);
  });

  test("a second draft for the same prospect is refused", () => {
    draft();
    assert.equal(store.createDraft(LEAD, "ai_automation", "en").code, 409);
  });
});

describe("identity keys", async () => {
  const { domainKey, normalizeName, phoneKey } = await import("../app/lib/identity.ts");
  test("match lead_db.py", () => {
    assert.equal(domainKey("https://WWW.Example.de/path"), "example.de");
    assert.equal(domainKey("https://www.facebook.com/shop"), "");
    assert.equal(phoneKey("+49 (0)211 1234567"), "492111234567");
    assert.equal(phoneKey("0211 1234567"), "492111234567");
    assert.equal(normalizeName("Müller & Söhne"), "muller sohne");
  });
});

describe("opportunity ranking", () => {
  test("ranks by score, attaches opportunities and leaves out rejected prospects", () => {
    const B = "imp-" + "b".repeat(24);
    db.insertImportedProspects([{ lead_number: B, company: "Second Business" }]);
    const conn = db.getDb();
    const score = conn.prepare(`INSERT INTO prospect_scores (lead_number, score, breakdown, reasons, top_service,
      research_status, scored_at) VALUES (?, ?, '{"fit":1,"evidence":1,"activity":1,"reachability":1}', '["r"]', ?, 'read', ?)`);
    score.run(LEAD, 40, "ai_receptionist", db.now());
    score.run(B, 70, "ai_automation", db.now());
    conn.prepare(`INSERT INTO opportunities (lead_number, service, fit, confidence, title, hypothesis, reasons, evidence,
      source, created_at) VALUES (?, 'ai_automation', 80, 'high', 't', 'h', '["a"]', '[]', 'rules', ?)`).run(B, db.now());

    const ranked = db.rankedProspects(30);
    assert.deepEqual(ranked.map(r => [r.rank, r.lead_number]), [[1, B], [2, LEAD]]);
    assert.equal(ranked[0].opportunities[0].reasons[0], "a");
    assert.deepEqual(db.researchCoverage(), { prospects: 2, researched: 2, unreadable: 0, rejected: 0 });

    db.saveReview(B, "REJECTED", "", "tester");
    assert.deepEqual(db.rankedProspects(30).map(r => r.lead_number), [LEAD]);
    assert.ok(db.serviceCatalogue().some(s => s.id === "ai_receptionist"));
  });
});
