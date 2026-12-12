// Ads: competitor research, campaign plan, pictures, approval and Meta (all network calls are fakes).
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-ads-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "test.db");

const db = await import("../app/lib/db.ts");
const meta = await import("../app/lib/meta-ads.ts");
const ai = await import("../app/lib/ads-ai.ts");
const store = await import("../app/ads-store.ts");

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from("fake picture data")]);
type Call = { url: string; init: RequestInit };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const chat = (content: unknown) => json({ choices: [{ message: { content: JSON.stringify(content) } }] });

const OFFER = { name: "INTRIGUE Studios", offer: "AI generated marketing videos for businesses", audience: "Real estate agents", usp: "Fast delivery",
  tone: "modern", keywords: ["KI Video Produktion", "Immobilien Video"], competitors: ["Videoagentur Köln"] };
const PLAN = {
  patterns: ["Long-running ads open with a question", "They show the finished video"], name: "AI videos for agents", objective: "OUTCOME_TRAFFIC",
  countries: ["DE"], age_min: 28, age_max: 60, interests: ["Real estate"], daily_budget_eur: 500, days: 7, why: "Agents need listing videos.",
  ads: [
    { angle: "Speed", primary_text: "Neue Objekte brauchen Videos. Wir liefern schnell.", headline: "Videos für Makler", description: "KI-Videos", cta: "LEARN_MORE",
      image_prompts: ["A bright modern living room", "An agent with a tablet", "A house at dusk"] },
    { angle: "Proof", primary_text: "Über 500 zufriedene Kunden!", headline: "Bewährt", description: "", cta: "CONTACT_US", image_prompts: ["Office", "Team", "Camera"] },
  ],
};

