// Phase 8: analytics and conversion learning.
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-analytics-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");
delete process.env.ANALYTICS_MIN_SAMPLE;

const db = await import("../app/lib/db.ts");
const a = await import("../app/analytics.ts");

let n = 0;
/** One prospect, scored, emailed (optionally) and answered (optionally). */
function lead(o: { category?: string; city?: string; service?: string; score?: number; mode?: "live" | "test";
  sent?: boolean; reply?: "reply" | "opt_out" | "bounce" | "auto_reply"; interested?: boolean; followUp?: boolean } = {}) {
  const conn = db.openSqlite();
  const id = `imp-${String(++n).padStart(24, "0")}`;
  const t = db.now();
  conn.prepare(`INSERT INTO prospects (lead_number, company, category, address, email, origin, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, 'imported', ?, ?)`).run(id, `Firma ${n}`, o.category || "Autowerkstatt", `Str. 1, 40227 ${o.city || "Düsseldorf"}`, `info${n}@x${n}.de`, t, t);
  conn.prepare("INSERT INTO prospect_scores (lead_number, score, breakdown, reasons, top_service, scored_at) VALUES (?, ?, '{}', '[]', ?, ?)")
    .run(id, o.score ?? 65, o.service || "ai_receptionist", t);
  conn.prepare(`INSERT INTO opportunities (lead_number, service, fit, confidence, title, hypothesis, reasons, evidence, source, created_at)
    VALUES (?, ?, 60, 'medium', 't', 'h', '[]', ?, 'rules', ?)`).run(id, o.service || "ai_receptionist", JSON.stringify([{ signal: "phone_only" }]), t);
  if (o.sent === false) return id;
  conn.prepare(`INSERT INTO proposals (lead_number, company, service_id, language, title, body, evidence_hash, created_at, updated_at)
    VALUES (?, ?, ?, 'de', 't', 'b', 'e', ?, ?)`).run(id, `Firma ${n}`, o.service || "ai_receptionist", t, t);
  conn.prepare(`INSERT INTO send_log (lead_number, to_email, subject, content_hash, mode, status, created_at, step) VALUES (?, 'x', 's', 'h', ?, 'sent', ?, 0)`)
    .run(id, o.mode || "live", "2026-11-02T09:00:00.000Z");
  if (o.followUp) conn.prepare(`INSERT INTO send_log (lead_number, to_email, subject, content_hash, mode, status, created_at, step) VALUES (?, 'x', 's', 'h', ?, 'sent', ?, 1)`)
    .run(id, o.mode || "live", "2026-11-06T09:00:00.000Z");
  if (o.reply) conn.prepare(`INSERT INTO replies (lead_number, kind, outcome, received_at, source, created_at) VALUES (?, ?, ?, ?, 'manual', ?)`)
    .run(id, o.reply, o.interested ? "interested" : "", o.followUp ? "2026-11-07T10:00:00.000Z" : "2026-11-03T09:00:00.000Z", t);
  return id;
}

beforeEach(async () => {
  db.openSqlite().exec("DELETE FROM replies; DELETE FROM send_log; DELETE FROM proposals; DELETE FROM opportunities; DELETE FROM prospect_scores; DELETE FROM do_not_contact; DELETE FROM reviews; DELETE FROM prospects;");
});
after(async () => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

describe("analytics", () => {
  test("place names come from the postcode part of the address", async () => {
    assert.equal(a.placeOf("Oberbilker Allee 280, 40227 Düsseldorf-Stadtbezirk 3"), "Düsseldorf");
    assert.equal(a.placeOf("Ludenberger Str. 2, 40699 Erkrath"), "Erkrath");
    assert.equal(a.placeOf("Hauptstr. 5, 50667 Köln, Deutschland"), "Köln");
    assert.equal(a.placeOf(""), "unknown");
  });

  test("funnel and totals count live sends, and fall back to test sends", async () => {
    lead({ mode: "test", reply: "reply", interested: true });
    assert.equal((await a.activeMode()), "test");
    lead({ reply: "reply" }); lead({ reply: "opt_out" }); lead({ reply: "bounce" }); lead({ reply: "auto_reply" }); lead({ sent: false });
    assert.equal((await a.activeMode()), "live");
    const r = await a.report();
    assert.equal(r.totals.contacted, 4);
    assert.equal(r.totals.replied, 1);    // an opt-out, bounce or auto-reply is not a reply
    assert.equal(r.totals.opted_out, 1);
    assert.equal(r.totals.bounced, 1);
    assert.equal(r.totals.interested, 0); // the interested reply was a test send
    assert.equal(r.funnel.find(f => f.stage === "Found")!.count, 6);
    assert.equal((await a.report("test")).totals.interested, 1);
  });

  test("replies are credited to the email they answered", async () => {
    lead({ reply: "reply" }); lead({ reply: "reply", followUp: true }); lead({ followUp: true });
    assert.deepEqual((await a.report()).by_step.map(s => s.replies), [1, 1, 0]);
  });

  test("small groups are shrunk and produce no lessons", async () => {
    lead({ category: "Friseur", reply: "reply" }); lead({ category: "Friseur", reply: "reply" });
    for (let i = 0; i < 6; i++) lead({ category: "Autowerkstatt" });
    const r = await a.report();
    const friseur = r.segments.category.find((s: { value: string }) => s.value === "Friseur");
    assert.equal(friseur.rate, 1);
    assert.ok(friseur.smoothed < 0.5, "two of two must not read as 100%");
    assert.equal(friseur.enough, false);
    assert.deepEqual(r.lessons, []);
  });

  test("a clear difference in a big enough group becomes a lesson and moves suggestions", async () => {
    for (let i = 0; i < 20; i++) lead({ category: "Friseur", reply: i < 12 ? "reply" : undefined });
    for (let i = 0; i < 20; i++) lead({ category: "Autowerkstatt", reply: i < 1 ? "reply" : undefined });
    const fresh = [lead({ category: "Autowerkstatt", sent: false, score: 80 }), lead({ category: "Friseur", sent: false, score: 50 })];
    const r = await a.report();
    assert.ok(r.lessons.some((l: { kind: string; text: string }) => l.kind === "better" && l.text.includes("Friseur")), JSON.stringify(r.lessons));
    assert.ok(r.lessons.some((l: { kind: string; text: string }) => l.kind === "worse" && l.text.includes("Autowerkstatt")));
    assert.deepEqual(r.suggestions.map((s: { lead_number: string }) => s.lead_number), [fresh[1], fresh[0]]);
    assert.match(r.suggestions[0].reasons.join(" "), /Friseur replies more often/);
  });

  test("suggestions skip contacted, rejected and do-not-contact leads", async () => {
    lead({ reply: "reply" });
    const blocked = lead({ sent: false });
    const rejected = lead({ sent: false });
    const ok = lead({ sent: false });
    db.openSqlite().prepare("INSERT INTO do_not_contact (value, kind, reason, added_at) VALUES (?, 'email', 'test', ?)").run(`info${n - 2}@x${n - 2}.de`, db.now());
    await db.saveReview(rejected, "REJECTED", "", "me");
    assert.deepEqual((await a.report()).suggestions.map((s: { lead_number: string }) => s.lead_number), [ok]);
    assert.ok(blocked);
  });

  test("wilson interval is sane", async () => {
    const [low, high] = a.wilson(5, 10);
    assert.ok(low > 0.2 && low < 0.5 && high > 0.5 && high < 0.8);
    assert.deepEqual(a.wilson(0, 0), [0, 1]);
  });
});
