// Websites service, Phase 3: the website email links the published demo, is approved like any
// other email, stops holding when the demo changes, and the owner's form lands as Interested.
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-webmail-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");
process.env.LEAD_HUNTER_DATA_DIR = folder;
delete process.env.OPENROUTER_API_KEY;
delete process.env.PEXELS_API_KEY;
delete process.env.LEAD_HUNTER_PUBLIC_URL;
process.env.BOOKING_URL = "https://calendly.com/example/intro";

const db = await import("../app/lib/db.ts");
const demo = await import("../app/lib/demo-site.ts");
const mail = await import("../app/lib/website-email.ts");
const store = await import("../app/website-outreach.ts");
const proposals = await import("../app/proposal-store.ts");
const follow = await import("../app/follow-up-store.ts");
const { renderDemo } = await import("../app/lib/demo-render.ts");
const { HYPE } = await import("../app/lib/greeting.ts");
const { hasOptOut } = await import("../app/lib/outreach.ts");

after(async () => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

const LEAD = "imp-" + "e".repeat(24);
const lead = { lead_number: LEAD, company: "Salon Anna GmbH", category: "Friseur", address: "Kölner Str. 12, 40211 Düsseldorf, Deutschland",
  phone: "0211 555 1234", email: "info@salon-anna.de", review_rating: "4.8", review_count: "142", google_maps: "https://maps.google.com/?cid=1", website: "" };

describe("the website email", () => {
  test("no website: says so plainly, links the demo and the booking link, keeps the opt-out", () => {
    const draft = mail.composeWebsiteEmail({ lead, need: { kind: "none", problems: [] }, language: "de",
      demoUrl: "https://lh.example/s/default/salon-anna-abc12", demoSlug: "salon-anna-abc12", demoHash: "a".repeat(32),
      sender: "Badmuon", booking: "https://calendly.com/example/intro", workPage: "https://intriguestudios.de/Bahari-OS.html" });
    assert.equal(draft.title, "Ein Website-Entwurf für Salon Anna");
    assert.match(draft.body, /^Hallo Salon Anna-Team,/);
    assert.match(draft.body, /in Düsseldorf/);
    assert.match(draft.body, /keine Website hinterlegt/);
    assert.match(draft.body, /https:\/\/lh\.example\/s\/default\/salon-anna-abc12/);
    assert.match(draft.body, /calendly\.com\/example\/intro/);
    assert.match(draft.body, /Bahari-OS\.html/);
    assert.ok(hasOptOut(draft.body));
    assert.equal(HYPE.test(draft.body), false, "no hype words or exclamation marks");
    assert.equal(/—/.test(draft.body), false, "no long dashes");
    assert.equal(draft.evidence_hash, `demo:salon-anna-abc12:${"a".repeat(32)}`);
  });

  test("an own website: the top problem, in English", () => {
    const draft = mail.composeWebsiteEmail({ lead: { ...lead, company: "Bright Plumbing", address: "1 Main St, Miami, FL 33139", email: "jenna@brightplumbing.com" },
      need: { kind: "own", problems: [{ id: "outdated", label: "Last updated 2016", points: 25 }] }, language: "en",
      demoUrl: "https://lh.example/s/default/bright-1a2b3", demoSlug: "bright-1a2b3", demoHash: "b".repeat(32), sender: "" });
    assert.match(draft.body, /^Hi Jenna,/);
    assert.match(draft.body, /last updated in 2016/);
    assert.doesNotMatch(draft.body, /pick a time/, "no booking line without a booking link");
  });

  test("Facebook only, and a dead Google site", () => {
    assert.match(mail.websiteFinding({ kind: "social", problems: [] }, "Facebook").en, /links to Facebook, but not to a website of your own/);
    assert.match(mail.websiteFinding({ kind: "google_site", problems: [] }).de, /2024 abgeschaltet/);
  });

  test("only real web addresses count as a booking link", () => {
    assert.equal(mail.bookingLink("https://calendly.com/x/y"), "https://calendly.com/x/y");
    assert.equal(mail.bookingLink("javascript:alert(1)"), "");
    assert.equal(mail.bookingLink("calendly.com/x"), "");
    assert.equal(mail.bookingLink(""), "");
  });

  test("the demo link is found again in the email, for the follow-ups", () => {
    assert.equal(mail.demoLinkIn("Hallo\nhttps://lh.example/s/default/salon-anna-abc12\nGrüße"), "https://lh.example/s/default/salon-anna-abc12");
    assert.equal(mail.demoLinkIn("no link here"), "");
  });

  test("a website follow-up links the demo again and never pivots to AI films", () => {
    const text = follow.composeWebsiteFollowUp("Salon Anna GmbH", 1, "en", "A website draft for Salon Anna", "Hi Salon Anna team,\n\n…",
      "Badmuon", "https://lh.example/s/default/salon-anna-abc12", "https://calendly.com/example/intro");
    assert.equal(text.title, "Re: A website draft for Salon Anna");
    assert.match(text.body, /^Hi Salon Anna team,/);
    assert.match(text.body, /salon-anna-abc12/);
    assert.match(text.body, /calendly/);
    assert.doesNotMatch(text.body, /video|film/i);
    assert.ok(hasOptOut(text.body));
  });
});

describe("drafting, approval and the demo", () => {
  test("needs a published demo; the draft holds only while that exact demo stays published", async () => {
    await db.insertImportedProspects([lead]);
    const none = await store.createWebsiteDraft(LEAD, "https://lh.example", "default");
    assert.ok("error" in none && /Publish the demo/.test(none.error));

    const built = await demo.buildDemo(LEAD);
    await demo.approveDemo(LEAD, demo.contentHash(built.content));
    const made = await store.createWebsiteDraft(LEAD, "https://lh.example/", "default");
    assert.ok(!("error" in made), JSON.stringify(made));
    if ("error" in made) return;
    assert.equal(made.proposal.service_id, "web_development");
    assert.match(made.proposal.body, new RegExp(`https://lh\\.example/s/default/${built.slug}`));
    assert.match(made.proposal.body, /calendly\.com\/example\/intro/);
    assert.equal(await proposals.evidenceCurrent(made.proposal), true);
    assert.equal(await proposals.approvalBlocker(LEAD), null);

    const approved = await proposals.approveDraft(LEAD, proposals.contentHash(made.proposal), "tester", "ok");
    assert.ok(!("error" in approved));
    assert.equal(await proposals.isApprovedForOutreach(await proposals.readDraft(LEAD)), true);

    // Unpublishing the demo voids the approval: a link to a page that is gone is never sent.
    await demo.unpublishDemo(LEAD);
    assert.equal(await proposals.isApprovedForOutreach(await proposals.readDraft(LEAD)), false);
    await demo.approveDemo(LEAD, "");
    assert.equal(await proposals.isApprovedForOutreach(await proposals.readDraft(LEAD)), true, "same content published again: holds again");

    // A rebuilt demo (new content) also voids it.
    await db.database().run("UPDATE demo_sites SET content = ? WHERE lead_number = ?", [JSON.stringify({ ...built.content, headline: "Neu" }), LEAD]);
    await demo.approveDemo(LEAD, "");
    assert.equal(await proposals.isApprovedForOutreach(await proposals.readDraft(LEAD)), false);
    assert.match(String(await proposals.approvalBlocker(LEAD)), /already approved/);
  });

  test("an approved email is not overwritten", async () => {
    const again = await store.createWebsiteDraft(LEAD, "https://lh.example", "default");
    assert.ok("error" in again && /already waiting/.test(again.error));
  });
});

describe("Make this website mine", () => {
  test("the published demo shows the form and the booking link; the preview's form can be tried but sends nothing", () => {
    const content = demo.templateContent(demo.factsFor(lead, null));
    const page = renderDemo(content, { language: "de", agency: "INTRIGUE Studios", owner: { action: "/s/default/x-1", booking: "https://calendly.com/example/intro" } });
    assert.match(page, /id="mine"/);
    assert.match(page, /action="\/s\/default\/x-1#mine"/);
    assert.match(page, /Diese Website übernehmen/);
    assert.match(page, /calendly\.com\/example\/intro/);
    assert.match(page, /name="company_site"/, "the hidden bot trap");
    const off = renderDemo(content, { language: "en", agency: "X", owner: { action: "/s/default/x-1", disabled: true } });
    assert.match(off, /<button class="btn" type="submit">/, "in the preview everything can be clicked");
    assert.doesNotMatch(off, /<input[^>]* disabled/);
    assert.match(off, /<form class="mine-form"[^>]* data-preview="[^"]*Nothing was sent or saved/);
    assert.match(off, /preventDefault/, "the preview's form never posts");
    assert.doesNotMatch(page, /<form[^>]* data-preview/, "the published form really sends");
    const thanks = renderDemo(content, { language: "en", agency: "X", owner: { action: "/s/default/x-1", result: "sent" } });
    assert.match(thanks, /Thank you/);
    assert.doesNotMatch(thanks, /<form/);
    assert.doesNotMatch(renderDemo(content, { language: "en", agency: "X" }), /id="mine"/);
  });

  test("an answer is saved and lands as an Interested reply; bots and floods are refused", async () => {
    const row = (await demo.demoFor(LEAD))!;
    assert.deepEqual(await store.saveDemoRequest(row, { email: "nope" }, "1.2.3.4"), { ok: false, error: "invalid" });
    assert.deepEqual(await store.saveDemoRequest(row, { email: "bot@x.de", company_site: "spam" }, "1.2.3.4"), { ok: true });
    assert.equal((await store.demoRequests()).length, 0, "the bot's answer is not kept");

    const ok = await store.saveDemoRequest(row, { name: "Anna", email: "Anna@Salon-Anna.de", phone: "0211 1", package: "medium", care: "yes",
      changes: "Bitte Preise ergänzen <b>" }, "1.2.3.4");
    assert.deepEqual(ok, { ok: true });
    const [saved] = await store.demoRequests();
    assert.equal(saved.email, "anna@salon-anna.de");
    assert.equal(saved.package, "medium");
    assert.equal(saved.care, "yes");
    assert.equal(saved.status, "new");
    const reply = await db.database().get<{ kind: string; outcome: string; snippet: string; actor: string }>(
      "SELECT kind, outcome, snippet, actor FROM replies WHERE lead_number = ?", [LEAD]);
    assert.equal(reply?.kind, "reply");
    assert.equal(reply?.outcome, "interested");
    assert.equal(reply?.actor, "Demo website form");
    assert.match(String(reply?.snippet), /Care plan: Yes/);

    for (let i = 0; i < 4; i++) await store.saveDemoRequest(row, { email: `a${i}@b.de` }, "5.6.7.8");
    assert.deepEqual(await store.saveDemoRequest(row, { email: "late@b.de" }, "9.9.9.9"), { ok: false, error: "busy" }, "at most 5 a day per demo");

    await store.markRequestsSeen([saved.id]);
    assert.equal((await store.demoRequests()).find(r => r.id === saved.id)?.status, "seen");
  });

  test("an answer emails an alert to your own connected mailbox only, and a failed alert never fails the form", async () => {
    const { writeConnection } = await import("../app/lib/connections.ts");
    const row = (await demo.demoFor(LEAD))!;
    await db.database().run("DELETE FROM demo_requests");
    const sent: { to: string; subject: string; body: string }[] = [];
    const send = async (to: string, subject: string, body: string) => { sent.push({ to, subject, body }); };

    assert.equal(store.alertAddress(), "", "no Outlook connected: no alert");
    await store.saveDemoRequest(row, { email: "x@y.de" }, "7.7.7.1", { origin: "https://lh.example", send });
    assert.equal(sent.length, 0);

    await writeConnection("microsoft.json", JSON.stringify({ access_token: "t", refresh_token: "r", expires_at: Date.now() + 3600_000, account: "Team@Agency.example" }));
    const ok = await store.saveDemoRequest(row, { name: "Ben", email: "ben@owner.example", package: "small", care: "no" }, "7.7.7.2",
      { origin: "https://lh.example/", send });
    assert.deepEqual(ok, { ok: true });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "team@agency.example", "goes to your mailbox, never the owner");
    assert.match(sent[0].subject, /^New website request: /);
    assert.match(sent[0].body, /ben@owner\.example/);
    assert.match(sent[0].body, /https:\/\/lh\.example\/websites/);

    const failing = async () => { throw new Error("Outlook down"); };
    assert.deepEqual(await store.saveDemoRequest(row, { email: "c@d.de" }, "7.7.7.3", { origin: "", send: failing }), { ok: true });
    await writeConnection("microsoft.json", null);
  });
});

