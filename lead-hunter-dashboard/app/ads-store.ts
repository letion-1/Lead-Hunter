// Ad campaigns: from a website to a campaign running in Meta, with a person deciding at
// every step that matters.
//
//   1. Build (a job: the worker when hosted, the background locally): read the website,
//      let the AI describe the offer, pull competitors' running ads from the Meta Ad
//      Library, let the AI learn from the long-running ones and write a campaign with
//      three ads, then make three pictures per ad.
//   2. A person edits and picks pictures, then approves the exact plan (a hash of it).
//      Any change afterwards withdraws the approval.
//   3. "Create in Meta" (approved plans only) creates everything PAUSED: nothing runs.
//   4. "Launch" (a second click and confirmation) switches it on. "Pause" stops it.
// Every approval, Meta step, launch, pause and failure is logged in ad_events.
import { createHash, randomBytes } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { analyzeOffer, CTAS, IMAGES_PER_AD, imageKind, inventedNumbers, LIMITS, makeImage, writePlan, type Language, type Offer } from "./lib/ads-ai";
import { readProfile, readWebsite, pageUrl } from "./lib/business-profile";
import { database, now, reviewerName } from "./lib/db";
import { diskPath, readMedia, removeMedia, uploadMedia } from "./lib/files";
import { startJob } from "./lib/jobs";
import {
  adsReady, adsSetupGaps, COUNTRIES, createPaused, EU, launch, libraryReady, pageId, pause, rankCompetitors, searchLibrary,
  type CallToAction, type Competitor, type LibraryAd, type MetaIds, type Objective,
} from "./lib/meta-ads";
import { setting } from "./lib/settings";

type Fetch = typeof fetch;
export type Status = "BUILDING" | "FAILED" | "DRAFT" | "APPROVED" | "IN_META" | "LIVE" | "PAUSED";
export type AdImage = { file: string; prompt: string; selected: boolean; state: "making" | "ready" | "failed"; error: string; hash: string };
export type PlanAd = { id: string; angle: string; primary_text: string; headline: string; description: string; cta: CallToAction; warning: string; images: AdImage[] };
export type Plan = {
  patterns: string[]; name: string; objective: Objective; link: string; countries: string[]; age_min: number; age_max: number;
  interests: string[]; daily_budget_eur: number; days: number; why: string; ads: PlanAd[];
};
export type Research = { offer: Offer | null; competitors: Competitor[]; searched: string[]; source: "ad_library" | "none"; note: string; pages: string[] };
export type Campaign = {
  id: number; batch: string; status: Status; step: string; website: string; brief: string; country: string; language: Language;
  research: Research; plan: Plan | null; error: string; approved_hash: string; approved_by: string; approved_at: string;
  meta: MetaIds | null; launched_at: string; created_at: string; updated_at: string;
};
export type AdEvent = { id: number; campaign_id: number; action: string; actor: string; detail: string; content_hash: string; created_at: string };

const MAX_SELECTED_PER_AD = 6;
const maxBudget = () => Math.max(5, Number(setting("ADS_DAILY_BUDGET_MAX")) || 50);
const IMAGE_FILE = /^ads\/[a-z0-9]{12}\/a\d-\d{1,2}\.(png|jpg|webp)$/;
export const validImageFile = (file: string) => IMAGE_FILE.test(file);

const parse = <T>(value: unknown, fallback: T): T => { try { return JSON.parse(String(value)) as T ?? fallback; } catch { return fallback; } };
function asCampaign(row: unknown): Campaign {
  const r = row as Record<string, unknown>;
  const plan = parse<Plan | Record<string, never>>(r.plan, {});
  const meta = parse<MetaIds | Record<string, never>>(r.meta, {});
  const campaign: Campaign = {
    ...(r as unknown as Campaign), id: Number(r.id),
    research: { offer: null, competitors: [], searched: [], source: "none", note: "", pages: [], ...parse<Partial<Research>>(r.research, {}) },
    plan: "ads" in plan ? plan as Plan : null, meta: "campaign_id" in meta ? meta as MetaIds : null,
  };
  // A build or picture job that stopped (PC worker off, out of date or restarted) left the campaign "being built"
  // or its pictures "being made" forever. With no progress for 45 minutes it counts as stopped.
  if (Date.now() - Date.parse(String(r.updated_at || "")) > STALLED_MS) {
    if (campaign.status === "BUILDING") {
      campaign.status = "FAILED";
      campaign.step = "";
      campaign.error = campaign.error || "The build stopped before it finished (is the PC worker running and up to date?). Build it again.";
    }
    for (const ad of campaign.plan?.ads || []) {
      for (const image of ad.images) {
        if (image.state === "making") Object.assign(image, { state: "failed", selected: false, error: "This picture was not finished. Make more pictures to try again." });
      }
    }
  }
  return campaign;
}
const STALLED_MS = 45 * 60_000;

