// Websites service, Phase 2: demo websites are written from the listing, escaped, and only
// public once a person approved that exact content.
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-demo-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");
process.env.LEAD_HUNTER_DATA_DIR = folder;
delete process.env.OPENROUTER_API_KEY;
delete process.env.PEXELS_API_KEY;

const db = await import("../app/lib/db.ts");
const demo = await import("../app/lib/demo-site.ts");
const { renderDemo } = await import("../app/lib/demo-render.ts");
const web = await import("../app/lib/website-need.ts");

after(async () => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

const LEAD = "imp-" + "d".repeat(24);
const lead = { lead_number: LEAD, company: "Salon Anna GmbH", category: "Friseur", address: "Kölner Str. 12, 40211 Düsseldorf, Deutschland",
  phone: "0211 555 1234", review_rating: "4.8", review_count: "142", google_maps: "https://maps.google.com/?cid=1", website: "" };

describe("what a demo says", () => {
  test("trade groups and the city from the address", () => {
    assert.equal(demo.groupOf("Friseur"), "beauty");
    assert.equal(demo.groupOf("Elektriker"), "trades");
    assert.equal(demo.groupOf("Zahnarzt"), "health");
    assert.equal(demo.groupOf("Kfz-Werkstatt"), "auto");
    assert.equal(demo.groupOf("Bäckerei"), "food");
    assert.equal(demo.groupOf("Steuerberater"), "general");
    assert.equal(demo.cityOf("Kölner Str. 12, 40211 Düsseldorf"), "Düsseldorf");
    assert.equal(demo.cityOf("12 High St, Manchester M1 1AA, UK"), "Manchester");
  });

  test("without AI the trade template is used, with facts only from the listing", () => {
    const facts = demo.factsFor(lead, null);
    assert.equal(facts.language, "de");
    assert.equal(facts.name, "Salon Anna");
    const content = demo.templateContent(facts);
    assert.equal(content.tagline, "Friseur in Düsseldorf");
    assert.match(content.intro, /Salon Anna/);
    assert.equal(content.phone, "0211 555 1234");
    assert.equal(content.rating, "4.8");
    assert.equal(content.services.length, 4);
  });

  test("the AI's answer is cleaned: no HTML, sensible lengths, gaps filled from the template", () => {
    const fallback = demo.templateContent(demo.factsFor(lead, null));
    const content = demo.cleanAi({ headline: "<script>alert(1)</script>Schöne Haare", services: [{ title: "Schnitt", text: "Ok" }], reasons: "nope",
      photo_query: "hair salon <b>", phone: "0000" }, fallback);
    assert.equal(content.headline, "alert(1)Schöne Haare");
    assert.deepEqual(content.services, fallback.services, "fewer than 3 services: the template's are kept");
    assert.deepEqual(content.reasons, fallback.reasons);
    assert.equal(content.photo_query, "hair salon");
    assert.equal(content.phone, "0211 555 1234", "the AI cannot change the phone number");
  });

  test("the AI is asked with the listing and the site text, and its words are used", async () => {
    let sent = "";
    const fake = (async (_url: string, init: RequestInit) => {
      sent = String(init.body);
      return Response.json({ choices: [{ message: { content: JSON.stringify({ headline: "Haare mit Gefühl", tagline: "Friseur in Düsseldorf", intro: "Willkommen.",
        services: [{ title: "Schnitt", text: "Präzise." }, { title: "Farbe", text: "Natürlich." }, { title: "Styling", text: "Für jeden Anlass." }],
        about: "Über uns.", reasons: [{ title: "A", text: "a" }, { title: "B", text: "b" }, { title: "C", text: "c" }], cta_label: "Termin buchen", photo_query: "hair salon" }) } }] });
    }) as unknown as typeof fetch;
    const content = await demo.aiContent(demo.factsFor(lead, { pages: [{ excerpt: "Balayage und Brautfrisuren" }] }), "lockerer Ton", fake);
    assert.match(sent, /Balayage und Brautfrisuren/);
    assert.match(sent, /lockerer Ton/);
    assert.equal(content.headline, "Haare mit Gefühl");
    assert.equal(content.services.length, 3);
  });
});

describe("the demo page", () => {
  test("everything is escaped and the phone becomes a call button", () => {
    const content = { ...demo.templateContent(demo.factsFor(lead, null)), name: `Anna "<img src=x onerror=alert(1)>"` };
    const html = renderDemo(content, { language: "de", agency: "INTRIGUE Studios" });
    assert.ok(!html.includes("<img src=x"), "no injected tag");
    assert.match(html, /&lt;img src=x/);
    assert.match(html, /href="tel:02115551234"/);
    assert.match(html, /noindex/);
    assert.match(html, /Entwurf: Diese Website hat INTRIGUE Studios als Vorschlag/);
    assert.match(html, /4\.8<\/strong><span>142 Google-Bewertungen/);
  });
});

describe("making, approving and showing a demo", () => {
  test("a draft is private; approving makes it public; a rebuild makes it a draft again", async () => {
    await db.insertImportedProspects([lead]);
    const built = await demo.buildDemo(LEAD, "", (() => { throw new Error("no network"); }) as unknown as typeof fetch);
    assert.equal(built.status, "DRAFT");
    assert.equal(built.source, "template");
    assert.match(built.slug, /^salon-anna-[a-f0-9]{5}$/);
    assert.equal(await demo.publicDemo(built.slug), null, "drafts are not public");

    await assert.rejects(demo.approveDemo(LEAD, "wrong"), /changed since/);
    await demo.approveDemo(LEAD, demo.contentHash(built.content));
    const shown = await demo.publicDemo(built.slug);
    assert.equal(shown?.content.name, "Salon Anna");
    assert.equal((await demo.demoFor(LEAD))?.views, 1, "the visit is counted");

    // Content changed behind the approval: not shown.
    await db.database().run("UPDATE demo_sites SET content = ? WHERE lead_number = ?", [JSON.stringify({ ...built.content, headline: "Changed" }), LEAD]);
    assert.equal(await demo.publicDemo(built.slug), null);

    const rebuilt = await demo.buildDemo(LEAD, "mehr Fokus auf Farbe");
    assert.equal(rebuilt.status, "DRAFT");
    assert.equal(rebuilt.slug, built.slug, "the link stays the same");
    assert.equal(rebuilt.note, "mehr Fokus auf Farbe");

    const listed = (await web.websiteLeads()).find(l => l.lead_number === LEAD)!;
    assert.equal(listed.demo?.status, "DRAFT");

    await demo.deleteDemo(LEAD);
    assert.equal(await demo.demoFor(LEAD), null);
  });

  test("stock photos only from Pexels' own image server", async () => {
    process.env.PEXELS_API_KEY = "k";
    const fake = (async () => Response.json({ photos: [
      { src: { large2x: "https://images.pexels.com/photos/1/a.jpg" }, alt: "Salon", photographer: "Jo", photographer_url: "https://www.pexels.com/@jo" },
      { src: { large2x: "https://evil.example/x.jpg" }, alt: "bad" },
    ] })) as unknown as typeof fetch;
    const photos = await demo.stockPhotos("hair salon", fake);
    delete process.env.PEXELS_API_KEY;
    assert.equal(photos.length, 1);
    assert.equal(photos[0].credit, "Jo");
  });
});
