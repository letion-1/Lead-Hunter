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
    assert.deepEqual(await demo.demoStatuses(), { [LEAD]: { slug: built.slug, status: "DRAFT" } }, "what Prospects and Outreach show");

    await demo.deleteDemo(LEAD);
    assert.equal(await demo.demoFor(LEAD), null);
  });

  test("a franchise office is on Websites only once you made a demo for it", async () => {
    const office = { ...lead, lead_number: "FRANCHISE-1", company: "Compass", website: "https://www.compass.com/", category: "Real estate agency", phone: "", email: "" };
    await db.insertImportedProspects([office]);
    const find = async () => (await web.websiteLeads()).find(l => l.lead_number === "FRANCHISE-1");
    assert.equal(await find(), undefined);
    await demo.buildDemo("FRANCHISE-1", "", (() => { throw new Error("no network"); }) as unknown as typeof fetch);
    assert.equal((await find())?.franchise, true, "flagged, so the page shows it in a search and not in the lists");
    await demo.deleteDemo("FRANCHISE-1");
  });

  test("Unsplash photos: their image server only, credited, use counted", async () => {
    process.env.UNSPLASH_ACCESS_KEY = "u";
    const calls: string[] = [];
    const fake = (async (url: string, init?: RequestInit) => {
      calls.push(url);
      assert.equal((init?.headers as Record<string, string>).Authorization, "Client-ID u");
      if (url.includes("/download")) return Response.json({ url: "x" });
      return Response.json({ results: [
        { urls: { raw: "https://images.unsplash.com/photo-1?ixid=a" }, alt_description: "salon chair", user: { name: "Mia", links: { html: "https://unsplash.com/@mia" } },
          links: { download_location: "https://api.unsplash.com/photos/1/download?ixid=a" } },
        { urls: { raw: "https://evil.example/x.jpg" }, user: { name: "Bad" } },
      ] });
    }) as unknown as typeof fetch;
    const photos = await demo.stockPhotos("hair salon", fake);
    delete process.env.UNSPLASH_ACCESS_KEY;
    assert.equal(photos.length, 1);
    assert.match(photos[0].url, /^https:\/\/images\.unsplash\.com\/photo-1\?ixid=a&w=1800/);
    assert.equal(photos[0].source, "unsplash");
    assert.match(photos[0].credit_url, /utm_source=lead_hunter&utm_medium=referral/);
    assert.ok(calls.some(url => url.startsWith("https://api.unsplash.com/photos/1/download")), "the use is counted");
    assert.match(calls[0], /^https:\/\/api\.unsplash\.com\/search\/photos\?/);
  });
});