export async function readCampaign(id: number): Promise<Campaign | null> {
  const row = await database().get("SELECT * FROM ad_campaigns WHERE id = ?", [id]);
  return row ? asCampaign(row) : null;
}
export async function listCampaigns(limit = 50): Promise<Campaign[]> {
  return (await database().all("SELECT * FROM ad_campaigns ORDER BY id DESC LIMIT ?", [limit])).map(asCampaign);
}
export async function events(id: number): Promise<AdEvent[]> {
  return (await database().all("SELECT * FROM ad_events WHERE campaign_id = ? ORDER BY id DESC LIMIT 20", [id])).map(r => ({ ...(r as object) }) as AdEvent);
}
async function event(id: number, action: string, detail: string, hash: string): Promise<void> {
  await database().run("INSERT INTO ad_events (campaign_id, action, actor, detail, content_hash, created_at) VALUES (?, ?, ?, ?, ?, ?)",
    [id, action, reviewerName(), detail.slice(0, 500), hash, now()]);
}
async function update(id: number, fields: Partial<Record<"status" | "step" | "error" | "research" | "plan" | "approved_hash" | "approved_by" | "approved_at" | "meta" | "launched_at", string>>): Promise<void> {
  const keys = Object.keys(fields);
  await database().run(`UPDATE ad_campaigns SET ${keys.map(k => `${k} = ?`).join(", ")}, updated_at = ? WHERE id = ?`,
    [...keys.map(k => String(fields[k as keyof typeof fields])), now(), id]);
}

// ------------------------------------------------------------------ 1. building
export type BuildInput = { website: string; brief: string; country: string; language: Language };

