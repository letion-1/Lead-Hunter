// Meta: read competitors' running ads (Ad Library API) and create, launch and pause a
// campaign in the workspace's own ad account (Marketing API).
//
// Nothing here runs on its own. ads-store.ts calls createPaused() only for a plan a person
// approved, and launch() only when they click Launch and confirm. Everything is created
// PAUSED, so it costs nothing until then.
//
// Keys (Settings > Ads): META_ADS_TOKEN (a system user token with ads_management),
// META_AD_ACCOUNT_ID, FACEBOOK_PAGE_ID (Social group), META_DSA_NAME, and
// META_AD_LIBRARY_TOKEN (a user token of a person whose identity Meta confirmed).
// Step-by-step setup for a person: /mnt/project-files/ads/meta-ads-setup-steps.md.
import { setting } from "./settings";

type Fetch = typeof fetch;
const GRAPH = "https://graph.facebook.com";
export const graphVersion = () => (setting("META_GRAPH_VERSION") || "v25.0").replace(/[^v0-9.]/g, "");
export const adAccount = () => (setting("META_AD_ACCOUNT_ID") || "").replace(/^act_/i, "").replace(/\D/g, "");
export const pageId = () => (setting("FACEBOOK_PAGE_ID") || "").replace(/\D/g, "");

// Countries whose ordinary (not political) ads Meta shares through the Ad Library API:
// the EU, because of the Digital Services Act.
export const EU = ["AT", "BE", "BG", "HR", "CY", "CZ", "DK", "EE", "FI", "FR", "DE", "GR", "HU", "IE", "IT", "LV", "LT", "LU", "MT", "NL", "PL", "PT", "RO", "SK", "SI", "ES", "SE"];
export const COUNTRIES: Record<string, string> = {
  DE: "Germany", AT: "Austria", CH: "Switzerland", NL: "Netherlands", BE: "Belgium", FR: "France", ES: "Spain", IT: "Italy", IE: "Ireland",
  PL: "Poland", DK: "Denmark", SE: "Sweden", GB: "United Kingdom", US: "United States", CA: "Canada", AU: "Australia", AE: "United Arab Emirates",
};

export const adsReady = () => Boolean(setting("META_ADS_TOKEN") && adAccount() && pageId());
export const libraryReady = () => Boolean(setting("META_AD_LIBRARY_TOKEN") || setting("META_ADS_TOKEN"));

/** What is still missing before campaigns can be created in Meta, in plain words. */
export function adsSetupGaps(): string[] {
  const gaps: string[] = [];
  if (!setting("META_ADS_TOKEN")) gaps.push("Meta Ads token");
  if (!adAccount()) gaps.push("Meta ad account id");
  if (!pageId()) gaps.push("Facebook Page id");
  return gaps;
}

/** Meta's error message without the token, or a status line. */
function metaError(json: Record<string, unknown>, status: number): string {
  const error = (json.error || {}) as { message?: string; error_user_msg?: string; code?: number };
  const text = error.error_user_msg || error.message || `Meta answered ${status}`;
  return String(text).replace(/access_token=[^&\s]+/g, "access_token=…").slice(0, 400);
}

async function graph(method: "GET" | "POST" | "DELETE", path: string, fields: Record<string, unknown>, token: string, http: Fetch): Promise<Record<string, unknown>> {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    params.set(key, typeof value === "string" ? value : JSON.stringify(value));
  }
  params.set("access_token", token);
  const url = `${GRAPH}/${graphVersion()}/${path}`;
  const response = method === "GET"
    ? await http(`${url}?${params.toString()}`, { signal: AbortSignal.timeout(30000) })
    : await http(url, { method, headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: params.toString(), signal: AbortSignal.timeout(60000) });
  const json = await response.json().catch(() => ({})) as Record<string, unknown>;
  if (!response.ok || json.error) throw new Error(metaError(json, response.status));
  return json;
}

// ------------------------------------------------------------------ Ad Library
export type LibraryAd = {
  id: string; page_id: string; page: string; body: string; title: string; description: string;
  started: string; days: number; platforms: string[]; link: string;
};

const first = (value: unknown) => Array.isArray(value) ? String(value.find(v => typeof v === "string" && v.trim()) || "") : "";
const clip = (value: string, max: number) => value.replace(/\s+/g, " ").trim().slice(0, max);

