// Phase 6: follow-ups and reply tracking.
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-followup-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");
process.env.MS_CLIENT_ID = "test-client";

const db = await import("../app/lib/db.ts");
const store = await import("../app/proposal-store.ts");
const send = await import("../app/send-store.ts");
const follow = await import("../app/follow-up-store.ts");
const reply = await import("../app/reply-store.ts");
const dnc = await import("../app/lib/do-not-contact.ts");
const deals = await import("../app/deal-store.ts");
const profile = await import("../app/lib/business-profile.ts");

const LEAD = "imp-" + "d".repeat(24);
const QUOTE = "Senden Sie uns Schadensbilder und wir ermitteln die anfallenden Kosten.";
const TO = "info@karosserie-beispiel.de";
const DAY = 86_400_000;
const ok202 = (async () => new Response(null, { status: 202 })) as unknown as typeof fetch;

function writeToken(scope = "Mail.Send Mail.Read User.Read") {
  const file = path.join(folder, "connections", "microsoft.json");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ access_token: "at", refresh_token: "rt", expires_at: Date.now() + 3600_000, account: "me@x.example", scope }));
}

/** A prospect whose first email went out live `daysAgo` days ago. */
async function emailed(daysAgo: number) {
  const conn = db.openSqlite();
  conn.exec("DELETE FROM deals; DELETE FROM replies; DELETE FROM follow_ups; DELETE FROM send_log; DELETE FROM do_not_contact; DELETE FROM approval_events; DELETE FROM opportunities; DELETE FROM proposals; DELETE FROM research_results; DELETE FROM review_events; DELETE FROM reviews; DELETE FROM prospects;");
  await db.insertImportedProspects([{ lead_number: LEAD, company: "Beispiel Karosserie GmbH", website: "https://karosserie-beispiel.de/" }]);
  conn.prepare("INSERT INTO research_results (lead_number, data, ai_status, updated_at) VALUES (?, ?, 'evidence_only', ?)")
    .run(LEAD, JSON.stringify({ evidence_status: "read", pages: [{ url: "https://karosserie-beispiel.de/s", excerpt: QUOTE }] }), db.now());
  conn.prepare(`INSERT INTO opportunities (lead_number, service, fit, confidence, title, hypothesis, insight_question, reasons, evidence, source, created_at)
    VALUES (?, 'ai_automation', 60, 'medium', 't', 'h', 'q', '[]', ?, 'rules', ?)`)
    .run(LEAD, JSON.stringify([{ signal: "quote_request", label: "Quotes", url: "https://karosserie-beispiel.de/s", quote: QUOTE }]), db.now());
  await db.saveReview(LEAD, "SHORTLIST", "", "tester");
  await store.createDraft(LEAD);
  const hash = store.contentHash((await store.readDraft(LEAD))!);
  await store.approveDraft(LEAD, hash, "tester", "");
  process.env.OUTREACH_SEND_MODE = "live";
  writeToken();
  assert.equal((await send.sendApproved(LEAD, TO, hash, ok202)).code, 200);
  conn.prepare("UPDATE send_log SET created_at = ?").run(new Date(Date.now() - daysAgo * DAY).toISOString());
}