export async function startBuild(input: BuildInput): Promise<Campaign> {
  const website = pageUrl(input.website) || pageUrl((await readProfile()).website);
  if (!website) throw new Error("Enter the website of the business to advertise.");
  const country = COUNTRIES[input.country] ? input.country : "DE";
  const stamp = now();
  const row = await database().get<{ id: number }>(`INSERT INTO ad_campaigns (batch, status, step, website, brief, country, language, created_at, updated_at)
    VALUES (?, 'BUILDING', ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
  [randomBytes(6).toString("hex"), "Waiting to start", website, input.brief.trim().slice(0, 600), country, input.language === "en" ? "en" : "de", stamp, stamp]);
  const id = Number(row?.id);
  await startJob("ads_build", { id, mode: "build" });
  return (await readCampaign(id)) as Campaign;
}

/** More pictures for one ad (they start unselected, so an approval stays valid). */
export async function startMorePictures(id: number, adId: string): Promise<Outcome> {
  const campaign = await readCampaign(id);
  if (!campaign?.plan) return fail(404, "Campaign not found.");
  if (!["DRAFT", "APPROVED"].includes(campaign.status)) return fail(409, "Pictures can only be added before the campaign is in Meta.");
  const ad = campaign.plan.ads.find(a => a.id === adId);
  if (!ad) return fail(404, "Ad not found.");
  if (ad.images.length + IMAGES_PER_AD > 30) return fail(409, "This ad has enough pictures already.");
  if (ad.images.some(i => i.state === "making")) return fail(409, "Pictures for this ad are still being made.");
  await startJob("ads_build", { id, mode: "images", ad: adId });
  return { code: 200, campaign };
}

type Deps = { http?: Fetch; readSite?: typeof readWebsite };

/** The job. mode "build": everything; mode "images": more pictures for one ad. */
export async function runAdsBuild(input: Record<string, unknown>, deps: Deps = {}): Promise<unknown> {
  const http = deps.http || fetch;
  const id = Number(input.id);
  const campaign = await readCampaign(id);
  if (!campaign) throw new Error("Campaign not found.");
  if (input.mode === "images") return morePictures(campaign, String(input.ad || ""), http);
  try {
    await build(campaign, http, deps.readSite || readWebsite);
    return { id, status: "DRAFT" };
  } catch (error) {
    const message = error instanceof Error ? error.message : "The campaign could not be built.";
    await update(id, { status: "FAILED", step: "", error: message.slice(0, 600) });
    return { id, status: "FAILED", error: message };
  }
}

async function build(campaign: Campaign, http: Fetch, readSite: typeof readWebsite): Promise<void> {
  const step = (text: string) => update(campaign.id, { step: text });
  await step("Reading the website");
  const site = await readSite(campaign.website, http);
  const siteText = site.pages.map(p => p.text).join(" ");
  await step("Working out what the business offers");
  const offer = await analyzeOffer(site, campaign.brief, COUNTRIES[campaign.country], campaign.language, http);
  const research: Research = { offer, competitors: [], searched: [], source: "none", note: "", pages: site.pages.map(p => p.url) };
  await update(campaign.id, { research: JSON.stringify(research) });

  await step("Looking at competitors' running ads on Meta");
  if (!libraryReady()) {
    research.note = "Competitor ads were skipped: add the Meta Ad Library token in Settings > Ads. The plan uses the website only.";
  } else if (!EU.includes(campaign.country)) {
    research.note = "Meta only shares ordinary ads shown in the EU. For this country the plan uses the website only.";
  } else {
    const terms = [...new Set([...offer.keywords, ...offer.competitors])].slice(0, 6);
    const ads: LibraryAd[] = [];
    const failures: string[] = [];
    for (const term of terms) {
      try { ads.push(...await searchLibrary(term, campaign.country, http)); research.searched.push(term); }
      catch (error) { failures.push(error instanceof Error ? error.message : "failed"); }
    }
    research.competitors = rankCompetitors(ads, offer.name, pageId());
    research.source = research.searched.length ? "ad_library" : "none";
    if (!research.searched.length && failures.length) research.note = `The Ad Library could not be read: ${failures[0]} The plan uses the website only.`;
    else if (!research.competitors.length) research.note = "No competitor ads were running for these words. The plan uses the website only.";
  }
  await update(campaign.id, { research: JSON.stringify(research) });

  await step("Writing the campaign");
  const draft = await writePlan({ offer, competitors: research.competitors, brief: campaign.brief, country: campaign.country,
    language: campaign.language, link: campaign.website, siteText }, http);
  const plan: Plan = {
    patterns: draft.patterns, name: draft.name, objective: draft.objective, link: campaign.website, countries: draft.countries,
    age_min: draft.age_min, age_max: draft.age_max, interests: draft.interests, daily_budget_eur: draft.daily_budget_eur, days: draft.days, why: draft.why,
    ads: draft.ads.map((ad, n) => ({ id: `a${n + 1}`, angle: ad.angle, primary_text: ad.primary_text, headline: ad.headline, description: ad.description,
      cta: ad.cta, warning: ad.warning, images: picturePlan(campaign.batch, `a${n + 1}`, ad.image_prompts, [], true, ad.angle || ad.headline) })),
  };
  await update(campaign.id, { plan: JSON.stringify(plan) });

  const total = plan.ads.reduce((sum, ad) => sum + ad.images.length, 0);
  let done = 0;
  for (const ad of plan.ads) {
    for (const image of ad.images) {
      await step(`Making pictures (${++done} of ${total})`);
      await renderInto(campaign.id, ad.id, image.file, http);
    }
  }
  await update(campaign.id, { status: "DRAFT", step: "" });
}

/** IMAGES_PER_AD new picture slots for an ad, numbered after the ones it has. */
function picturePlan(batch: string, adId: string, prompts: string[], existing: AdImage[], selected: boolean, subject: string): AdImage[] {
  const ideas = prompts.length ? prompts : [`A professional, inviting scene that shows: ${subject}`];
  return Array.from({ length: IMAGES_PER_AD }, (_, n) => ({
    file: `ads/${batch}/${adId}-${existing.length + n + 1}.png`,
    prompt: existing.length ? `${ideas[n % ideas.length]} A fresh take: a different composition, setting and colour mood from before.` : ideas[n % ideas.length],
    selected, state: "making" as const, error: "", hash: "",
  }));
}

/** Make one picture and record the result in the plan (read fresh, so edits made meanwhile stay). */
async function renderInto(id: number, adId: string, file: string, http: Fetch): Promise<void> {
  const prompt = (await readCampaign(id))?.plan?.ads.find(a => a.id === adId)?.images.find(i => i.file === file)?.prompt || "";
  let result: Partial<AdImage>;
  try {
    const data = await makeImage(prompt, http);
    const kind = imageKind(data);
    const real = file.replace(/\.png$/, `.${kind}`);
    const disk = diskPath(real);
    await mkdir(path.dirname(disk), { recursive: true });
    await writeFile(disk, data);
    await uploadMedia(real);
    result = { file: real, state: "ready", error: "", hash: createHash("sha256").update(data).digest("hex") };
  } catch (error) {
    result = { state: "failed", error: (error instanceof Error ? error.message : "The picture could not be made.").slice(0, 300), selected: false };
  }
  await database().tx(async () => {
    const current = await readCampaign(id);
    if (!current?.plan) return;
    const plan = current.plan;
    const ad = plan.ads.find(a => a.id === adId);
    const index = ad?.images.findIndex(i => i.file === file) ?? -1;
    if (!ad || index < 0) return;
    ad.images[index] = { ...ad.images[index], ...result };
    await update(id, { plan: JSON.stringify(plan) });
  });
}

async function morePictures(campaign: Campaign, adId: string, http: Fetch): Promise<unknown> {
  const ad = campaign.plan?.ads.find(a => a.id === adId);
  if (!campaign.plan || !ad) throw new Error("Ad not found.");
  const added = picturePlan(campaign.batch, adId, ad.images.map(i => i.prompt).slice(0, IMAGES_PER_AD), ad.images, false, ad.angle || ad.headline);
  await database().tx(async () => {
    const current = await readCampaign(campaign.id);
    const target = current?.plan?.ads.find(a => a.id === adId);
    if (!current?.plan || !target) return;
    target.images.push(...added);
    await update(campaign.id, { plan: JSON.stringify(current.plan) });
  });
  for (const image of added) await renderInto(campaign.id, adId, image.file, http);
  return { id: campaign.id, added: added.length };
}

// ------------------------------------------------------------------ 2. editing and approval
type Outcome = { code: 200; campaign: Campaign; note?: string } | { code: number; error: string };
const fail = (code: number, error: string): Outcome => ({ code, error });
const ok = async (id: number, note?: string): Promise<Outcome> => ({ code: 200, campaign: (await readCampaign(id)) as Campaign, note });

/** Hash of exactly what a person approves: every setting, every text and the chosen pictures' bytes. */
export function planHash(campaign: Pick<Campaign, "plan">): string {
  const plan = campaign.plan;
  if (!plan) return "";
  return createHash("sha256").update(JSON.stringify(["ads-v1", plan.name, plan.objective, plan.link, plan.countries, plan.age_min, plan.age_max,
    plan.interests, plan.daily_budget_eur, plan.days, plan.ads.map(ad => [ad.id, ad.primary_text, ad.headline, ad.description, ad.cta,
      ad.images.filter(i => i.selected).map(i => [i.file, i.hash])])])).digest("hex");
}

const field = (value: unknown, max: number) => String(value ?? "").replace(/[ \t]+/g, " ").trim().slice(0, max);

/** Apply a person's edits: only known fields, within limits. Pictures can only be picked, not changed. */
export function applyEdits(plan: Plan, edits: Record<string, unknown>): Plan {
  const next: Plan = structuredClone(plan);
  if (typeof edits.name === "string") next.name = field(edits.name, 80) || plan.name;
  if (edits.objective === "OUTCOME_TRAFFIC" || edits.objective === "OUTCOME_AWARENESS") next.objective = edits.objective;
  if (typeof edits.link === "string") next.link = pageUrl(edits.link) || plan.link;
  if (Array.isArray(edits.countries)) {
    const countries = [...new Set(edits.countries.map(c => String(c).toUpperCase()).filter(c => COUNTRIES[c]))].slice(0, 6);
    if (countries.length) next.countries = countries;
  }
  if (edits.age_min !== undefined) next.age_min = Math.min(65, Math.max(18, Math.round(Number(edits.age_min)) || plan.age_min));
  if (edits.age_max !== undefined) next.age_max = Math.min(65, Math.max(18, Math.round(Number(edits.age_max)) || plan.age_max));
  if (next.age_max < next.age_min) next.age_max = next.age_min;
  if (Array.isArray(edits.interests)) next.interests = edits.interests.map(i => field(i, 60)).filter(Boolean).slice(0, 6);
  if (edits.daily_budget_eur !== undefined) next.daily_budget_eur = Math.round(Number(edits.daily_budget_eur)) || plan.daily_budget_eur;
  if (edits.days !== undefined) next.days = Math.min(30, Math.max(1, Math.round(Number(edits.days)) || plan.days));
  for (const change of Array.isArray(edits.ads) ? edits.ads as Record<string, unknown>[] : []) {
    const ad = next.ads.find(a => a.id === change?.id);
    if (!ad) continue;
    if (typeof change.primary_text === "string") ad.primary_text = field(change.primary_text, LIMITS.primary_text);
    if (typeof change.headline === "string") ad.headline = field(change.headline, LIMITS.headline);
    if (typeof change.description === "string") ad.description = field(change.description, LIMITS.description);
    if (CTAS.includes(change.cta as CallToAction)) ad.cta = change.cta as CallToAction;
    if (Array.isArray(change.selected)) {
      const chosen = new Set(change.selected.map(String));
      for (const image of ad.images) image.selected = chosen.has(image.file) && image.state === "ready";
    }
  }
  return next;
}

export async function savePlan(id: number, edits: Record<string, unknown>, siteText = ""): Promise<Outcome> {
  const campaign = await readCampaign(id);
  if (!campaign?.plan) return fail(404, "Campaign not found.");
  if (!["DRAFT", "APPROVED"].includes(campaign.status)) return fail(409, "This campaign is already in Meta. Change it in Ads Manager, or build a new one.");
  const plan = applyEdits(campaign.plan, edits);
  for (const ad of plan.ads) {
    const before = campaign.plan.ads.find(a => a.id === ad.id);
    const changed = before && (before.primary_text !== ad.primary_text || before.headline !== ad.headline || before.description !== ad.description);
    // A person who edited the text has checked it; a warning only stays on untouched AI text.
    if (changed) ad.warning = siteText && inventedNumbers(`${ad.primary_text} ${ad.headline} ${ad.description}`, siteText) ? before.warning : "";
  }
  const withdrawn = campaign.status === "APPROVED" && planHash({ plan }) !== campaign.approved_hash;
  await update(id, { plan: JSON.stringify(plan), ...(withdrawn ? { status: "DRAFT", approved_hash: "", approved_by: "", approved_at: "" } : {}) });
  if (withdrawn) await event(id, "INVALIDATED", "Changed after approval", campaign.approved_hash);
  return ok(id, withdrawn ? "Saved. The approval was withdrawn because the plan changed; approve it again." : "Saved.");
}

const dsaName = (campaign: Campaign) => setting("META_DSA_NAME") || campaign.research.offer?.name || "";

export function approvalBlocker(campaign: Campaign): string | null {
  const plan = campaign.plan;
  if (campaign.status === "BUILDING") return "The campaign is still being built.";
  if (!plan || campaign.status === "FAILED") return "This campaign could not be built.";
  if (campaign.status !== "DRAFT") return campaign.status === "APPROVED" ? null : "Already in Meta.";
  if (!/^https:\/\//.test(plan.link)) return "Add the web page the ads link to.";
  if (plan.daily_budget_eur < 1) return "Set a daily budget.";
  if (plan.daily_budget_eur > maxBudget()) return `The daily budget is above your limit of €${maxBudget()} (Settings > Ads).`;
  if (plan.countries.some(c => EU.includes(c)) && !dsaName(campaign)) return "Add the advertiser name shown in the EU (Settings > Ads).";
  for (const ad of plan.ads) {
    if (!ad.primary_text || !ad.headline) return `Ad "${ad.angle || ad.id}" needs a text and a headline.`;
    if (ad.images.some(i => i.state === "making")) return "Pictures are still being made. This takes a minute or two.";
    const chosen = ad.images.filter(i => i.selected && i.state === "ready").length;
    if (!chosen) return `Pick at least one picture for ad "${ad.angle || ad.headline}".`;
    if (chosen > MAX_SELECTED_PER_AD) return `Pick at most ${MAX_SELECTED_PER_AD} pictures per ad.`;
  }
  return null;
}

export async function approve(id: number, expected: string): Promise<Outcome> {
  const campaign = await readCampaign(id);
  if (!campaign) return fail(404, "Campaign not found.");
  if (campaign.status !== "DRAFT") return fail(409, campaign.status === "APPROVED" ? "Already approved." : "This campaign cannot be approved now.");
  const blocker = approvalBlocker(campaign);
  if (blocker) return fail(409, blocker);
  const hash = planHash(campaign);
  if (hash !== expected) return fail(409, "The campaign changed since you opened it. Reload and check it again.");
  await update(id, { status: "APPROVED", approved_hash: hash, approved_by: reviewerName(), approved_at: now() });
  await event(id, "APPROVED", `€${campaign.plan?.daily_budget_eur}/day for ${campaign.plan?.days} days`, hash);
  return ok(id, "Approved. You can now create it in Meta (paused).");
}

export async function revoke(id: number): Promise<Outcome> {
  const campaign = await readCampaign(id);
  if (!campaign) return fail(404, "Campaign not found.");
  if (campaign.status !== "APPROVED") return fail(409, "This campaign is not approved.");
  await update(id, { status: "DRAFT", approved_hash: "", approved_by: "", approved_at: "" });
  await event(id, "REVOKED", "", campaign.approved_hash);
  return ok(id, "Approval withdrawn.");
}

export async function remove(id: number): Promise<Outcome> {
  const campaign = await readCampaign(id);
  if (!campaign) return fail(404, "Campaign not found.");
  if (["IN_META", "LIVE", "PAUSED"].includes(campaign.status)) return fail(409, "This campaign is in Meta. Pause or delete it in Ads Manager.");
  if (campaign.status === "BUILDING" && Date.now() - new Date(campaign.updated_at).getTime() < 30 * 60_000) return fail(409, "Wait until it is built.");
  for (const image of campaign.plan?.ads.flatMap(a => a.images) || []) if (validImageFile(image.file)) await removeMedia(image.file);
  await database().run("DELETE FROM ad_campaigns WHERE id = ?", [id]);
  return { code: 200, campaign };
}

// ------------------------------------------------------------------ 3. Meta
export function metaBlocker(campaign: Campaign): string | null {
  if (campaign.status !== "APPROVED" || campaign.approved_hash !== planHash(campaign)) return "Approve the exact campaign first.";
  if (!adsReady()) return `Connect Meta first: add the ${adsSetupGaps().join(", ")} in Settings.`;
  return null;
}

const inFlight = ((globalThis as { __adsInFlight?: Set<number> }).__adsInFlight ??= new Set());
async function once(id: number, work: () => Promise<Outcome>): Promise<Outcome> {
  if (inFlight.has(id)) return fail(409, "This campaign is already being sent to Meta.");
  inFlight.add(id);
  try { return await work(); } finally { inFlight.delete(id); }
}

/** Create the approved campaign in Meta, everything paused. Costs nothing yet. */
export async function createInMeta(id: number, expected: string, http: Fetch = fetch): Promise<Outcome> {
  return once(id, async () => {
    const campaign = await readCampaign(id);
    if (!campaign?.plan) return fail(404, "Campaign not found.");
    const blocker = metaBlocker(campaign) || (campaign.approved_hash !== expected ? "The campaign changed since you opened it. Reload and check it again." : null);
    if (blocker) return fail(409, blocker);
    const plan = campaign.plan;
    try {
      const ads = [];
      for (const ad of plan.ads) {
        const images = [];
        for (const image of ad.images.filter(i => i.selected && i.state === "ready")) {
          const data = validImageFile(image.file) ? await readMedia(image.file) : null;
          if (!data || createHash("sha256").update(data).digest("hex") !== image.hash) throw new Error("A picture is missing or changed. Make it again and re-approve.");
          images.push({ file: image.file, data });
        }
        ads.push({ variant: ad.angle || ad.id, primary_text: ad.primary_text, headline: ad.headline, description: ad.description, cta: ad.cta, images });
      }
      const ids = await createPaused({ name: plan.name, objective: plan.objective, link: plan.link, countries: plan.countries, age_min: plan.age_min,
        age_max: plan.age_max, interests: plan.interests, daily_budget_eur: plan.daily_budget_eur, dsa_name: dsaName(campaign), ads }, http);
      await update(id, { status: "IN_META", meta: JSON.stringify(ids) });
      await event(id, "CREATED_IN_META", `campaign ${ids.campaign_id}, ${ids.ads.length} ads, paused`, campaign.approved_hash);
      const skipped = plan.interests.filter(i => !ids.interests.includes(i));
      return ok(id, `Created in Meta, paused. Nothing runs until you click Launch.${skipped.length ? ` Meta did not know these interests, so they were left out: ${skipped.join(", ")}.` : ""}`);
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Meta refused the campaign.";
      await event(id, "FAILED", `Create: ${detail}`, campaign.approved_hash);
      return fail(502, `Meta: ${detail}`);
    }
  });
}

export function launchBlocker(campaign: Campaign): string | null {
  if (!["IN_META", "PAUSED"].includes(campaign.status) || !campaign.meta) return campaign.status === "LIVE" ? "Already running." : "Create it in Meta first.";
  if (!campaign.plan || campaign.approved_hash !== planHash(campaign)) return "The approved plan changed. Build a new campaign.";
  if (campaign.plan.daily_budget_eur > maxBudget()) return `The daily budget is above your limit of €${maxBudget()}.`;
  return null;
}

/** Switch the campaign on in Meta. From here on Meta spends the daily budget. */
export async function launchCampaign(id: number, expected: string, http: Fetch = fetch): Promise<Outcome> {
  return once(id, async () => {
    const campaign = await readCampaign(id);
    if (!campaign) return fail(404, "Campaign not found.");
    const blocker = launchBlocker(campaign) || (campaign.approved_hash !== expected ? "The campaign changed since you opened it. Reload and check it again." : null);
    if (blocker) return fail(409, blocker);
    try {
      await launch(campaign.meta as MetaIds, campaign.plan?.days || 7, http);
      await update(id, { status: "LIVE", launched_at: now() });
      await event(id, "LAUNCHED", `€${campaign.plan?.daily_budget_eur}/day for ${campaign.plan?.days} days`, campaign.approved_hash);
      return ok(id, "Launched. Meta reviews new ads first (usually within a day), then they start running.");
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Meta refused.";
      await event(id, "FAILED", `Launch: ${detail}`, campaign.approved_hash);
      return fail(502, `Meta: ${detail}`);
    }
  });
}

export async function pauseCampaign(id: number, http: Fetch = fetch): Promise<Outcome> {
  return once(id, async () => {
    const campaign = await readCampaign(id);
    if (!campaign?.meta) return fail(404, "Campaign not found in Meta.");
    if (campaign.status !== "LIVE") return fail(409, "This campaign is not running.");
    try {
      await pause(campaign.meta, http);
      await update(id, { status: "PAUSED" });
      await event(id, "PAUSED", "", campaign.approved_hash);
      return ok(id, "Paused. It stops spending within a few minutes.");
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Meta refused.";
      await event(id, "FAILED", `Pause: ${detail}`, campaign.approved_hash);
      return fail(502, `Meta: ${detail} You can also pause it in Ads Manager.`);
    }
  });
}