/** Active ads shown in a country that match the words, newest page first. */
export async function searchLibrary(terms: string, country: string, http: Fetch = fetch, today = new Date()): Promise<LibraryAd[]> {
  const token = setting("META_AD_LIBRARY_TOKEN") || setting("META_ADS_TOKEN");
  if (!token) throw new Error("Add the Meta Ad Library token in Settings > Ads.");
  const json = await graph("GET", "ads_archive", {
    search_terms: terms.slice(0, 100), ad_reached_countries: [country], ad_active_status: "ACTIVE", ad_type: "ALL", limit: "50",
    fields: "id,page_id,page_name,ad_creative_bodies,ad_creative_link_titles,ad_creative_link_descriptions,ad_delivery_start_time,publisher_platforms",
  }, token, http);
  const rows = Array.isArray(json.data) ? json.data as Record<string, unknown>[] : [];
  return rows.map(row => {
    const started = String(row.ad_delivery_start_time || "").slice(0, 10);
    const days = started ? Math.max(0, Math.floor((today.getTime() - new Date(`${started}T00:00:00Z`).getTime()) / 86_400_000)) : 0;
    const id = String(row.id || "").replace(/\D/g, "");
    return {
      id, page_id: String(row.page_id || "").replace(/\D/g, ""), page: clip(String(row.page_name || ""), 120),
      body: clip(first(row.ad_creative_bodies), 700), title: clip(first(row.ad_creative_link_titles), 160),
      description: clip(first(row.ad_creative_link_descriptions), 200), started, days: Number.isFinite(days) ? days : 0,
      platforms: Array.isArray(row.publisher_platforms) ? (row.publisher_platforms as unknown[]).map(String).slice(0, 6) : [],
      // The public Ad Library page (the API's snapshot link carries the token, so it is never stored).
      link: id ? `https://www.facebook.com/ads/library/?id=${id}` : "",
    };
  }).filter(ad => ad.id && ad.page_id && (ad.body || ad.title));
}

export type Competitor = { page_id: string; name: string; active_ads: number; longest_days: number; examples: LibraryAd[] };

/**
 * Group ads by advertiser, leave out the business itself, and rank: advertisers who keep
 * ads running for a long time (usually because they pay off) and run many of them first.
 */
export function rankCompetitors(ads: LibraryAd[], ownName: string, ownPage: string, max = 8): Competitor[] {
  const own = ownName.toLowerCase().replace(/[^a-z0-9]/g, "");
  const byPage = new Map<string, LibraryAd[]>();
  const seen = new Set<string>();
  for (const ad of ads) {
    if (seen.has(ad.id) || ad.page_id === ownPage) continue;
    const name = ad.page.toLowerCase().replace(/[^a-z0-9]/g, "");
    if (own.length >= 4 && name.includes(own)) continue;
    seen.add(ad.id);
    byPage.set(ad.page_id, [...(byPage.get(ad.page_id) || []), ad]);
  }
  return [...byPage.entries()].map(([page_id, list]) => {
    const sorted = [...list].sort((a, b) => b.days - a.days);
    // Ads with the same text are one idea; show different ones.
    const examples: LibraryAd[] = [];
    for (const ad of sorted) if (!examples.some(e => e.body === ad.body && e.title === ad.title)) examples.push(ad);
    return { page_id, name: list[0].page, active_ads: list.length, longest_days: sorted[0].days, examples: examples.slice(0, 3) };
  }).sort((a, b) => (b.longest_days + b.active_ads * 5) - (a.longest_days + a.active_ads * 5)).slice(0, max);
}

// ------------------------------------------------------------------ Marketing API
export type Objective = "OUTCOME_TRAFFIC" | "OUTCOME_AWARENESS";
export type CallToAction = "LEARN_MORE" | "CONTACT_US" | "GET_QUOTE" | "SIGN_UP";
export type MetaAd = { variant: string; image: string; image_hash: string; creative_id: string; ad_id: string };
export type MetaIds = { campaign_id: string; adset_id: string; ads: MetaAd[]; interests: string[]; account: string; created_at: string };
export type CreateSpec = {
  name: string; objective: Objective; link: string; countries: string[]; age_min: number; age_max: number; interests: string[];
  daily_budget_eur: number; dsa_name: string;
  ads: { variant: string; primary_text: string; headline: string; description: string; cta: CallToAction; images: { file: string; data: Buffer }[] }[];
};

/** Meta's ids for the interests that exist (unknown ones are left out). */
export async function findInterests(names: string[], token: string, http: Fetch): Promise<{ id: string; name: string }[]> {
  const found: { id: string; name: string }[] = [];
  for (const name of names.slice(0, 6)) {
    try {
      const json = await graph("GET", "search", { type: "adinterest", q: name.slice(0, 60), limit: "1" }, token, http);
      const hit = Array.isArray(json.data) ? (json.data as { id?: string; name?: string }[])[0] : undefined;
      if (hit?.id && !found.some(f => f.id === hit.id)) found.push({ id: String(hit.id), name: String(hit.name || name) });
    } catch { /* an interest Meta does not know is skipped */ }
  }
  return found;
}

/**
 * Create the whole campaign in the ad account, everything PAUSED: campaign (with the daily
 * budget), one ad set (audience), one picture upload, creative and ad per picture. If any
 * step fails, what was created is deleted again so no half campaign stays behind.
 */