beforeEach(async () => { delete process.env.FOLLOW_UP_DAYS; delete process.env.OUTREACH_DAILY_LIMIT; });
after(async () => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

describe("follow-ups", () => {
  test("wait, then come due, then go out once each, at most two", async () => {
    await emailed(2);
    assert.equal((await follow.pipeline(LEAD)).stage, "waiting");
    assert.equal((await follow.pipeline(LEAD)).next_step, 1);
    assert.equal((await follow.createFollowUp(LEAD, 2)).code, 409);
    const created = await follow.createFollowUp(LEAD, 1);
    assert.equal(created.code, 200);
    const draft = (await follow.readFollowUp(LEAD, 1))!;
    assert.match(draft.title, /^AW: /);
    assert.match(draft.body, /Meine Frage war: .+\?/);
    assert.match(draft.body, /Abmelden/);
    assert.equal((await follow.approveFollowUp(LEAD, 1, follow.followUpHash(draft))).code, 200);
    assert.match(String((await follow.followUpSendBlocker(LEAD, 1))), /due on/);

    db.openSqlite().prepare("UPDATE send_log SET created_at = ?").run(new Date(Date.now() - 5 * DAY).toISOString());
    assert.equal((await follow.pipeline(LEAD)).stage, "due");
    assert.equal((await follow.followUpSendBlocker(LEAD, 1)), null);
    const calls: string[] = [];
    // No first email in Sent Items here, so the follow-up goes as a new email with the same subject.
    const recorder = (async (_url: string, init: RequestInit) => {
      if (!init.method || init.method === "GET") return new Response(JSON.stringify({ value: [] }));
      calls.push(String(init.body)); return new Response(null, { status: 202 });
    }) as unknown as typeof fetch;
    assert.equal((await follow.sendFollowUp(LEAD, 1, "0".repeat(64), recorder)).code, 409);
    assert.equal((await follow.sendFollowUp(LEAD, 1, follow.followUpHash(draft), recorder)).code, 200);
    const message = JSON.parse(calls[0]).message;
    assert.equal(message.toRecipients[0].emailAddress.address, TO);
    assert.equal(message.subject, draft.title);
    assert.equal((await follow.sendFollowUp(LEAD, 1, follow.followUpHash(draft), recorder)).code, 409);
    assert.equal(calls.length, 1);
    assert.equal((await follow.pipeline(LEAD)).stage, "waiting");
    assert.equal((await follow.pipeline(LEAD)).next_step, 2);
    // The first-email check still sees only the first email.
    assert.match(String((await send.sendBlocker(LEAD, TO))), /already emailed/);
  });

  test("editing an approved follow-up withdraws the approval", async () => {
    await emailed(5);
    await follow.createFollowUp(LEAD, 1);
    const draft = (await follow.readFollowUp(LEAD, 1))!;
    await follow.approveFollowUp(LEAD, 1, follow.followUpHash(draft));
    await follow.saveFollowUp(LEAD, 1, draft.title, draft.body + "\nNoch etwas.");
    assert.equal((await follow.readFollowUp(LEAD, 1))!.status, "DRAFT");
    assert.match(String((await follow.followUpSendBlocker(LEAD, 1))), /Approve/);
    const noOptOut = (await follow.readFollowUp(LEAD, 1))!;
    await follow.saveFollowUp(LEAD, 1, noOptOut.title, noOptOut.body.replace(/PS:.*$/s, ""));
    assert.equal((await follow.approveFollowUp(LEAD, 1, follow.followUpHash((await follow.readFollowUp(LEAD, 1))!))).code, 409);
  });

  test("a reply, an opt-out or the do-not-contact list stops follow-ups", async () => {
    await emailed(5);
    await reply.logReply(LEAD, "auto_reply", "", "Out of office", "");
    assert.equal((await follow.pipeline(LEAD)).stage, "due");
    await reply.logReply(LEAD, "reply", "interested", "Called back", "");
    assert.equal((await follow.pipeline(LEAD)).stage, "replied");
    assert.equal((await follow.pipeline(LEAD)).interested, true);
    assert.equal((await follow.createFollowUp(LEAD, 1)).code, 409);

    await emailed(5);
    await dnc.addDoNotContact("karosserie-beispiel.de", "", "", "tester");
    assert.equal((await follow.pipeline(LEAD)).stage, "opted_out");
  });
});

describe("reply tracking", () => {
  test("classifies replies, opt-outs, auto-replies and bounces", async () => {
    const own = "Danke, klingt interessant. Rufen Sie mich an. Von: Badmuon Gesendet: Montag PS: Wenn Sie keine weiteren E-Mails von uns möchten, antworten Sie einfach mit „Abmelden“.";
    assert.equal(reply.classify({ from: TO, subject: "AW: Kurze Frage", preview: own }), "reply");
    assert.equal(reply.classify({ from: TO, subject: "AW: Kurze Frage", preview: "Bitte abmelden." }), "opt_out");
    assert.equal(reply.classify({ from: TO, subject: "Re: hi", preview: "Please remove me from your list" }), "opt_out");
    assert.equal(reply.classify({ from: TO, subject: "Automatische Antwort: Kurze Frage", preview: "Ich bin bis Montag nicht im Büro" }), "auto_reply");
    assert.equal(reply.classify({ from: "postmaster@outlook.com", subject: "Unzustellbar: Kurze Frage", preview: `Fehler bei ${TO}` }), "bounce");
  });

  test("check replies reads the inbox, matches prospects and blocks opt-outs and bounces", async () => {
    await emailed(3);
    const other = "imp-" + "e".repeat(24);
    await db.insertImportedProspects([{ lead_number: other, company: "Zweite Firma", website: "https://zweite.de/" }]);
    db.openSqlite().prepare(`INSERT INTO send_log (lead_number, to_email, subject, content_hash, mode, status, detail, actor, created_at, step)
      VALUES (?, 'kontakt@zweite.de', 's', 'h', 'live', 'sent', '', 't', ?, 0)`).run(other, new Date(Date.now() - DAY).toISOString());
    const messages = [
      { id: "m1", subject: "AW: Frage", bodyPreview: "Klingt gut, melden Sie sich.", receivedDateTime: new Date().toISOString(), from: { emailAddress: { address: "Chef@Karosserie-Beispiel.de" } } },
      { id: "m2", subject: "Unzustellbar", bodyPreview: "Die Nachricht an kontakt@zweite.de konnte nicht zugestellt werden", receivedDateTime: new Date().toISOString(), from: { emailAddress: { address: "postmaster@outlook.com" } } },
      { id: "m3", subject: "Newsletter", bodyPreview: "Angebote", receivedDateTime: new Date().toISOString(), from: { emailAddress: { address: "news@shop.example" } } },
      { id: "m4", subject: "Hi", bodyPreview: "unrelated", receivedDateTime: new Date().toISOString(), from: { emailAddress: { address: "someone@gmail.com" } } },
    ];
    const urls: string[] = [];
    const inbox = (async (url: string) => { urls.push(String(url)); return new Response(JSON.stringify({ value: messages })); }) as unknown as typeof fetch;
    const result = await reply.checkReplies(inbox);
    assert.equal(result.checked, 4);
    assert.deepEqual(result.found.map(r => [r.lead_number, r.kind]), [[LEAD, "reply"], [other, "bounce"]]);
    assert.match(decodeURIComponent(urls[0]), /receivedDateTime ge /);
    assert.equal((await follow.pipeline(LEAD)).stage, "replied");
    assert.equal((await dnc.blockedBy("kontakt@zweite.de"))?.reason, "Email bounced");
    // Running it again records nothing twice.
    assert.equal((await reply.checkReplies(inbox)).found.length, 0);
  });

  test("an opt-out reply puts the sender on the do-not-contact list", async () => {
    await emailed(3);
    const inbox = (async () => new Response(JSON.stringify({ value: [
      { id: "x1", subject: "AW: Frage", bodyPreview: "Abmelden", receivedDateTime: new Date().toISOString(), from: { emailAddress: { address: TO } } },
    ] }))) as unknown as typeof fetch;
    await reply.checkReplies(inbox);
    assert.equal((await dnc.blockedBy(TO))?.reason, "Replied to opt out");
    assert.equal((await follow.pipeline(LEAD)).stage, "opted_out");
    // Deleting it removes it from the list for good, but the address stays blocked.
    const [row] = await reply.replies(LEAD);
    assert.equal(await reply.deleteReplies([row.id], "tester"), 1);
    assert.equal((await reply.replies(LEAD)).length, 0);
    assert.equal((await reply.checkReplies(inbox)).found.length, 0, "the next inbox check does not add it back");
    assert.equal((await reply.replies(LEAD)).length, 0);
    assert.equal((await dnc.blockedBy(TO))?.reason, "Replied to opt out");
  });
});

describe("automatic drafts, threading and the pipeline", () => {
  test("due follow-ups get a draft on their own, once, and nothing is approved or sent", async () => {
    await emailed(2);
    assert.equal(await follow.draftDueFollowUps(), 0);
    db.openSqlite().prepare("UPDATE send_log SET created_at = ?").run(new Date(Date.now() - 4 * DAY).toISOString());
    assert.equal(await follow.draftDueFollowUps(), 1);
    assert.equal((await follow.readFollowUp(LEAD, 1))!.status, "DRAFT");
    assert.equal(await follow.draftDueFollowUps(), 0);
    assert.equal((await send.sendLog(LEAD)).length, 1);
  });

  test("the default is 3 and 7 days", () => {
    assert.deepEqual(follow.followUpDays(), [3, 7]);
  });

  test("a follow-up is sent as a reply in the first email's conversation, with the first email quoted", async () => {
    await emailed(4);
    await follow.createFollowUp(LEAD, 1);
    const draft = (await follow.readFollowUp(LEAD, 1))!;
    await follow.approveFollowUp(LEAD, 1, follow.followUpHash(draft));
    const first = (await store.readDraft(LEAD))!;
    const calls: { url: string; method: string; body: string }[] = [];
    const graph = (async (url: string, init: RequestInit = {}) => {
      const method = init.method || "GET";
      calls.push({ url: String(url), method, body: String(init.body || "") });
      if (method === "GET") return new Response(JSON.stringify({ value: [{ id: "SENT1", subject: first.title, sentDateTime: "2026-12-01T10:00:00Z", conversationId: "C1" }] }));
      if (String(url).endsWith("/createReply")) return new Response(JSON.stringify({ id: "DRAFT1" }), { status: 201 });
      if (method === "PATCH") return new Response("{}", { status: 200 });
      return new Response(null, { status: 202 });
    }) as unknown as typeof fetch;
    const sent = await follow.sendFollowUp(LEAD, 1, follow.followUpHash(draft), graph);
    assert.equal(sent.code, 200);
    assert.match(decodeURIComponent(calls[0].url), /sentitems\/messages\?\$search="to:info@karosserie-beispiel.de"/);
    assert.match(calls[1].url, /\/me\/messages\/SENT1\/createReply$/);
    const patch = JSON.parse(calls[2].body);
    assert.equal(patch.subject, draft.title);
    assert.ok(patch.body.content.startsWith(draft.body));
    assert.match(patch.body.content, /schrieb ich:\n> Hallo /);
    assert.match(calls[3].url, /\/me\/messages\/DRAFT1\/send$/);
    assert.equal(calls.length, 4);
    assert.match((sent as { entry: { detail: string } }).entry.detail, /same conversation/);
  });

  test("setting a pipeline stage from Interested on stops follow-ups; Automatic brings them back", async () => {
    await emailed(4);
    assert.equal(deals.effectiveStage(await deals.readDeal(LEAD), [], false), "contacted");
    await deals.setDeal(LEAD, "call_booked", "Thursday 10:00");
    assert.equal((await follow.pipeline(LEAD)).stage, "stopped");
    assert.match(String((await follow.createFollowUp(LEAD, 1) as { error: string }).error), /Call booked/);
    assert.equal(await follow.draftDueFollowUps(), 0);
    await deals.setDeal(LEAD, "");
    assert.equal((await follow.pipeline(LEAD)).stage, "due");
    assert.equal(deals.derivedStage([{ kind: "reply", outcome: "" }], false), "replied");
    assert.equal(deals.derivedStage([{ kind: "reply", outcome: "interested" }], false), "interested");
    assert.equal(deals.derivedStage([], true), "lost");
  });

  test("every email links only the lead service's page, and the homepage closes the signature", async () => {
    await profile.saveProfile({ website: "intriguestudios.de", focus_service: "ai_video_marketing", services: [
      { id: "ai_video_marketing", offered: true, pitch_de: "", pitch_en: "", page_url: "intriguestudios.de/ai" },
      { id: "ai_automation", offered: true, pitch_de: "", pitch_en: "", page_url: "https://intriguestudios.de/Bahari-OS.html" }] });
    assert.equal(profile.pageUrl("javascript:alert(1)"), "");
    await emailed(4);
    const first = (await store.readDraft(LEAD))!.body;
    // The draft pitches automation, but links the AI films page only.
    assert.match(first, /Beispiele unserer Arbeit sehen Sie hier: https:\/\/intriguestudios.de\/ai\n/);
    assert.doesNotMatch(first, /Bahari/);
    assert.match(first, /INTRIGUE Studios\nhttps:\/\/intriguestudios.de\/\n/);
    await follow.createFollowUp(LEAD, 1);
    const next = (await follow.readFollowUp(LEAD, 1))!.body;
    assert.match(next, /https:\/\/intriguestudios.de\/ai\n/);
    assert.match(next, /INTRIGUE Studios\nhttps:\/\/intriguestudios.de\/\n/);
    assert.doesNotMatch(next, /Bahari/);
    await profile.saveProfile({ website: "", focus_service: "", services: [
      { id: "ai_video_marketing", offered: true, pitch_de: "", pitch_en: "", page_url: "" },
      { id: "ai_automation", offered: true, pitch_de: "", pitch_en: "", page_url: "" }] });
  });
});

test("Only pitch: a follow-up to an email that pitched another service offers AI films instead", async () => {
  const first = "Hi Mediastorm team,\n\nI came across Mediastorm.\n\nWhen the phone rings while your team is busy with a customer, what happens to that call today?\n\nWe set up AI phone assistants.";
  const { VIDEO_COPY } = await import("../app/lib/greeting.ts");
  const text = follow.composeFollowUp("Mediastorm GmbH", 1, "en", "Quick question about calls at Mediastorm", first, "Mara",
    "https://intriguestudios.de/ai", "https://intriguestudios.de/", VIDEO_COPY.agency.en);
  assert.ok(text.body.startsWith("Hi Mediastorm team,"));
  assert.doesNotMatch(text.body, /phone|call/i);
  assert.match(text.body, /A different idea that may fit better: We produce AI-generated ad films/);
  assert.match(text.body, /https:\/\/intriguestudios\.de\/ai/);
});