function fakeHttp(overrides: (url: string, init: RequestInit) => Response | null = () => null) {
  const calls: Call[] = [];
  let chats = 0;
  let nextId = 100;
  const fn = (async (input: string | URL, init: RequestInit = {}) => {
    const url = String(input);
    calls.push({ url, init });
    const custom = overrides(url, init);
    if (custom) return custom;
    if (url.includes("openrouter.ai/api/v1/chat/completions")) return chat(chats++ === 0 ? OFFER : PLAN);
    if (url.includes("openrouter.ai/api/v1/images")) return json({ data: [{ b64_json: PNG.toString("base64") }] });
    if (url.includes("/ads_archive")) {
      return json({ data: [
        { id: "111", page_id: "1", page_name: "Videoagentur Köln", ad_creative_bodies: ["Ihr Exposé als Video?"], ad_delivery_start_time: "2026-09-01", publisher_platforms: ["facebook"] },
        { id: "112", page_id: "1", page_name: "Videoagentur Köln", ad_creative_bodies: ["Ihr Exposé als Video?"], ad_delivery_start_time: "2026-11-20" },
        { id: "113", page_id: "2", page_name: "Drohnenfilm", ad_creative_bodies: ["Luftaufnahmen"], ad_delivery_start_time: "2026-12-01" },
        { id: "114", page_id: "999", page_name: "INTRIGUE Studios", ad_creative_bodies: ["Our own ad"], ad_delivery_start_time: "2026-01-01" },
      ] });
    }
    if (url.includes("/search?")) return json({ data: [{ id: "6003", name: "Real estate" }] });
    if (url.includes("/adimages")) return json({ images: { bytes: { hash: `hash${nextId++}` } } });
    return json({ id: String(nextId++), success: true });
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const readSite = (async () => ({ url: "https://intriguestudios.de/ai", pages: [{ url: "https://intriguestudios.de/ai", text: "AI films for brands. Delivery in 7 days." }] })) as never;

async function newCampaign(): Promise<number> {
  const row = await db.database().get<{ id: number }>(`INSERT INTO ad_campaigns (batch, status, website, brief, country, language, created_at, updated_at)
    VALUES ('abcdef123456', 'BUILDING', 'https://intriguestudios.de/ai', 'AI videos for real estate agents', 'DE', 'de', ?, ?) RETURNING id`, [db.now(), db.now()]);
  return Number(row?.id);
}

beforeEach(() => {
  db.openSqlite().exec("DELETE FROM ad_campaigns; DELETE FROM ad_events;");
  Object.assign(process.env, { OPENROUTER_API_KEY: "k", META_AD_LIBRARY_TOKEN: "lib", META_ADS_TOKEN: "ads", META_AD_ACCOUNT_ID: "act_123", FACEBOOK_PAGE_ID: "999",
    META_DSA_NAME: "INTRIGUE Studios", ADS_DAILY_BUDGET_MAX: "50" });
});
after(() => { db.closeDb(); rmSync(folder, { recursive: true, force: true }); });

describe("competitor research", () => {
  test("ads are grouped by advertiser, the business itself left out, long runners first, no token in links", async () => {
    const { fn, calls } = fakeHttp();
    const ads = await meta.searchLibrary("KI Video", "DE", fn, new Date("2026-12-12T00:00:00Z"));
    assert.match(calls[0].url, /ad_reached_countries=%5B%22DE%22%5D/);
    assert.equal(ads[0].days, 102);
    assert.ok(ads.every(a => !a.link.includes("access_token")));
    const ranked = meta.rankCompetitors(ads, "INTRIGUE Studios", "999");
    assert.deepEqual(ranked.map(c => c.name), ["Videoagentur Köln", "Drohnenfilm"]);
    assert.equal(ranked[0].active_ads, 2);
    assert.equal(ranked[0].examples.length, 1, "same text counted once as an example");
  });
});

describe("plan", () => {
  test("budget is capped, ages clamped, numbers not on the website flagged", () => {
    const plan = ai.cleanPlan({ ...PLAN, age_min: 10, age_max: 99 }, { country: "DE", maxBudget: 50, siteText: "Delivery in 7 days." });
    assert.equal(plan.daily_budget_eur, 50);
    assert.equal(plan.age_min, 18);
    assert.equal(plan.age_max, 65);
    assert.equal(plan.ads[0].warning, "");
    assert.match(plan.ads[1].warning, /not on your website/);
  });
});

describe("campaign flow", () => {
  test("build, pick, approve, edit withdraws, create paused, launch, pause", async () => {
    const id = await newCampaign();
    const http = fakeHttp();
    await store.runAdsBuild({ id, mode: "build" }, { http: http.fn, readSite });
    let campaign = (await store.readCampaign(id))!;
    assert.equal(campaign.status, "DRAFT", campaign.error);
    assert.equal(campaign.research.competitors.length, 2);
    assert.equal(campaign.plan!.ads.length, 2);
    assert.ok(campaign.plan!.ads.every(ad => ad.images.length === 3 && ad.images.every(i => i.state === "ready" && i.selected && i.hash)));
    assert.equal(campaign.plan!.daily_budget_eur, 50);

    // Nothing goes to Meta before approval.
    assert.equal((await store.createInMeta(id, store.planHash(campaign), http.fn)).code, 409);
    assert.equal((await store.launchCampaign(id, store.planHash(campaign), http.fn)).code, 409);

    // Keep one picture for the second ad, then approve that exact plan.
    const second = campaign.plan!.ads[1];
    await store.savePlan(id, { daily_budget_eur: 10, ads: [{ id: second.id, selected: [second.images[0].file], primary_text: "Viele zufriedene Kunden." }] });
    campaign = (await store.readCampaign(id))!;
    assert.equal(campaign.plan!.ads[1].warning, "", "an edited text has been checked by the person");
    assert.equal((await store.approve(id, "0".repeat(64))).code, 409);
    assert.equal((await store.approve(id, store.planHash(campaign))).code, 200);

    // Changing the budget after approving withdraws the approval.
    await store.savePlan(id, { daily_budget_eur: 12 });
    campaign = (await store.readCampaign(id))!;
    assert.equal(campaign.status, "DRAFT");
    assert.equal((await store.approve(id, store.planHash(campaign))).code, 200);
    campaign = (await store.readCampaign(id))!;

    const before = http.calls.length;
    const created = await store.createInMeta(id, store.planHash(campaign), http.fn);
    assert.equal(created.code, 200, "error" in created ? created.error : "");
    const metaCalls = http.calls.slice(before);
    const bodies = metaCalls.filter(c => c.init.method === "POST").map(c => ({ url: c.url, body: new URLSearchParams(String(c.init.body)) }));
    const campaignCall = bodies.find(b => b.url.endsWith("/act_123/campaigns"))!;
    assert.equal(campaignCall.body.get("status"), "PAUSED");
    assert.equal(campaignCall.body.get("daily_budget"), "1200");
    const adset = bodies.find(b => b.url.endsWith("/adsets"))!;
    assert.equal(adset.body.get("status"), "PAUSED");
    assert.equal(adset.body.get("dsa_payor"), "INTRIGUE Studios");
    assert.match(String(adset.body.get("targeting")), /"countries":\["DE"\].*"interests":\[\{"id":"6003"/);
    const ads = bodies.filter(b => b.url.endsWith("/ads"));
    assert.equal(ads.length, 4, "3 pictures for the first ad, 1 for the second");
    assert.ok(ads.every(a => a.body.get("status") === "PAUSED"));
    assert.ok(bodies.every(b => b.body.get("status") !== "ACTIVE"));
    campaign = (await store.readCampaign(id))!;
    assert.equal(campaign.status, "IN_META");
    assert.equal(campaign.meta!.ads.length, 4);

    // Editing is closed once it is in Meta; launch switches everything on.
    assert.equal((await store.savePlan(id, { daily_budget_eur: 40 })).code, 409);
    const launched = await store.launchCampaign(id, campaign.approved_hash, http.fn);
    assert.equal(launched.code, 200);
    const actives = http.calls.slice(-6).map(c => new URLSearchParams(String(c.init.body)).get("status"));
    assert.deepEqual(actives, ["ACTIVE", "ACTIVE", "ACTIVE", "ACTIVE", "ACTIVE", "ACTIVE"]);
    assert.equal((await store.readCampaign(id))!.status, "LIVE");
    assert.equal((await store.pauseCampaign(id, http.fn)).code, 200);
    assert.equal((await store.readCampaign(id))!.status, "PAUSED");
    const log = (await store.events(id)).map(e => e.action).reverse();
    assert.deepEqual(log, ["APPROVED", "INVALIDATED", "APPROVED", "CREATED_IN_META", "LAUNCHED", "PAUSED"]);
  });

  test("a Meta failure deletes the half-made campaign and keeps the approval", async () => {
    const id = await newCampaign();
    const http = fakeHttp((url, init) => url.endsWith("/adsets") ? json({ error: { message: "Invalid targeting access_token=SECRET" } }, 400)
      : init.method === "DELETE" ? json({ success: true }) : null);
    await store.runAdsBuild({ id, mode: "build" }, { http: http.fn, readSite });
    let campaign = (await store.readCampaign(id))!;
    await store.approve(id, store.planHash(campaign));
    campaign = (await store.readCampaign(id))!;
    const result = await store.createInMeta(id, campaign.approved_hash, http.fn);
    assert.equal(result.code, 502);
    assert.ok("error" in result && !result.error.includes("SECRET"));
    assert.ok(http.calls.some(c => c.init.method === "DELETE"));
    assert.equal((await store.readCampaign(id))!.status, "APPROVED");
  });

  test("without the Ad Library token the plan uses the website only; more pictures start unchosen", async () => {
    delete process.env.META_AD_LIBRARY_TOKEN;
    delete process.env.META_ADS_TOKEN;
    const id = await newCampaign();
    const http = fakeHttp();
    await store.runAdsBuild({ id, mode: "build" }, { http: http.fn, readSite });
    let campaign = (await store.readCampaign(id))!;
    assert.equal(campaign.status, "DRAFT");
    assert.match(campaign.research.note, /Ad Library token/);
    assert.ok(!http.calls.some(c => c.url.includes("ads_archive")));
    await store.approve(id, store.planHash(campaign));
    const hash = (await store.readCampaign(id))!.approved_hash;
    await store.runAdsBuild({ id, mode: "images", ad: "a1" }, { http: http.fn });
    campaign = (await store.readCampaign(id))!;
    assert.equal(campaign.plan!.ads[0].images.length, 6);
    assert.ok(campaign.plan!.ads[0].images.slice(3).every(i => !i.selected && i.state === "ready"));
    assert.equal(campaign.status, "APPROVED");
    assert.equal(store.planHash(campaign), hash, "new unchosen pictures do not change what was approved");
    assert.match(String(store.metaBlocker(campaign)), /Connect Meta first/);
  });

  test("a failed build says why", async () => {
    const id = await newCampaign();
    const http = fakeHttp(url => url.includes("chat/completions") ? json({}, 402) : null);
    await store.runAdsBuild({ id, mode: "build" }, { http: http.fn, readSite });
    const campaign = (await store.readCampaign(id))!;
    assert.equal(campaign.status, "FAILED");
    assert.match(campaign.error, /402/);
  });
});