describe("the new look (10k-websites rules)", () => {
  test("templates bring three steps and honest questions; no long dashes survive", () => {
    const content = demo.templateContent(demo.factsFor(lead, null));
    assert.equal(content.steps?.length, 3);
    assert.ok((content.faq?.length || 0) >= 3);
    assert.match(content.faq![1].title, /Salon Anna/);
    const cleaned = demo.cleanAi({ headline: "Schön — und schnell", intro: "A – B" }, content);
    assert.equal(cleaned.headline, "Schön, und schnell");
    assert.equal(cleaned.intro, "A, B");
    const html = renderDemo(content, { language: "de", agency: "INTRIGUE Studios" });
    assert.match(html, /So einfach geht es/);
    assert.match(html, /Häufige Fragen/);
    assert.match(html, /Bewertet auf Google/);
    assert.match(html, /class="sig/);
    assert.match(html, /prefers-reduced-motion/);
    assert.doesNotMatch(html, /—/, "no long dashes on the page");
  });

  test("older demos without steps or questions still render", () => {
    const { steps, faq, ...old } = demo.templateContent(demo.factsFor(lead, null));
    assert.ok(steps && faq);
    const html = renderDemo(old, { language: "en", agency: "X" });
    assert.doesNotMatch(html, /How it works/);
    assert.doesNotMatch(html, /id="fragen"/);
  });

  test("the hero photo prompt asks for the trade's world, its colours, and no text or faces", () => {
    const prompt = demo.heroPrompt({ category: "Friseur", group: "beauty", hero_scene: "a calm salon" }, "Düsseldorf");
    assert.match(prompt, /Friseur in Düsseldorf/);
    assert.match(prompt, /a calm salon/);
    assert.match(prompt, /blush/);
    assert.match(prompt, /No text/);
    assert.match(prompt, /no recognisable people/);
  });

  test("the hero photo follows the 10k-websites still-frame rules for every trade and layout", () => {
    const trades = ["Dachdecker", "Plumber", "Friseur", "Restaurant", "Zahnarzt", "Immobilienmakler", "Rechtsanwalt", "Autowerkstatt", "Florist", "Hotel", "Steuerberater", "Gym"];
    const scenes = new Set<string>();
    for (const category of trades) {
      const prompt = demo.heroPrompt({ category, group: "general" }, "Köln");
      scenes.add(prompt.match(/Scene: ([^.]+)/)![1]);
      assert.match(prompt, /No text, no logos, no lettering anywhere/);
      assert.match(prompt, /no hands or faces up close/);
      assert.match(prompt, /Light: one clear source/);
      assert.doesNotMatch(prompt, /empty|dark(ness)? (side|panel)/i, "calm space is described as part of the scene");
    }
    assert.equal(scenes.size, trades.length, "every trade gets its own scene");
    // Mentioning a website, header or headline makes image models paint a web page with garbled menus.
    for (const layout of ["full", "split", "framed"] as const) assert.doesNotMatch(demo.heroPrompt({ category: "Real estate agency", group: "general", layout }, "Miami"), /website|web page|headline|header/i);
    assert.match(demo.heroPrompt({ category: "x", group: "general" }, ""), /no borders, frames, bars, screens, interface, menus/);
    assert.doesNotMatch(demo.heroPrompt({ category: "x", group: "general", hero_scene: "a website header with a menu over a villa" }, ""), /website header/, "an AI scene that asks for a web page is not used");
    assert.match(demo.heroPrompt({ category: "Dachdecker", group: "trades" }, ""), /finished pitched roof/);
    assert.match(demo.heroPrompt({ category: "x", group: "trades", layout: "full" }, ""), /left half continues the same scene edge to edge/);
    assert.match(demo.heroPrompt({ category: "x", group: "trades", layout: "split" }, ""), /dead center/);
    assert.match(demo.heroPrompt({ category: "x", group: "trades", layout: "framed" }, ""), /lower third/);
    assert.match(demo.heroPrompt({ category: "x", group: "trades", brand: { color: "#c0392b" } }, ""), /#c0392b/);
    // The AI's own scene for the business wins over the trade default.
    assert.match(demo.heroPrompt({ category: "Dachdecker", group: "trades", hero_scene: "a slate roof on a old villa" }, ""), /slate roof/);
  });

  test("an AI hero photo is made once, served only for its own demo, and kept on rebuilds", async () => {
    process.env.OPENROUTER_API_KEY = "test";
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(64, 7)]);
    let pictures = 0;
    const fake = (async (url: string) => {
      if (url.endsWith("/images")) { pictures++; return Response.json({ data: [{ b64_json: png.toString("base64") }] }); }
      return new Response("nope", { status: 500 }); // the words fall back to the template
    }) as unknown as typeof fetch;
    const built = await demo.buildDemo(LEAD, "", fake);
    assert.equal(pictures, 1);
    const hero = built.content.photos[0];
    assert.equal(hero.ai, true);
    assert.match(hero.url, new RegExp(`^/s/default/${built.slug}/photo/hero-[a-f0-9]{10}\\.png$`));
    const file = hero.url.split("/").pop()!;
    assert.deepEqual(await demo.demoPhoto(built.slug, file), png);
    assert.equal(await demo.demoPhoto(built.slug, "hero-0000000000.png"), null, "a file the demo does not use");
    assert.equal(await demo.demoPhoto(built.slug, "../../secret.png"), null);

    const rebuilt = await demo.buildDemo(LEAD, "", fake);
    assert.equal(pictures, 1, "a rebuild keeps the photo, no new cost");
    assert.equal(rebuilt.content.photos[0].url, hero.url);
    await demo.buildDemo(LEAD, "", fake, { newPhoto: true });
    assert.equal(pictures, 2, "a new photo only when asked");

    process.env.DEMO_AI_PHOTO = "0";
    await demo.deleteDemo(LEAD);
    const off = await demo.buildDemo(LEAD, "", fake);
    assert.equal(pictures, 2, "switched off: no picture is made");
    assert.equal(off.content.photos.length, 0);
    assert.match(off.content.hero_issue || "", /switched off/);
    assert.equal((await demo.allDemos())[LEAD].hero, "none", "the Websites card sees there is no picture");
    delete process.env.DEMO_AI_PHOTO;
    await demo.deleteDemo(LEAD);
    const broken = (async (url: string) => url.endsWith("/images") ? new Response("busy", { status: 503 }) : new Response("nope", { status: 500 })) as unknown as typeof fetch;
    const failed = await demo.buildDemo(LEAD, "", broken);
    assert.match(failed.content.hero_issue || "", /could not be made \(The picture service answered 503\.\)/);
    assert.equal((await demo.allDemos())[LEAD].hero_issue, failed.content.hero_issue);
    delete process.env.OPENROUTER_API_KEY;
    await demo.deleteDemo(LEAD);
  });
});