export async function createPaused(spec: CreateSpec, http: Fetch = fetch): Promise<MetaIds> {
  const token = setting("META_ADS_TOKEN");
  const account = adAccount();
  const page = pageId();
  if (!token || !account || !page) throw new Error(`Add the ${adsSetupGaps().join(", ")} in Settings first.`);
  const act = `act_${account}`;
  let campaignId = "";
  try {
    const campaign = await graph("POST", `${act}/campaigns`, {
      name: spec.name, objective: spec.objective, status: "PAUSED", special_ad_categories: [],
      daily_budget: String(Math.round(spec.daily_budget_eur * 100)), bid_strategy: "LOWEST_COST_WITHOUT_CAP",
    }, token, http);
    campaignId = String(campaign.id || "");
    if (!campaignId) throw new Error("Meta did not return the campaign id.");
    const interests = spec.interests.length ? await findInterests(spec.interests, token, http) : [];
    const targeting: Record<string, unknown> = {
      geo_locations: { countries: spec.countries }, age_min: spec.age_min, age_max: spec.age_max,
      targeting_automation: { advantage_audience: 0 },
    };
    if (interests.length) targeting.flexible_spec = [{ interests: interests.map(i => ({ id: i.id, name: i.name })) }];
    const eu = spec.countries.some(c => EU.includes(c));
    const adset = await graph("POST", `${act}/adsets`, {
      name: `${spec.name} · audience`, campaign_id: campaignId, status: "PAUSED", billing_event: "IMPRESSIONS",
      optimization_goal: spec.objective === "OUTCOME_TRAFFIC" ? "LINK_CLICKS" : "REACH",
      ...(spec.objective === "OUTCOME_TRAFFIC" ? { destination_type: "WEBSITE" } : {}),
      targeting, ...(eu ? { dsa_beneficiary: spec.dsa_name, dsa_payor: spec.dsa_name } : {}),
    }, token, http);
    const adsetId = String(adset.id || "");
    const ads: MetaAd[] = [];
    for (const variant of spec.ads) {
      for (const [n, image] of variant.images.entries()) {
        const upload = await graph("POST", `${act}/adimages`, { bytes: image.data.toString("base64") }, token, http);
        const images = (upload.images || {}) as Record<string, { hash?: string }>;
        const hash = String(Object.values(images)[0]?.hash || "");
        if (!hash) throw new Error("Meta did not accept a picture.");
        const creative = await graph("POST", `${act}/adcreatives`, {
          name: `${spec.name} · ${variant.variant} · picture ${n + 1}`,
          object_story_spec: { page_id: page, link_data: { link: spec.link, message: variant.primary_text, name: variant.headline,
            description: variant.description || undefined, image_hash: hash, call_to_action: { type: variant.cta, value: { link: spec.link } } } },
        }, token, http);
        const ad = await graph("POST", `${act}/ads`, {
          name: `${spec.name} · ${variant.variant} · picture ${n + 1}`, adset_id: adsetId, status: "PAUSED",
          creative: { creative_id: String(creative.id) },
        }, token, http);
        ads.push({ variant: variant.variant, image: image.file, image_hash: hash, creative_id: String(creative.id), ad_id: String(ad.id) });
      }
    }
    return { campaign_id: campaignId, adset_id: adsetId, ads, interests: interests.map(i => i.name), account, created_at: new Date().toISOString() };
  } catch (error) {
    if (campaignId) await graph("DELETE", campaignId, {}, token, http).catch(() => undefined);
    throw error;
  }
}

/** Switch the ads, the ad set (with its end date) and the campaign on. Money is spent from now on. */
export async function launch(ids: MetaIds, days: number, http: Fetch = fetch, now = new Date()): Promise<void> {
  const token = setting("META_ADS_TOKEN");
  if (!token) throw new Error("Add the Meta Ads token in Settings first.");
  for (const ad of ids.ads) await graph("POST", ad.ad_id, { status: "ACTIVE" }, token, http);
  const end = new Date(now.getTime() + days * 86_400_000).toISOString();
  await graph("POST", ids.adset_id, { status: "ACTIVE", end_time: end }, token, http);
  await graph("POST", ids.campaign_id, { status: "ACTIVE" }, token, http);
}

/** Stop spending: pause the campaign (its ad set and ads stop with it). */
export async function pause(ids: MetaIds, http: Fetch = fetch): Promise<void> {
  const token = setting("META_ADS_TOKEN");
  if (!token) throw new Error("Add the Meta Ads token in Settings first.");
  await graph("POST", ids.campaign_id, { status: "PAUSED" }, token, http);
}

/** Link to the campaign in Ads Manager. */
export const managerLink = (ids: Pick<MetaIds, "campaign_id" | "account">) =>
  `https://adsmanager.facebook.com/adsmanager/manage/campaigns?act=${ids.account}&selected_campaign_ids=${ids.campaign_id}`;
