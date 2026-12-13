// "My business": the profile steers ranking and drafts; the website reader stays on public sites.
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-business-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");

const db = await import("../app/lib/db.ts");
const profile = await import("../app/lib/business-profile.ts");
const store = await import("../app/proposal-store.ts");

const LEAD = "imp-" + "v".repeat(24);
const QUOTE = "Senden Sie uns Schadensbilder und wir ermitteln die anfallenden Kosten.";

after(async () => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

describe("business profile", () => {
  test("only known fields are kept, trimmed", async () => {
    const saved = await profile.saveProfile({ name: "  INTRIGUE  Studios ", focus_service: "hacking", extra: "x",
      services: [{ id: "ai_video_marketing", offered: true, pitch_de: "Wir drehen KI-Videos." }] });
    assert.equal(saved.name, "INTRIGUE Studios");
    assert.equal(saved.focus_service, "");
    assert.equal(saved.services.length, 5);
    assert.equal(saved.services.find(s => s.id === "ai_video_marketing")?.pitch_de, "Wir drehen KI-Videos.");
    assert.equal("extra" in saved, false);
  });

  test("the lead service is pitched first, in the business's own words", async () => {
    await db.insertImportedProspects([{ lead_number: LEAD, company: "Beispiel GmbH", website: "https://beispiel.de/" }]);
    await db.database().run("INSERT INTO research_results (lead_number, data, ai_status, updated_at) VALUES (?, ?, 'evidence_only', ?)",
      [LEAD, JSON.stringify({ evidence_status: "read", pages: [{ url: "https://beispiel.de/s", excerpt: QUOTE }] }), db.now()]);
    for (const [service, fit] of [["ai_automation", 70], ["ai_video_marketing", 40]] as const) {
      await db.database().run(`INSERT INTO opportunities (lead_number, service, fit, confidence, title, hypothesis, insight_question, reasons, evidence, source, created_at)
        VALUES (?, ?, ?, 'medium', 't', 'h', 'q', '[]', ?, 'rules', ?)`,
        [LEAD, service, fit, JSON.stringify([{ signal: "quote_request", label: "Quotes", url: "https://beispiel.de/s", quote: QUOTE }]), db.now()]);
    }
    // Out of the box every email pitches AI films ("Only pitch"), even when automation fits better.
    assert.equal((await profile.readProfile()).only_service, "ai_video_marketing");
    assert.equal((await store.prepareDraft(LEAD) as { service: string }).service, "ai_video_marketing", "locked to AI films by default");
    assert.match((await store.prepareDraft(LEAD, "ai_automation") as { error: string }).error, /Only pitch/);
    await profile.saveProfile({ only_service: "" });
    assert.equal((await store.prepareDraft(LEAD) as { service: string }).service, "ai_automation", "without a lead service, the best fit wins");
    await profile.saveProfile({ focus_service: "ai_video_marketing" });
    const prepared = await store.prepareDraft(LEAD, undefined, "de") as { service: string; draft: { body: string } };
    assert.equal(prepared.service, "ai_video_marketing");
    assert.match(prepared.draft.body, /Wir drehen KI-Videos\./);
  });

  test("the website reader refuses local and private addresses", async () => {
    const never = (async () => { throw new Error("must not fetch"); }) as unknown as typeof fetch;
    for (const address of ["http://localhost:3000", "http://127.0.0.1", "http://169.254.169.254/latest", "http://10.0.0.5", "file:///etc/passwd"]) {
      await assert.rejects(() => profile.readWebsite(address, never), address);
    }
  });

  test("analyzing needs an AI key and returns a draft without saving it", async () => {
    delete process.env.OPENROUTER_API_KEY;
    await assert.rejects(() => profile.analyzeWebsite("https://93.184.215.14"), /OpenRouter/);
    process.env.OPENROUTER_API_KEY = "test";
    const fake = (async (url: string | URL) => String(url).includes("openrouter")
      ? new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ name: "Studio", focus_service: "ai_video_marketing",
          services: [{ id: "ai_video_marketing", offered: true, pitch_en: "We make AI videos." }] }) } }] }))
      : new Response("<html><body><a href=\"/leistungen\">Leistungen</a> KI Videos</body></html>", { headers: { "content-type": "text/html" } })) as unknown as typeof fetch;
    const draft = await profile.analyzeWebsite("https://93.184.215.14", fake);
    assert.equal(draft.name, "Studio");
    assert.equal(draft.services.find(s => s.id === "ai_video_marketing")?.pitch_en, "We make AI videos.");
    assert.notEqual((await profile.readProfile()).name, "Studio", "nothing is saved until the person clicks Save");
    delete process.env.OPENROUTER_API_KEY;
  });
});
