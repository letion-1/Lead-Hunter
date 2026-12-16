// Phase 5: sending approved drafts, the do-not-contact list, Outlook and Sheets.
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-send-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");
process.env.MS_CLIENT_ID = "test-client";
delete process.env.OUTREACH_SEND_MODE;
delete process.env.OUTREACH_TEST_RECIPIENT;

const db = await import("../app/lib/db.ts");
const store = await import("../app/proposal-store.ts");
const send = await import("../app/send-store.ts");
const dnc = await import("../app/lib/do-not-contact.ts");
const outlook = await import("../app/lib/outlook.ts");
const sheets = await import("../app/lib/sheets.ts");

const LEAD = "imp-" + "c".repeat(24);
const QUOTE = "Senden Sie uns Schadensbilder und wir ermitteln die anfallenden Kosten.";

type Call = { url: string; init: RequestInit };
function fakeFetch(reply: (url: string, init: RequestInit) => Response) {
  const calls: Call[] = [];
  const fn = (async (url: string, init: RequestInit) => { calls.push({ url: String(url), init }); return reply(String(url), init); }) as unknown as typeof fetch;
  return { fn, calls };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** A shortlisted prospect with an approved draft. Returns the approved content hash. */
async function approvedProspect(): Promise<string> {
  const conn = db.openSqlite();
  conn.exec("DELETE FROM send_log; DELETE FROM do_not_contact; DELETE FROM approval_events; DELETE FROM opportunities; DELETE FROM proposals; DELETE FROM research_results; DELETE FROM review_events; DELETE FROM reviews; DELETE FROM prospects;");
  await db.insertImportedProspects([{ lead_number: LEAD, company: "Example Karosserie GmbH", website: "https://www.example.de/" }]);
  conn.prepare("INSERT INTO research_results (lead_number, data, ai_status, updated_at) VALUES (?, ?, 'evidence_only', ?)")
    .run(LEAD, JSON.stringify({ evidence_status: "read", pages: [{ url: "https://example.de/service", excerpt: `Intro. ${QUOTE}` }] }), db.now());
  conn.prepare(`INSERT INTO opportunities (lead_number, service, fit, confidence, title, hypothesis, insight_question, reasons, evidence, source, created_at)
    VALUES (?, 'ai_automation', 60, 'medium', 't', 'h', 'q', '[]', ?, 'rules', ?)`)
    .run(LEAD, JSON.stringify([{ signal: "quote_request", label: "Quotes", url: "https://example.de/service", quote: QUOTE }]), db.now());
  await db.saveReview(LEAD, "SHORTLIST", "", "tester");
  const created = await store.createDraft(LEAD);
  assert.equal(created.code, 200);
  const hash = store.contentHash((await store.readDraft(LEAD))!);
  assert.equal((await store.approveDraft(LEAD, hash, "tester", "")).code, 200);
  return hash;
}

beforeEach(async () => {
  delete process.env.OUTREACH_SEND_MODE;
  delete process.env.OUTREACH_TEST_RECIPIENT;
  await outlook.disconnect();
});
after(async () => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

describe("drafts", () => {
  test("every draft carries the opt-out line, and it cannot be edited out and still sent", async () => {
    const hash = await approvedProspect();
    const draft = (await store.readDraft(LEAD))!;
    assert.match(draft.body, /Abmelden/);
    assert.equal((await send.sendBlocker(LEAD, "info@example.de")), null);
    const saved = await store.saveDraftEdits(LEAD, { ...draft, body: draft.body.replace(/PS:.*$/s, "") }, "tester");
    assert.equal(saved.code, 200);
    const again = store.contentHash((await store.readDraft(LEAD))!);
    assert.notEqual(again, hash);
    assert.match(String((await send.sendBlocker(LEAD, "info@example.de"))), /approve/i);
  });
});

describe("test mode", () => {
  test("sends nothing, logs the attempt and remembers the address", async () => {
    const hash = await approvedProspect();
    const { fn, calls } = fakeFetch(() => json({}, 202));
    const outcome = await send.sendApproved(LEAD, "Info@Example.de", hash, fn);
    assert.equal(outcome.code, 200);
    assert.equal(calls.length, 0);
    const [row] = await send.sendLog(LEAD);
    assert.equal(row.mode, "test");
    assert.equal(row.status, "sent");
    assert.equal(row.to_email, "info@example.de");
    assert.equal((await db.getProspect(LEAD))?.email, "info@example.de");
    assert.equal((await send.sentAt(LEAD)), "");
  });

  test("with a test recipient, only that address receives it", async () => {
    const hash = await approvedProspect();
    process.env.OUTREACH_TEST_RECIPIENT = "me@intrigue.example";
    assert.match(String((await send.sendBlocker(LEAD, "info@example.de"))), /Connect Outlook/);
    writeToken();
    const { fn, calls } = fakeFetch(() => new Response(null, { status: 202 }));
    const outcome = await send.sendApproved(LEAD, "info@example.de", hash, fn);
    assert.equal(outcome.code, 200);
    const message = JSON.parse(String(calls[0].init.body)).message;
    assert.deepEqual(message.toRecipients, [{ emailAddress: { address: "me@intrigue.example" } }]);
    assert.match(message.subject, /^\[TEST for info@example.de\]/);
  });
});

function writeToken(expiresIn = 3600_000) {
  const file = path.join(folder, "connections", "microsoft.json");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify({ access_token: "at", refresh_token: "rt", expires_at: Date.now() + expiresIn, account: "me@intrigue.example" }));
}

describe("live mode", () => {
  test("sends the approved text once, from Outlook, and logs it", async () => {
    const hash = await approvedProspect();
    process.env.OUTREACH_SEND_MODE = "live";
    writeToken();
    const { fn, calls } = fakeFetch(() => new Response(null, { status: 202 }));
    const outcome = await send.sendApproved(LEAD, "info@example.de", hash, fn);
    assert.equal(outcome.code, 200);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://graph.microsoft.com/v1.0/me/sendMail");
    assert.equal((calls[0].init.headers as Record<string, string>).Authorization, "Bearer at");
    const message = JSON.parse(String(calls[0].init.body)).message;
    assert.equal(message.subject, (await store.readDraft(LEAD))!.title);
    assert.equal(message.body.content, (await store.readDraft(LEAD))!.body);
    assert.ok((await send.sentAt(LEAD)));
    // Never a second first email.
    const again = await send.sendApproved(LEAD, "info@example.de", hash, fn);
    assert.equal(again.code, 409);
    assert.equal(calls.length, 1);
    assert.match(String((again as { error: string }).error), /already emailed/);
  });

  test("refuses a changed text, the do-not-contact list, an un-shortlisted prospect and a full day", async () => {
    const hash = await approvedProspect();
    process.env.OUTREACH_SEND_MODE = "live";
    writeToken();
    const { fn, calls } = fakeFetch(() => new Response(null, { status: 202 }));
    assert.equal((await send.sendApproved(LEAD, "info@example.de", "0".repeat(64), fn)).code, 409);
    await dnc.addDoNotContact("example.de", "Asked not to be contacted", LEAD, "tester");
    assert.match(String((await send.sendBlocker(LEAD, "info@example.de"))), /do-not-contact/);
    assert.match(String((await send.sendBlocker(LEAD, "Someone@EXAMPLE.de"))), /do-not-contact/);
    await dnc.removeDoNotContact("example.de");
    assert.equal((await send.sendBlocker(LEAD, "info@example.de")), null);
    assert.match(String((await send.sendBlocker(LEAD, "not an email"))), /valid email/);
    process.env.OUTREACH_DAILY_LIMIT = "1";
    db.openSqlite().prepare(`INSERT INTO send_log (lead_number, to_email, subject, content_hash, mode, status, detail, actor, created_at)
      VALUES ('other', 'a@b.de', 's', 'h', 'live', 'sent', '', 't', ?)`).run(db.now());
    assert.match(String((await send.sendBlocker(LEAD, "info@example.de"))), /daily limit/);
    delete process.env.OUTREACH_DAILY_LIMIT;
    await db.saveReview(LEAD, "NEEDS_RESEARCH", "", "tester");
    assert.ok((await send.sendBlocker(LEAD, "info@example.de")));
    assert.equal(calls.length, 0);
    const statuses = (await send.sendLog(LEAD)).map(row => row.status);
    assert.deepEqual(statuses, ["blocked"]);
  });

  test("a failed send is logged and can be retried", async () => {
    const hash = await approvedProspect();
    process.env.OUTREACH_SEND_MODE = "live";
    writeToken();
    const failing = fakeFetch(() => json({ error: { message: "Mailbox full" } }, 403));
    const outcome = await send.sendApproved(LEAD, "info@example.de", hash, failing.fn);
    assert.equal(outcome.code, 502);
    assert.equal((await send.sendLog(LEAD))[0].status, "failed");
    assert.equal((await send.sentAt(LEAD)), "");
    const ok = fakeFetch(() => new Response(null, { status: 202 }));
    assert.equal((await send.sendApproved(LEAD, "info@example.de", hash, ok.fn)).code, 200);
  });
});

describe("send selected", () => {
  test("queued emails go out one at a time, spaced, within the daily limit; the rest wait for tomorrow", async () => {
    await approvedProspect();
    const queue = await import("../app/send-queue.ts");
    db.openSqlite().exec("DELETE FROM send_queue;");
    // Three approved drafts (general introductions are fine: they still need an approval each).
    const leads = [LEAD, "imp-" + "d".repeat(24), "imp-" + "e".repeat(24)];
    await db.insertImportedProspects(leads.slice(1).map((id, i) => ({ lead_number: id, company: `Agentur ${i} GmbH`, website: `https://agentur${i}.de/` })));
    const items = [];
    for (const [i, id] of leads.entries()) {
      if (i) {
        await db.saveReview(id, "SHORTLIST", "", "tester");
        assert.equal((await store.createDraft(id)).code, 200);
        assert.equal((await store.approveDraft(id, store.contentHash((await store.readDraft(id))!), "tester", "")).code, 200);
      }
      items.push({ lead_number: id, to: i ? `info@agentur${i - 1}.de` : "info@example.de", content_hash: store.contentHash((await store.readDraft(id))!) });
    }
    process.env.OUTREACH_SEND_MODE = "live";
    process.env.OUTREACH_DAILY_LIMIT = "2";
    writeToken();
    const { fn, calls } = fakeFetch(() => new Response(null, { status: 202 }));
    const now = Date.now();
    const result = await queue.queueSends(items, now);
    assert.deepEqual([result.queued, result.today, result.later], [3, 2, 1]);
    assert.equal((await queue.queueSends(items.slice(0, 1), now)).skipped.length, 1, "never queued twice");
    assert.equal((await queue.sendNextQueued(fn, now))?.status, "sent");
    assert.equal(await queue.sendNextQueued(fn, now), null, "the next one waits its turn");
    assert.equal((await queue.sendNextQueued(fn, now + 80_000))?.status, "sent");
    assert.equal(calls.length, 2);
    assert.equal(await queue.sendNextQueued(fn, now + 160_000), null, "the third waits for tomorrow");
    const waiting = (await queue.queueState()).waiting;
    assert.equal(waiting.length, 1);
    assert.ok(Date.parse(waiting[0].not_before) > now + 3600_000);
    // "Emails per day" raised: what waited for tomorrow because of the limit goes out today after all.
    process.env.OUTREACH_DAILY_LIMIT = "5";
    assert.equal((await queue.sendNextQueued(fn, now + 160_000))?.status, "sent");
    assert.equal(calls.length, 3);
    // A new batch then starts today, not behind tomorrow's emails.
    process.env.OUTREACH_DAILY_LIMIT = "2";
    assert.equal(await queue.sendNextQueued(fn, now + 240_000), null, "the limit still holds");
    // Every send is in the send log, and the cancelled one never goes.
    assert.equal((await send.sendLog()).filter(row => row.status === "sent" && row.mode === "live").length, 3);
    delete process.env.OUTREACH_DAILY_LIMIT;
  });
});

describe("do-not-contact entries", () => {
  test("accept addresses and domains, reject anything else", async () => {
    assert.deepEqual(dnc.parseEntry(" Info@Example.DE "), { value: "info@example.de", kind: "email" });
    assert.deepEqual(dnc.parseEntry("https://www.example.de/kontakt"), { value: "example.de", kind: "domain" });
    assert.deepEqual(dnc.parseEntry("@example.de"), { value: "example.de", kind: "domain" });
    assert.equal(dnc.parseEntry("hello"), null);
  });
});

describe("outlook sign-in", () => {
  test("device code, then token saved; an expired token is refreshed", async () => {
    const start = fakeFetch(() => json({ device_code: "dc", user_code: "ABCD", verification_uri: "https://microsoft.com/devicelogin", interval: 5, expires_in: 900, message: "" }));
    const code = await outlook.startSignIn(start.fn);
    assert.equal(code.user_code, "ABCD");
    assert.match(String(start.calls[0].init.body), /scope=offline_access\+User.Read\+Mail.Send/);
    const pending = fakeFetch(() => json({ error: "authorization_pending" }, 400));
    assert.equal(await outlook.pollSignIn("dc", pending.fn), "pending");
    const done = fakeFetch(url => url.includes("/me") ? json({ mail: "me@intrigue.example" }) : json({ access_token: "a1", refresh_token: "r1", expires_in: 3600 }));
    assert.equal(await outlook.pollSignIn("dc", done.fn), "connected");
    assert.equal(outlook.readToken()?.account, "me@intrigue.example");
    writeToken(-1000);
    const refresh = fakeFetch(() => json({ access_token: "a2", expires_in: 3600 }));
    const token = await outlook.accessToken(refresh.fn);
    assert.equal(token?.access_token, "a2");
    assert.equal(token?.refresh_token, "rt");
    assert.match(String(refresh.calls[0].init.body), /grant_type=refresh_token/);
  });

  test("browser sign-in: PKCE redirect, one-time state, secret used for code and refresh", async () => {
    process.env.MS_CLIENT_SECRET = "s3cret";
    try {
      assert.equal(outlook.browserSignIn(), true);
      const url = new URL(await outlook.startBrowserSignIn("https://lh.example"));
      assert.equal(url.origin + url.pathname, "https://login.microsoftonline.com/common/oauth2/v2.0/authorize");
      assert.equal(url.searchParams.get("redirect_uri"), "https://lh.example/api/connections/outlook/callback");
      assert.equal(url.searchParams.get("code_challenge_method"), "S256");
      assert.equal(url.searchParams.get("scope"), "offline_access User.Read Mail.Send Mail.Read");
      const state = url.searchParams.get("state")!;
      await assert.rejects(outlook.finishBrowserSignIn("code", "not-the-state", fakeFetch(() => json({})).fn), /expired or was not started here/);
      const done = fakeFetch(u => u.includes("/me") ? json({ userPrincipalName: "me@outlook.example" }) : json({ access_token: "w1", refresh_token: "wr", expires_in: 3600 }));
      assert.equal(await outlook.finishBrowserSignIn("the-code", state, done.fn), "me@outlook.example");
      const body = new URLSearchParams(String(done.calls[0].init.body));
      assert.equal(body.get("client_secret"), "s3cret");
      assert.equal(body.get("code"), "the-code");
      assert.ok((body.get("code_verifier") || "").length > 40);
      assert.equal(outlook.readToken()?.flow, "web");
      // The state works once only.
      await assert.rejects(outlook.finishBrowserSignIn("the-code", state, done.fn), /expired/);
      // Refreshing a browser sign-in sends the secret.
      const token = outlook.readToken()!;
      writeFileSync(path.join(folder, "connections", "microsoft.json"), JSON.stringify({ ...token, expires_at: Date.now() - 1000 }));
      const refresh = fakeFetch(() => json({ access_token: "w2", expires_in: 3600 }));
      assert.equal((await outlook.accessToken(refresh.fn))?.access_token, "w2");
      assert.equal(new URLSearchParams(String(refresh.calls[0].init.body)).get("client_secret"), "s3cret");
      // A wrong secret gets a plain explanation.
      const url2 = new URL(await outlook.startBrowserSignIn("https://lh.example"));
      const bad = fakeFetch(() => json({ error: "invalid_client", error_description: "AADSTS7000215: Invalid client secret provided." }, 401));
      await assert.rejects(outlook.finishBrowserSignIn("c", url2.searchParams.get("state")!, bad.fn), /client secret is wrong or has expired/);
    } finally {
      delete process.env.MS_CLIENT_SECRET;
    }
  });
});

describe("shared Microsoft app", () => {
  test("workspaces use the server's app; admin approval link and page", async () => {
    assert.equal(outlook.ownApp(), false); // MS_CLIENT_ID comes from the environment here
    const link = new URL(outlook.adminConsentUrl("https://lh.example"));
    assert.equal(link.origin + link.pathname, "https://login.microsoftonline.com/organizations/v2.0/adminconsent");
    assert.equal(link.searchParams.get("client_id"), "test-client");
    assert.equal(link.searchParams.get("scope"), "https://graph.microsoft.com/User.Read https://graph.microsoft.com/Mail.Send https://graph.microsoft.com/Mail.Read");
    assert.equal(link.searchParams.get("redirect_uri"), "https://lh.example/api/connections/outlook/callback");
    const route = await import("../app/api/connections/outlook/callback/route.ts");
    const ok = await route.GET(new Request("https://lh.example/api/connections/outlook/callback?admin_consent=True&tenant=t1&state=admin_consent"));
    assert.equal(ok.status, 200);
    assert.match(await ok.text(), /Your company has approved Lead Hunter/);
    const no = await route.GET(new Request("https://lh.example/api/connections/outlook/callback?error=access_denied&error_description=%3Cb%3Eno%3C%2Fb%3E&state=admin_consent"));
    assert.equal(no.status, 400);
    assert.doesNotMatch(await no.text(), /<b>/);
  });
});

describe("google sheets", () => {
  test("signs a service-account JWT and replaces the three tabs", async () => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const keyFile = path.join(folder, "sa.json");
    writeFileSync(keyFile, JSON.stringify({ client_email: "bot@proj.iam.gserviceaccount.com",
      private_key: privateKey.export({ type: "pkcs8", format: "pem" }) }));
    process.env.GOOGLE_SERVICE_ACCOUNT_FILE = keyFile;
    process.env.GOOGLE_SHEET_ID = "https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit#gid=0";
    assert.equal(sheets.sheetId(), "1AbCdEfGhIjKlMnOpQrStUvWxYz012345");
    const { fn, calls } = fakeFetch((url, init) => {
      if (url.includes("oauth2")) return json({ access_token: "g1" });
      if (init.method === "GET") return json({ sheets: [{ properties: { title: "Prospects" } }] });
      return json({});
    });
    const result = await sheets.syncTables([
      { tab: "Prospects", rows: [["Lead", "Company"], ["1", "=HYPERLINK(\"x\")"]] },
      { tab: "Send log", rows: [["When"]] },
    ], fn);
    assert.deepEqual(result, [{ tab: "Prospects", rows: 1 }, { tab: "Send log", rows: 0 }]);
    const assertion = new URLSearchParams(String(calls[0].init.body)).get("assertion")!;
    const [header, claims, signature] = assertion.split(".");
    assert.ok(createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, Buffer.from(signature, "base64url")));
    assert.equal(JSON.parse(Buffer.from(claims, "base64url").toString()).scope, "https://www.googleapis.com/auth/spreadsheets");
    const add = JSON.parse(String(calls[2].init.body));
    assert.deepEqual(add.requests, [{ addSheet: { properties: { title: "Send log" } } }]);
    const update = JSON.parse(String(calls[4].init.body));
    assert.equal(update.valueInputOption, "RAW");
    assert.equal((calls[4].init.headers as Record<string, string>).Authorization, "Bearer g1");
  });
});