describe("businesses with only a phone number", () => {
  test("the call script and message carry the demo link and an opt-out; no hype, no long dashes", () => {
    const kit = mail.contactKit({ company: "Little House LLC", address: "4112 Medical Pkwy, Austin, TX 78756, United States", language: "en",
      need: { kind: "none", problems: [] }, demoUrl: "https://lh.example/s/default/little-house-1a2b3", booking: "https://calendly.com/example/intro",
      sender: "Badmuon", agency: "INTRIGUE Studios" });
    assert.match(kit.script[0], /this is Badmuon from INTRIGUE Studios/);
    assert.match(kit.script.join(" "), /Little House on Google Maps here in Austin\./, "the city, not the street");
    assert.match(kit.script.join(" "), /What's the best email or mobile number/);
    assert.match(kit.message, /https:\/\/lh\.example\/s\/default\/little-house-1a2b3/);
    assert.match(kit.message, /calendly\.com\/example\/intro/);
    assert.match(kit.message, /not interested, just say so/);
    assert.equal(HYPE.test(kit.message), false);
    assert.equal(/—/.test(kit.message + kit.script.join("")), false);
    const unpublished = mail.contactKit({ company: "Salon Anna", language: "de", need: { kind: "social", problems: [] }, siteLabel: "Instagram",
      demoUrl: "", sender: "", agency: "INTRIGUE Studios" });
    assert.match(unpublished.message, /erst die Demo veröffentlichen/);
    assert.match(unpublished.script[0], /\[Ihr Name\]/);
  });

  test("emails are read from a link page: mailto links, plain text and encoded @; junk is dropped", () => {
    const html = `<a href="mailto:hello%40minihub.com?subject=Hi">Email</a> {"url":"mailto:team\\u0040minihub.com"} write to info&#64;minihub.com
      <script src="https://sentry.io/x"></script> bugs@wixpress.com`;
    assert.deepEqual(store.emailsOnPage(html).sort(), ["hello@minihub.com", "info@minihub.com", "team@minihub.com"]);
  });

  test("an email you add is checked and saved; social pages are not read", async () => {
    await assert.rejects(store.setLeadEmail(LEAD, "not an email"), /real email/);
    await assert.rejects(store.setLeadEmail(LEAD, "bugs@wixpress.com"), /real email/);
    await db.database().run("UPDATE prospects SET email = '', emails = '', website = 'https://www.instagram.com/salonanna' WHERE lead_number = ?", [LEAD]);
    const social = await store.findLeadEmail(LEAD, (async () => { throw new Error("must not fetch"); }) as unknown as typeof fetch);
    assert.equal(social.email, "");
    assert.match(social.note, /Instagram and Facebook hide/);
    assert.equal(await store.setLeadEmail(LEAD, " Owner@Salon-Anna.de "), "owner@salon-anna.de");
    assert.equal((await db.getProspect(LEAD))?.email, "owner@salon-anna.de");
  });

  test("the demo button never promises online ordering: it says call", () => {
    const content = { ...demo.templateContent(demo.factsFor({ ...lead, category: "Restaurant" }, null)), cta_label: "Order Now" };
    const page = renderDemo(content, { language: "en", agency: "X" });
    assert.doesNotMatch(page, />Order Now</);
    assert.match(page, />Call now</);
    const keep = renderDemo({ ...content, cta_label: "Call to reserve" }, { language: "en", agency: "X" });
    assert.match(keep, />Call to reserve</);
  });
});