describe("demo words and photos stay honest", () => {
  test("promises the business's own site does not make are taken out", () => {
    const fallback = demo.templateContent(demo.factsFor(lead, null));
    const ai = { ...fallback,
      intro: "We fix leaking roofs across Los Angeles. With years of experience, we use only high-quality materials.",
      about: "We offer emergency roofing services. Every job is cleaned up the same day we finish.",
      services: [{ title: "Roof repair", text: "We find the leak and fix it. We provide warranties on both materials and workmanship." },
        { title: "New roofs", text: "Shingle and tile roofs." }, { title: "Gutters", text: "Cleaned and repaired." }, { title: "Emergency service", text: "Call any time." }],
    };
    const out = demo.checkedClaims(ai, fallback, "");
    assert.equal(out.intro, "We fix leaking roofs across Los Angeles.");
    assert.equal(out.about, fallback.about, "nothing backed up is left, so the template words are used");
    assert.equal(out.services.length, 3, "the emergency card is dropped");
    assert.equal(out.services[0].text, "We find the leak and fix it.");
    const allowed = demo.checkedClaims(ai, fallback, "All work comes with a 10 year warranty.");
    assert.match(allowed.services[0].text, /warranties/, "allowed when their own site says it");
  });

  test("a roofer only gets photos that show roofs", () => {
    const plan = demo.photoPlan("roofing materials construction site tools", "roofers");
    assert.equal(plan.queries[0], "roofer working on roof");
    assert.equal(plan.fits("Red gas cylinders on a rooftop"), false);
    assert.equal(plan.fits("a man working on a roof with shingles"), true);
    const general = demo.photoPlan("florist shop", "Florist");
    assert.equal(general.fits("bouquet in a florist shop"), true);
    assert.equal(general.fits("a city street at night"), false);
  });
});

describe("the premium look", () => {
  test("reads the business's logo and a usable brand colour from its site", async () => {
    const brand = await import("../app/lib/demo-brand.ts");
    const html = `<head><meta name="theme-color" content="#1F6F5C"><link rel="apple-touch-icon" href="/icon-180.png"></head>
      <body><header><img src="/img/hero.jpg" alt="roof"><img class="site-logo" src="/img/summit-logo.svg" alt="Summit"></header><img src="javascript:alert(1)" alt="logo"></body>`;
    const found = brand.brandFromHtml(html, new URL("https://summitroofing.com/"));
    assert.equal(found.logo, "https://summitroofing.com/img/summit-logo.svg");
    assert.equal(found.color, "#1f6f5c");
    assert.deepEqual(brand.brandFromHtml('<meta name="theme-color" content="#ffffff"><img src="data:image/png;base64,xx" alt="logo">', new URL("https://a.com/")), {},
      "white is no button colour, and data: images are never used");
    assert.equal(brand.brandFromHtml('<link rel="apple-touch-icon" href="https://cdn.a.com/apple-touch-icon.png">', new URL("https://a.com/")).logo,
      "https://cdn.a.com/apple-touch-icon.png");
    assert.equal(brand.inkOn("#f5c400"), "#111318");
    assert.equal(brand.inkOn("#1f6f5c"), "#ffffff");
  });

  test("a logo is only shown when it can be seen, on a backing that suits it", async () => {
    const brand = await import("../app/lib/demo-brand.ts");
    const px = (rgba: number[], n = 400) => new Uint8Array(Array.from({ length: n }, () => rgba).flat());
    const mixed = (a: number[], b: number[]) => new Uint8Array([...px(a, 200), ...px(b, 200)]);
    assert.equal(brand.logoTone(mixed([255, 255, 255, 255], [0, 0, 0, 0])), "light", "white logo on see-through");
    assert.equal(brand.logoTone(mixed([20, 30, 60, 255], [0, 0, 0, 0])), "dark");
    assert.equal(brand.logoTone(px([0, 0, 0, 0])), null, "fully see-through");
    assert.equal(brand.logoTone(px([255, 255, 255, 255])), null, "a plain white box");
    const image = (status = 200, type = "image/png") => (async () => new Response(new Uint8Array(200), { status, headers: { "content-type": type } })) as unknown as typeof fetch;
    const url = "https://93.184.216.34/logo.png";
    assert.equal(await brand.checkLogo(url, image(), async () => mixed([255, 255, 255, 255], [0, 0, 0, 0])), "light");
    assert.equal(await brand.checkLogo(url, image(), async () => px([255, 255, 255, 255])), null);
    assert.equal(await brand.checkLogo(url, image(404)), null, "a logo that does not load is dropped");
    assert.equal(await brand.checkLogo(url, image(200, "text/html")), null);
    assert.equal(await brand.checkLogo(url, image(), async () => null), "unknown", "kept when the server can't read pictures");
    assert.equal(await brand.checkLogo("http://127.0.0.1/logo.png", image()), null, "never the local network");
    const render = await import("../app/lib/demo-render.ts");
    const content = demo.templateContent(demo.factsFor(lead, null));
    const html = render.renderDemo({ ...content, brand: { logo: "https://salon-anna.de/logo.png", logo_tone: "light" } }, { language: "en", agency: "X" });
    assert.match(html, /class="mark on-dark"/, "a white logo sits on a dark backing");
    assert.match(html, /naturalWidth<12/, "a logo too small to see falls back to the letter");
    const own = render.renderDemo({ ...content, brand: { logo: "https://bre.com/logo.jpg", logo_tone: "light", logo_opaque: true } }, { language: "en", agency: "X" });
    assert.match(own, /class="mark plain"/, "a logo with its own background is shown as it is, no box");
    assert.equal(brand.logoOpaque(px([255, 255, 255, 255])), true);
    assert.equal(brand.logoOpaque(mixed([20, 30, 60, 255], [0, 0, 0, 0])), false);
    const look = await brand.logoLook(url, image(), async () => new Uint8Array([...px([255, 255, 255, 255], 300), ...px([20, 90, 200, 255], 100)]));
    assert.deepEqual(look, { tone: "light", opaque: true });
  });

  test("never the website builder's icon or a badge as the business's logo", async () => {
    const brand = await import("../app/lib/demo-brand.ts");
    for (const u of ["https://www.wix.com/favicon.ico", "https://static.parastorage.com/client/pfavico.ico", "https://a.com/favicon.png", "https://static1.squarespace.com/static/ta/5134/default-favicon.png",
      "https://img1.wsimg.com/isteam/getty/123", "https://s.w.org/images/core/emoji/wp-logo.png", "https://a.com/images/wix-logo.png"]) assert.equal(brand.builderIcon(u), true, u);
    for (const u of ["https://static.wixstatic.com/media/abc_logo.png", "https://images.squarespace-cdn.com/content/v1/x/logo.png", "https://img1.wsimg.com/isteam/ip/abc/logo.png", "https://bhayanirealestate.com/images/logo.jpg"])
      assert.equal(brand.builderIcon(u), false, u);
    const base = new URL("https://vondamitchell.com/");
    assert.deepEqual(brand.brandFromHtml('<link rel="apple-touch-icon" href="https://www.wix.com/favicon.ico">', base), {}, "Wix's own icon: the letter badge instead");
    assert.equal(brand.brandFromHtml('<img src="/realtor-logo.png" alt="REALTOR logo"><img src="/eho-logo.png" alt="Equal Housing logo"><img src="/vm-logo.png" alt="Vonda Mitchell logo">', base).logo,
      "https://vondamitchell.com/vm-logo.png", "the REALTOR and Equal Housing badges are skipped");
  });

  test("an http-only site's logo is found and kept as a copy the demo serves itself", async () => {
    const brand = await import("../app/lib/demo-brand.ts");
    const html = `<header><a href="/"><img src="/wp-content/uploads/hk-white.png" alt=""></a></header>`;
    assert.equal(brand.brandFromHtml(html, new URL("http://homekeyrealtysa.com/")).logo, "http://homekeyrealtysa.com/wp-content/uploads/hk-white.png",
      "the image in the link to the home page is the logo, also over http");
    const pixels = new Uint8Array([...Array(200)].flatMap(() => [255, 255, 255, 255]).concat([...Array(200)].flatMap(() => [0, 0, 0, 0])));
    const seen: string[] = [];
    const site = (async (url: URL | string) => {
      const u = String(url); seen.push(u);
      if (u.startsWith("https://93.184.216.34")) throw new Error("no https");
      if (u === "http://93.184.216.34/") return new Response(html, { headers: { "content-type": "text/html" } });
      if (u.endsWith("hk-white.png")) return new Response(new Uint8Array(500), { headers: { "content-type": "image/png" } });
      return new Response("", { status: 404 });
    }) as unknown as typeof fetch;
    const stored: string[] = [];
    const found = await brand.siteBrand("93.184.216.34", site, async () => pixels, async (data, type) => { stored.push(type); return "/s/default/home-key-realty-ab12c/logo/logo-0123456789.png"; });
    assert.equal(found.logo, "/s/default/home-key-realty-ab12c/logo/logo-0123456789.png");
    assert.equal(found.logo_source, "http://93.184.216.34/wp-content/uploads/hk-white.png");
    assert.equal(found.logo_tone, "light", "a white logo: shown on a dark backing");
    assert.deepEqual(stored, ["image/png"]);
    const render = await import("../app/lib/demo-render.ts");
    const content = demo.templateContent(demo.factsFor(lead, null));
    assert.match(render.renderDemo({ ...content, brand: found }, { language: "en", agency: "X" }), /<img src="\/s\/default\/home-key-realty-ab12c\/logo\/logo-0123456789\.png"/);
    assert.doesNotMatch(render.renderDemo({ ...content, brand: { logo: "http://a.com/logo.png" } }, { language: "en", agency: "X" }), /http:\/\/a\.com/, "never an http image on the page");
  });

  test("the demo's words come from the business's own site: slogan, about and services", async () => {
    const { siteWords, pageWords } = await import("../app/lib/demo-words.ts");
    const home = `<html><head><title>Home Key Realty</title><meta name="description" content="San Antonio homes for sale."></head><body>
      <nav><a href="/">Home</a><a href="/about-us/">About</a><a href="/sellers/">Selling</a><a href="/privacy">Privacy</a></nav>
      <h1>The Key To Your Dream Home</h1><p>We help families in Stone Oak and Alamo Heights find the right home.</p>
      <div class="cookie-banner"><p>We use cookies to improve your experience here.</p></div><script>var x = "no";</script>
      <footer><p>Copyright 2026 all rights reserved by us</p></footer></body></html>`;
    assert.match(pageWords(home), /Main heading: The Key To Your Dream Home/);
    assert.doesNotMatch(pageWords(home), /cookies|Copyright|var x/);
    const site = (async (url: URL | string) => {
      const u = String(url);
      if (u.startsWith("https://")) throw new Error("no https");
      const page = u.endsWith("/about-us/") ? "<h2>Our mission</h2><p>Honest advice for first-time buyers and sellers across Bexar County.</p>"
        : u.endsWith("/sellers/") ? "<h2>Selling your home</h2><p>We price, stage and market your home on every major site.</p>" : home;
      return new Response(page, { headers: { "content-type": "text/html" } });
    }) as unknown as typeof fetch;
    const words = await siteWords("93.184.216.34", site);
    assert.match(words, /HOME PAGE[\s\S]*The Key To Your Dream Home/);
    assert.match(words, /ABOUT PAGE[\s\S]*first-time buyers and sellers across Bexar County/);
    assert.match(words, /SERVICES PAGE[\s\S]*stage and market your home/);
  });

  test("logos on lazy-loading, page-builder and inline-SVG sites are found", async () => {
    const brand = await import("../app/lib/demo-brand.ts");
    const base = new URL("https://doumithomes.com.au/");
    const css = `<style>${"x{color:red}".repeat(30000)}</style>`;
    const lazy = `<head>${css}</head><header><a href="https://doumithomes.com.au/"><img src="data:image/svg+xml,%3Csvg%3E" data-lazy-src="/wp-content/uploads/2020/05/dh-white.png" alt=""></a></header>`;
    assert.deepEqual(brand.logoCandidates(lazy, base), ["https://doumithomes.com.au/wp-content/uploads/2020/05/dh-white.png"], "the real image behind the placeholder, after 360 KB of CSS");
    // Doumit Homes: the theme writes its header into a script first (escaped quotes), then the real <img>.
    const escaped = `<script>var h = "<img class=\\"my_svg_logo preload-me\\"src=\\"https:\\/\\/doumithomes.com.au\\/wp-content\\/uploads\\/2020\\/02\\/logo.png\\" alt=\\"Doumit Homes\\">";</script>
      <a href="https://doumithomes.com.au/"><img class="my_svg_logo  preload-me"src="https://doumithomes.com.au/wp-content/uploads/2020/02/logo.png" alt="Doumit Homes"></a>`;
    assert.deepEqual(brand.logoCandidates(escaped, base), ["https://doumithomes.com.au/wp-content/uploads/2020/02/logo.png"]);
    const srcset = `<a href="/"><img srcset="/img/a-300.png 300w, /img/a-600.png 600w" alt="Doumit Homes"></a>`;
    assert.deepEqual(brand.logoCandidates(srcset, base), ["https://doumithomes.com.au/img/a-600.png"]);
    const svg = `<a class="brand" href="/"><svg viewBox="0 0 200 50"><path d="M0 0h100v50H0z" fill="#fff"/><path d="M120 10h60v30h-60z" fill="#f7941d"/>${"<path d='M1 1h1v1z'/>".repeat(10)}</svg></a>`;
    assert.match(brand.logoCandidates(svg, base)[0], /^<svg/);
    // The first logo is broken: the next one is used. An SVG sent as text/xml still counts.
    const two = `<header><a href="/"><img src="/broken-logo.png"></a><img class="logo" src="/logo.svg"></header>`;
    const site = (async (url: URL | string) => {
      const u = String(url);
      if (u.endsWith("/")) return new Response(two, { headers: { "content-type": "text/html" } });
      if (u.endsWith("broken-logo.png")) return new Response("", { status: 404 });
      return new Response(`<svg xmlns="http://www.w3.org/2000/svg" width="300" height="80"><rect width="300" height="40" fill="#fff"/><rect y="40" width="300" height="40" fill="#f7941d"/></svg>`, { headers: { "content-type": "text/xml" } });
    }) as unknown as typeof fetch;
    const types: string[] = [];
    const found = await brand.siteBrand("93.184.216.34", site, undefined, async (_d, type) => { types.push(type); return "/s/default/doumit-homes-ab12c/logo/logo-0123456789.svg"; });
    assert.equal(found.logo, "/s/default/doumit-homes-ab12c/logo/logo-0123456789.svg");
    assert.deepEqual(types, ["image/svg+xml"]);
    const inline = (async () => new Response(`<header>${svg}</header>`, { headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
    const fromSvg = await brand.siteBrand("93.184.216.34", inline, undefined, async () => "/s/default/d-ab12c/logo/logo-0123456789.svg");
    assert.equal(fromSvg.logo, "/s/default/d-ab12c/logo/logo-0123456789.svg", "an inline SVG logo is kept as a file");
  });

  test("demos already made get the fixes without a Rebuild", async () => {
    const content = demo.templateContent(demo.factsFor(lead, null));
    const wix = await demo.liveLook({ ...content, name: "Vonda Mitchell-", brand: { logo: "https://www.wix.com/favicon.ico", logo_tone: "dark", color: "#1f6f5c" } });
    assert.equal(wix.name, "Vonda Mitchell");
    assert.equal(wix.brand?.logo, undefined, "the Wix icon goes, the letter badge shows");
    assert.equal(wix.brand?.color, "#1f6f5c");
    const { shortName } = await import("../app/lib/greeting.ts");
    assert.equal(shortName("Vonda Mitchell- Realtor"), "Vonda Mitchell");
    assert.equal(shortName("Mary Smith-Jones"), "Mary Smith-Jones", "hyphenated names stay");
  });

  test("a logo you upload shows on the demo at once, and the card says when none was found", async () => {
    const sharp = (await import("sharp")).default;
    const built = await demo.buildDemo(LEAD, "", (() => { throw new Error("no network"); }) as unknown as typeof fetch);
    const png = await sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="200" height="60"><rect width="100" height="60" fill="#fff"/><rect x="100" width="60" height="60" fill="#f7941d"/></svg>`)).png().toBuffer();
    await assert.rejects(demo.setDemoLogo(LEAD, await sharp({ create: { width: 50, height: 50, channels: 4, background: "#ffffff" } }).png().toBuffer(), "image/png"), /plain box/);
    const brand = await demo.setDemoLogo(LEAD, png, "image/png");
    assert.match(brand.logo || "", new RegExp(`^/s/default/${built.slug}/logo/logo-[a-f0-9]{10}\\.png$`));
    const shown = await demo.liveLook({ ...built.content, brand: { color: "#f7941d" } }, built.slug, LEAD);
    assert.equal(shown.brand?.logo, brand.logo);
    assert.equal(await demo.demoHasLogo(built.slug, built.content), true);
    const file = brand.logo!.split("/").pop()!;
    assert.ok((await demo.demoLogo(built.slug, file))?.equals(png), "served from the demo's own address");
    assert.equal(await demo.demoHasLogo("never-seen-1a2b3", {}), null, "not checked yet: nothing said");
    await demo.deleteDemo(LEAD);
  });

  test("each business keeps one layout; old demos keep the look they had", async () => {
    const render = await import("../app/lib/demo-render.ts");
    assert.equal(demo.layoutFor("summit-roofing-1a2b3"), demo.layoutFor("summit-roofing-1a2b3"));
    const seen = new Set(["a-1", "b-2", "c-3", "d-4", "e-5", "f-6", "g-7", "h-8"].map(demo.layoutFor));
    assert.ok(seen.size >= 2, "different businesses get different layouts");
    const content = demo.templateContent(demo.factsFor(lead, null));
    const old = render.renderDemo(content, { language: "de", agency: "Studio" });
    assert.match(old, /class="layout-full"/);
    const branded = render.renderDemo({ ...content, layout: "split", brand: { logo: "https://salon-anna.de/logo.png", color: "#1f6f5c" } }, { language: "de", agency: "Studio" });
    assert.match(branded, /class="layout-split"/);
    assert.match(branded, /--accent:#1f6f5c/);
    assert.match(branded, /<img src="https:\/\/salon-anna\.de\/logo\.png"/);
    const unsafe = render.renderDemo({ ...content, brand: { logo: "javascript:alert(1)", color: "red" } }, { language: "de", agency: "Studio" });
    assert.doesNotMatch(unsafe, /javascript:alert/);
  });

  test("every layout shows the hero picture across the first screen", async () => {
    const render = await import("../app/lib/demo-render.ts");
    const content = { ...demo.templateContent(demo.factsFor(lead, null)), photos: [{ url: "/s/default/x/photo/hero-0123456789.png", alt: "", credit: "", credit_url: "", ai: true }] };
    const framed = render.renderDemo({ ...content, layout: "framed" }, { language: "en", agency: "X" });
    assert.match(framed, /<section class="hero framed">\s*<div class="media" data-par aria-hidden="true"><img src="\/s\/default\/x\/photo\/hero-0123456789\.png"/);
    assert.doesNotMatch(framed, /hero-wide/);
    assert.match(framed, /\.hero\.framed\{[^}]*min-height:min\(100svh/);
    const split = render.renderDemo({ ...content, layout: "split" }, { language: "en", agency: "X" });
    assert.match(split, /\.hero\.split \.hero-side\{order:-1\}/, "on phones the picture comes before the words");
  });

  test("generic headlines are replaced", () => {
    const fallback = demo.templateContent(demo.factsFor(lead, null));
    assert.equal(demo.cleanAi({ headline: "Reliable Roofing Services" }, fallback).headline, fallback.headline);
    assert.equal(demo.cleanAi({ headline: "Roof repairs and new roofs in Austin" }, fallback).headline, "Roof repairs and new roofs in Austin");
  });
});

describe("every kind of business", () => {
  test("each trade button and common typed trades get a photo search that fits", () => {
    const trades = ["Friseur", "Kosmetikstudio", "Nagelstudio", "Barbershop", "Maler", "Elektriker", "Dachdecker", "Klempner", "Fliesenleger", "Autowerkstatt",
      "Restaurant", "Umzugsunternehmen", "Reinigungsfirma", "Gartenbau", "hair salon", "plumber", "landscaper", "dentist", "real estate agent", "lawyer",
      "accountant", "physiotherapist", "veterinarian", "gym", "florist", "photographer", "hotel", "optician"];
    for (const trade of trades) {
      const plan = demo.photoPlan("people working", trade);
      assert.notEqual(plan.queries[0], "people working", `${trade} has its own photo search`);
    }
  });
});
