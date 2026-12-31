// Websites service, Phase 1: which local businesses need a new website most.
//
// A separate service from AI video: nothing here changes Top opportunities, the AI video
// outreach lock or any email. It only reads what Lead Hunter already knows about each
// business (its listed website, the website research signals, its Google reviews) plus an
// optional phone speed check, and turns that into a plain "needs a website" score with the
// reasons, and a "can they pay?" hint. Nothing contacts the business.
import { database, now } from "./db";
import { allDemos } from "./demo-site";
import { isFranchiseOffice, requestedMarket } from "./hunt";
import { setting } from "./settings";
import { platformOf, siteKind, type SiteKind } from "./site-kind";

export { siteKind, type SiteKind };

type Fetch = typeof fetch;

// ------------------------------------------------------------------ the score

export type Signal = { id: string; present: boolean; detail?: string; url?: string };
export type ResearchFacts = { evidence_status?: string; signals?: Signal[]; updated_at?: string; website?: string };
export type SpeedCheck = {
  method: "pagespeed" | "basic"; status: "ok" | "failed"; mobile_score: number | null; load_seconds: number | null;
  detail: string; checked_at: string; website: string;
};
export type Problem = { id: string; label: string; points: number };
export type PayHint = { level: "likely" | "maybe" | "unsure"; reason: string };
export type Need = {
  /** 0-100, higher = needs a new website more. null = not checked yet (it has a website we have not read). */
  score: number | null;
  level: "high" | "medium" | "low" | "unknown";
  kind: SiteKind;
  problems: Problem[];
  /** One plain sentence for the list. */
  summary: string;
  pay: PayHint;
  /** What to do to learn more, if anything. */
  next: "" | "research" | "speed";
};

const TRANSIENT = new Set(["ReadTimeout", "ConnectTimeout", "ConnectionError", "ChunkedEncodingError", "Timeout"]);
const BLOCKED = new Set(["http_403", "http_429", "robots_disallowed"]);
const OWN_SITE_CAP = 85;

/** "Latest copyright year on the site: 2016" -> 2016 */
const yearIn = (detail = "") => Number(detail.match(/((?:19|20)\d{2})/)?.[1]) || 0;

export function speedProblem(speed: SpeedCheck | null): Problem | null {
  if (!speed || speed.status !== "ok") return null;
  const seconds = speed.load_seconds ?? 0;
  const shown = seconds ? `${seconds.toFixed(1)} s` : "";
  if (speed.method === "pagespeed") {
    const score = speed.mobile_score ?? 100;
    if (score < 30) return { id: "slow_phone", label: `Very slow on phones${shown ? ` (${shown} to show)` : ""}`, points: 30 };
    if (score < 50) return { id: "slow_phone", label: `Slow on phones${shown ? ` (${shown} to show)` : ""}`, points: 20 };
    if (score < 70) return { id: "slow_phone", label: `A bit slow on phones${shown ? ` (${shown})` : ""}`, points: 8 };
    return null;
  }
  if (seconds >= 6) return { id: "slow_load", label: `Slow to load (${shown})`, points: 20 };
  if (seconds >= 3.5) return { id: "slow_load", label: `Takes a while to load (${shown})`, points: 10 };
  return null;
}

// Trades that usually have money for marketing (English and German Maps categories).
const PREMIUM = /dentist|zahnarzt|kieferorth|orthodont|lawyer|attorney|anwalt|rechtsanwalt|notar|steuerberater|accountant|tax advis|architect|architekt|real estate|immobil|makler|realtor|clinic|klinik|praxis|surgeon|chirurg|aesthetic|ästhetik|kosmetik.*institut|hotel|autohaus|car dealer|dealership|immobilien|versicherung|insurance|finanz|financial|private school|privatschule|pool|solar|roof|dach|bauunternehmen|construction|kitchen|küchen|interior|innenarch/i;

export function payHint(reviewCount: string, rating: string, category: string): PayHint {
  const reviews = Number(String(reviewCount || "").replace(/[^\d]/g, "")) || 0;
  const stars = Number(String(rating || "").replace(",", ".")) || 0;
  const premium = PREMIUM.test(category || "");
  let level: PayHint["level"] = reviews >= 100 ? "likely" : reviews >= 25 ? "maybe" : "unsure";
  const parts = [reviews ? `${reviews} Google review${reviews === 1 ? "" : "s"}` : "No Google reviews yet"];
  if (premium) {
    level = level === "unsure" ? "maybe" : "likely";
    parts.push("a trade that usually pays for marketing");
  }
  if (stars && stars < 3.5 && reviews >= 10) parts.push(`rating only ${stars.toFixed(1)}`);
  const lead = level === "likely" ? "Busy business" : level === "maybe" ? "Some customers" : "Small or new";
  return { level, reason: `${lead}: ${parts.join(", ")}` };
}

const levelOf = (score: number | null): Need["level"] => score === null ? "unknown" : score >= 70 ? "high" : score >= 40 ? "medium" : "low";

/** How much this business needs a (new) website, and why. Pure: easy to test. */
export function websiteNeed(lead: { website?: string; review_count?: string; review_rating?: string; category?: string },
  research: ResearchFacts | null, speed: SpeedCheck | null): Need {
  const site = siteKind(lead.website || "");
  const pay = payHint(lead.review_count || "", lead.review_rating || "", lead.category || "");
  const done = (score: number | null, problems: Problem[], summary: string, next: Need["next"] = ""): Need =>
    ({ score, level: levelOf(score), kind: site.kind, problems, summary, pay, next });

  if (site.kind === "none") return done(95, [{ id: "no_website", label: "No website", points: 95 }], "Has no website at all.");
  if (site.kind === "social") return done(90, [{ id: "social_only", label: `Only ${site.label}`, points: 90 }],
    `Has no website of its own, only ${site.label}.`);
  if (site.kind === "google_site") return done(88, [{ id: "google_site", label: "Dead Google business site", points: 88 }],
    "Its website was a free Google business site, which Google switched off in 2024.");

  const problems: Problem[] = [];
  // A page on a brokerage or portal (kw.com/agent/jane): no website of their own, a strong reason to write.
  const platform = platformOf(lead.website || "");
  if (platform) return done(80, [{ id: "platform_page", label: `Only a page on ${platform}'s site`, points: 80 }],
    `Has no website of its own, only a profile page on ${platform}'s site.`);
  if (site.kind === "free_builder") problems.push({ id: "free_builder", label: `Free builder address (${site.host})`, points: 45 });

  const status = research?.evidence_status || "";
  const signals = new Map((research?.signals || []).filter(s => s.present).map(s => [s.id, s]));
  const slow = speedProblem(speed);
  if (!research && !slow && !problems.length) return done(null, [], "Has a website we have not checked yet.", "research");

  if (research && status !== "read") {
    if (signals.has("ssl_error") || status === "SSLError") problems.push({ id: "ssl_error", label: "Shows a security warning", points: 65 });
    else if (BLOCKED.has(status)) {
      // The site turned our reader away: that says nothing about how it looks.
      if (!slow && !problems.length) return done(null, [], "Its website blocks automatic checks. Open it yourself to judge.", speed ? "" : "speed");
    } else if (TRANSIENT.has(status) && /Timeout/.test(status)) problems.push({ id: "timeout", label: "Website timed out", points: 50 });
    else problems.push({ id: "broken", label: "Website doesn't open", points: 70 });
  }
  if (signals.has("not_mobile_friendly")) problems.push({ id: "not_mobile", label: "Not made for phones", points: 30 });
  if (signals.has("outdated_site")) {
    const year = yearIn(signals.get("outdated_site")?.detail);
    problems.push({ id: "outdated", label: year ? `Last updated ${year}` : "Looks out of date", points: 25 });
  }
  if (signals.has("no_https")) problems.push({ id: "no_https", label: "Not secure (no https)", points: 20 });
  if (signals.has("thin_content")) problems.push({ id: "thin", label: "Very little on it", points: 15 });
  if (signals.has("legacy_builder")) problems.push({ id: "old_builder", label: "Old website builder", points: 10 });
  if (status === "read" && !signals.has("contact_form") && research?.signals?.some(s => s.id === "contact_form")) {
    problems.push({ id: "no_form", label: "No contact form", points: 5 });
  }
  if (slow) problems.push(slow);

  problems.sort((a, b) => b.points - a.points);
  const score = Math.min(OWN_SITE_CAP, problems.reduce((sum, p) => sum + p.points, 0));
  const next: Need["next"] = !research ? "research" : !speed && status === "read" ? "speed" : "";
  const summary = !problems.length ? "Its website looks fine on the checks we ran."
    : `Has a website, but: ${problems.slice(0, 3).map(p => p.label.charAt(0).toLowerCase() + p.label.slice(1)).join(", ")}.`;
  return done(score, problems, summary, next);
}

// ------------------------------------------------------------------ the list

export type WebsiteLead = {
  /** A big franchise's office: here only because you made a demo for it, so the page shows it in a search and not in the lists. */
  franchise: boolean;
  lead_number: string; company: string; website: string; phone: string; email: string; category: string; address: string;
  google_maps: string; review_count: string; review_rating: string; created_at: string; discovery_job_id: string;
  contacted: boolean; reached: boolean; need: Need; speed: SpeedCheck | null; researched_at: string;
  demo: { slug: string; status: "DRAFT" | "APPROVED"; source: "ai" | "template"; views: number; last_viewed_at: string; updated_at: string; hero: "video" | "ai" | "stock" | "none"; hero_issue: string; logo: boolean | null } | null;
};

const parse = <T>(text: unknown): T | null => { try { return JSON.parse(String(text)) as T; } catch { return null; } };

export async function readSpeedChecks(): Promise<Record<string, SpeedCheck>> {
  const out: Record<string, SpeedCheck> = {};
  for (const row of await database().all<SpeedCheck & { lead_number: string }>("SELECT * FROM website_checks")) {
    out[row.lead_number] = { method: row.method, status: row.status, mobile_score: row.mobile_score === null ? null : Number(row.mobile_score),
      load_seconds: row.load_seconds === null ? null : Number(row.load_seconds), detail: row.detail, checked_at: row.checked_at, website: row.website };
  }
  return out;
}

/** Every business that is not rejected, with its "needs a website" score, best first. */
export async function websiteLeads(): Promise<WebsiteLead[]> {
  const db = database();
  const [rows, research, speeds, contacted, demos, deals] = await Promise.all([
    db.all<Record<string, string>>(
      "SELECT p.lead_number, p.company, p.website, p.phone, p.email, p.category, p.address, p.google_maps, p.review_count, " +
      "p.review_rating, p.created_at, p.discovery_job_id FROM prospects p LEFT JOIN reviews r ON r.lead_number = p.lead_number " +
      "WHERE r.decision IS NULL OR r.decision <> 'REJECTED'"),
    db.all<{ lead_number: string; data: string; updated_at: string }>("SELECT lead_number, data, updated_at FROM research_results"),
    readSpeedChecks(),
    db.all<{ lead_number: string }>("SELECT DISTINCT lead_number FROM send_log WHERE mode = 'live' AND status = 'sent'"),
    allDemos(),
    // Reached another way: you set a deal stage, e.g. "I reached them" after a call.
    db.all<{ lead_number: string }>("SELECT lead_number FROM deals"),
  ]);
  const facts = new Map(research.map(r => {
    const data = parse<ResearchFacts>(r.data);
    // Keep only what the score needs (the stored research also holds page text).
    return [r.lead_number, data ? { evidence_status: data.evidence_status, signals: data.signals, updated_at: r.updated_at, website: data.website } : null] as const;
  }));
  const sent = new Set(contacted.map(r => r.lead_number));
  const reached = new Set(deals.map(r => r.lead_number));
  // Offices of big real estate franchises can't replace the corporate website: left out (unless you already emailed them
  // or made a demo for one from Prospects or Outreach).
  const leads = rows.map(row => ({ row, franchise: !sent.has(row.lead_number) && isFranchiseOffice(row, row.address || "") }))
    .filter(({ row, franchise }) => !franchise || demos[row.lead_number]).map(({ row, franchise }) => {
    const stored = facts.get(row.lead_number) ?? null;
    // Research of an older address does not count (the business changed its website since).
    const fact = stored && (stored.website === undefined || (stored.website || "") === (row.website || "")) ? stored : null;
    // A speed check of an address the business no longer lists does not count.
    const speed = speeds[row.lead_number] && speeds[row.lead_number].website === (row.website || "") ? speeds[row.lead_number] : null;
    return {
      franchise, lead_number: row.lead_number, company: row.company, website: row.website || "", phone: row.phone || "", email: row.email || "",
      category: row.category || "", address: row.address || "", google_maps: row.google_maps || "", review_count: row.review_count || "",
      review_rating: row.review_rating || "", created_at: row.created_at || "", discovery_job_id: row.discovery_job_id || "",
      contacted: sent.has(row.lead_number), reached: reached.has(row.lead_number), need: websiteNeed(row, fact, speed), speed, researched_at: fact?.updated_at || "",
      demo: demos[row.lead_number] ? (({ slug, status, source, views, last_viewed_at, updated_at, hero, hero_issue, logo }) => ({ slug, status, source, views, last_viewed_at, updated_at, hero, hero_issue, logo }))(demos[row.lead_number]) : null,
    };
  });
  const pay = { likely: 2, maybe: 1, unsure: 0 };
  return leads.sort((a, b) => (b.need.score ?? -1) - (a.need.score ?? -1) || pay[b.need.pay.level] - pay[a.need.pay.level]
    || (Number(b.review_count) || 0) - (Number(a.review_count) || 0) || a.company.localeCompare(b.company));
}

// ------------------------------------------------------------------ phone speed check

/** Only public web addresses: no IP numbers, no local names, no logins in the address. */
export function checkableUrl(raw: string): string {
  const value = (raw || "").trim();
  if (!value) return "";
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.port) return "";
    const host = url.hostname.toLowerCase();
    if (!host.includes(".") || /^[\d.]+$/.test(host) || host.includes(":") || /(^|\.)(localhost|local|internal|lan|home)$/.test(host)) return "";
    url.hash = "";
    return url.toString();
  } catch {
    return "";
  }
}

const PAGESPEED = "https://www.googleapis.com/pagespeedonline/v5/runPagespeed";

/** Google PageSpeed Insights, phone view: score 0-100 and when the main content shows. */
export async function pageSpeed(url: string, key: string, get: Fetch = fetch): Promise<Omit<SpeedCheck, "checked_at" | "website">> {
  const query = new URLSearchParams({ url, strategy: "mobile", category: "performance", key });
  const response = await get(`${PAGESPEED}?${query}`, { signal: AbortSignal.timeout(55_000) });
  const json = await response.json().catch(() => ({})) as {
    error?: { message?: string; code?: number };
    lighthouseResult?: { categories?: { performance?: { score?: number | null } }; audits?: Record<string, { numericValue?: number }>; runtimeError?: { message?: string } };
  };
  if (!response.ok || json.error) {
    const message = json.error?.message || `PageSpeed answered ${response.status}`;
    if (response.status === 400 && /API key/i.test(message)) throw new Error("The Google PageSpeed key was refused. Check it in Settings.");
    if (response.status === 429) throw new Error("Google PageSpeed's daily limit is used up. Try again tomorrow.");
    return { method: "pagespeed", status: "failed", mobile_score: null, load_seconds: null, detail: message.slice(0, 200) };
  }
  const score = json.lighthouseResult?.categories?.performance?.score;
  const lcp = json.lighthouseResult?.audits?.["largest-contentful-paint"]?.numericValue;
  if (typeof score !== "number") {
    return { method: "pagespeed", status: "failed", mobile_score: null, load_seconds: null,
      detail: (json.lighthouseResult?.runtimeError?.message || "PageSpeed could not load the page").slice(0, 200) };
  }
  return { method: "pagespeed", status: "ok", mobile_score: Math.round(score * 100),
    load_seconds: typeof lcp === "number" ? Math.round(lcp / 100) / 10 : null, detail: "" };
}

/** Without a PageSpeed key: time how long the homepage takes to arrive (a rough check, not a phone test). */
export async function basicSpeed(url: string, get: Fetch = fetch): Promise<Omit<SpeedCheck, "checked_at" | "website">> {
  const started = Date.now();
  let current = url;
  try {
    for (let hop = 0; hop < 4; hop++) {
      const response = await get(current, { redirect: "manual", signal: AbortSignal.timeout(20_000),
        headers: { "User-Agent": "Mozilla/5.0 (Linux; Android 14) LeadHunterSpeedCheck/1.0" } });
      if ([301, 302, 303, 307, 308].includes(response.status)) {
        const next = checkableUrl(new URL(response.headers.get("location") || "", current).toString());
        if (!next) break;
        current = next;
        continue;
      }
      const body = await response.arrayBuffer();
      const seconds = Math.round((Date.now() - started) / 100) / 10;
      if (response.status >= 400) return { method: "basic", status: "failed", mobile_score: null, load_seconds: null, detail: `The site answered ${response.status}` };
      return { method: "basic", status: "ok", mobile_score: null, load_seconds: seconds, detail: `${Math.round(body.byteLength / 1024)} KB homepage` };
    }
    return { method: "basic", status: "failed", mobile_score: null, load_seconds: null, detail: "Too many redirects" };
  } catch (error) {
    const timeout = error instanceof Error && /timeout|abort/i.test(error.name + error.message);
    return { method: "basic", status: timeout ? "ok" : "failed", mobile_score: null, load_seconds: timeout ? 20 : null,
      detail: timeout ? "Did not finish loading within 20 seconds" : "The site could not be reached" };
  }
}

export const speedKeySet = () => Boolean(setting("PAGESPEED_API_KEY"));

/** Check one business's website and save the result. */
export async function checkSpeed(leadNumber: string, get: Fetch = fetch): Promise<SpeedCheck> {
  const db = database();
  const row = await db.get<{ website: string }>("SELECT website FROM prospects WHERE lead_number = ?", [leadNumber]);
  if (!row) throw new Error("This business is no longer in your list.");
  const site = siteKind(row.website);
  const url = site.kind === "own" || site.kind === "free_builder" ? checkableUrl(row.website) : "";
  if (!url) throw new Error("This business has no website of its own to check.");
  const key = setting("PAGESPEED_API_KEY") || "";
  const result = key ? await pageSpeed(url, key, get) : await basicSpeed(url, get);
  const check: SpeedCheck = { ...result, website: row.website, checked_at: now() };
  await db.run("DELETE FROM website_checks WHERE lead_number = ?", [leadNumber]);
  await db.run("INSERT INTO website_checks (lead_number, website, method, status, mobile_score, load_seconds, detail, checked_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [leadNumber, check.website, check.method, check.status, check.mobile_score, check.load_seconds, check.detail, check.checked_at]);
  return check;
}

// ------------------------------------------------------------------ searching for new businesses

/** Kinds of local businesses that often have no website or a weak one (German and English Maps words). */
export const SUGGESTED_TRADES = {
  // Same order in both lists: each German word matches the English one at the same place.
  de: ["Immobilienmakler", "Hausverwaltung", "Friseur", "Kosmetikstudio", "Nagelstudio", "Barbershop", "Maler", "Elektriker", "Dachdecker", "Klempner", "Fliesenleger",
    "Autowerkstatt", "Restaurant", "Umzugsunternehmen", "Reinigungsfirma", "Gartenbau"],
  en: ["real estate agent", "property management", "hair salon", "beauty salon", "nail salon", "barber", "painter", "electrician", "roofer", "plumber", "tile contractor",
    "auto repair", "restaurant", "moving company", "cleaning service", "landscaper"],
};

type Place = { city: string; country: string };

/** Up to 6 searches: every trade in every place, taken in turns so each trade and each place gets a share. */
export function searchPairs(trades: string[], places: Place[], max = 6): ({ industry: string } & Place)[] {
  const pairs: ({ industry: string } & Place)[] = [];
  // Kind 1 in place 1, kind 2 in place 1, ..., then the same kinds in place 2, and so on.
  for (let round = 0; pairs.length < max && round < trades.length * places.length; round++) {
    pairs.push({ industry: trades[round % trades.length], ...places[Math.floor(round / trades.length) % places.length] });
  }
  return pairs;
}

const unique = (list: string[]) => {
  const seen = new Set<string>();
  return list.map(t => t.replace(/\s+/g, " ").trim()).filter(t => t && !seen.has(t.toLowerCase()) && seen.add(t.toLowerCase()));
};

const GERMAN_SPEAKING = /^(germany|austria|switzerland)$/i;
/** A suggested trade in the words people use on Google Maps in that country (Friseur <-> hair salon). */
export function tradeFor(trade: string, country: string): string {
  const german = GERMAN_SPEAKING.test(country.trim());
  const from = german ? SUGGESTED_TRADES.en : SUGGESTED_TRADES.de;
  const to = german ? SUGGESTED_TRADES.de : SUGGESTED_TRADES.en;
  const index = from.findIndex(t => t.toLowerCase() === trade.toLowerCase());
  return index >= 0 ? to[index] : trade;
}

/** The biggest cities of each country, taken in turns (Berlin, London, Hamburg, Manchester...). */
function biggestCities(countries: string[], wanted: number): Place[] {
  const lists = countries.map(country => (requestedMarket(country)?.cities || []).map(city => ({ city, country })));
  const places: Place[] = [];
  for (let i = 0; places.length < wanted && lists.some(list => i < list.length); i++) {
    for (const list of lists) if (list[i] && places.length < wanted) places.push(list[i]);
  }
  return places;
}

/** A US state or German state typed as a city: its biggest cities instead (Maps searches a city). */
const REGIONS: Record<string, { country: string; cities: string[] }> = Object.fromEntries([
  ...Object.entries({
    alabama: "Birmingham, Montgomery, Huntsville", alaska: "Anchorage, Fairbanks, Juneau", arizona: "Phoenix, Tucson, Scottsdale",
    arkansas: "Little Rock, Fayetteville, Fort Smith", california: "Los Angeles, San Diego, San Francisco", colorado: "Denver, Colorado Springs, Aurora",
    connecticut: "Bridgeport, New Haven, Hartford", delaware: "Wilmington, Dover, Newark", florida: "Miami, Tampa, Orlando",
    georgia: "Atlanta, Savannah, Augusta", hawaii: "Honolulu, Hilo, Kailua", idaho: "Boise, Meridian, Nampa", illinois: "Chicago, Naperville, Aurora",
    indiana: "Indianapolis, Fort Wayne, Evansville", iowa: "Des Moines, Cedar Rapids, Davenport", kansas: "Wichita, Overland Park, Kansas City",
    kentucky: "Louisville, Lexington, Bowling Green", louisiana: "New Orleans, Baton Rouge, Shreveport", maine: "Portland, Lewiston, Bangor",
    maryland: "Baltimore, Columbia, Annapolis", massachusetts: "Boston, Worcester, Springfield", michigan: "Detroit, Grand Rapids, Ann Arbor",
    minnesota: "Minneapolis, Saint Paul, Rochester", mississippi: "Jackson, Gulfport, Southaven", missouri: "Kansas City, St. Louis, Springfield",
    montana: "Billings, Missoula, Bozeman", nebraska: "Omaha, Lincoln, Bellevue", nevada: "Las Vegas, Henderson, Reno",
    "new hampshire": "Manchester, Nashua, Concord", "new jersey": "Newark, Jersey City, Paterson", "new mexico": "Albuquerque, Las Cruces, Santa Fe",
    "new york state": "New York, Buffalo, Rochester", "north carolina": "Charlotte, Raleigh, Greensboro", "north dakota": "Fargo, Bismarck, Grand Forks",
    ohio: "Columbus, Cleveland, Cincinnati", oklahoma: "Oklahoma City, Tulsa, Norman", oregon: "Portland, Eugene, Salem",
    pennsylvania: "Philadelphia, Pittsburgh, Allentown", "rhode island": "Providence, Warwick, Cranston", "south carolina": "Charleston, Columbia, Greenville",
    "south dakota": "Sioux Falls, Rapid City, Aberdeen", tennessee: "Nashville, Memphis, Knoxville", texas: "Houston, Dallas, Austin",
    utah: "Salt Lake City, Provo, St. George", vermont: "Burlington, Montpelier, Rutland", virginia: "Virginia Beach, Richmond, Arlington",
    "west virginia": "Charleston, Huntington, Morgantown", wisconsin: "Milwaukee, Madison, Green Bay", wyoming: "Cheyenne, Casper, Jackson",
  }).map(([state, cities]) => [state, { country: "United States", cities: cities.split(", ") }]),
  ...Object.entries({
    nrw: "Köln, Düsseldorf, Dortmund", "nordrhein-westfalen": "Köln, Düsseldorf, Dortmund", bayern: "München, Nürnberg, Augsburg", bavaria: "München, Nürnberg, Augsburg",
    "baden-württemberg": "Stuttgart, Karlsruhe, Mannheim", hessen: "Frankfurt am Main, Wiesbaden, Kassel", niedersachsen: "Hannover, Braunschweig, Osnabrück",
    sachsen: "Leipzig, Dresden, Chemnitz", "rheinland-pfalz": "Mainz, Ludwigshafen, Koblenz", "schleswig-holstein": "Kiel, Lübeck, Flensburg",
  }).map(([state, cities]) => [state, { country: "Germany", cities: cities.split(", ") }]),
]);
/** "Texas" -> Houston, Dallas, Austin (United States); anything else stays as typed. */
export function expandRegion(typed: string, country: string): Place[] {
  const key = typed.trim().toLowerCase().replace(/\s+/g, " ").replace(/,? (usa|us|united states)$/, "");
  const region = REGIONS[key]; // "New York" stays the city; "New York State" means the state
  return region ? region.cities.map(city => ({ city, country: region.country })) : [{ city: typed, country }];
}

/**
 * The hunt plan the Websites page starts. One country: the cities typed (comma separated) or, with none,
 * its biggest cities. Several countries: the biggest cities of each, in turns. Suggested trades are put
 * into each country's language. At most 6 searches, no email filter by default.
 */
export function websitesPlan(input: { trades: string[]; city: string; country?: string; countries?: string[]; perSearch: number; emailOnly: boolean; ownSiteOnly?: boolean }) {
  const trades = unique(input.trades).slice(0, 6);
  const countries = unique(input.countries?.length ? input.countries : [input.country || "Germany"]).slice(0, 4);
  const typed = countries.length === 1 ? unique(input.city.split(/[,;]/)).slice(0, 6) : [];
  const places: Place[] = typed.length ? typed.flatMap(city => expandRegion(city, countries[0])).slice(0, 6)
    : biggestCities(countries, Math.max(2 * countries.length, Math.ceil(6 / Math.max(1, trades.length))));
  const pairs = searchPairs(trades, places).map(p => ({ ...p, industry: tradeFor(p.industry, p.country) }));
  const where = typed.length ? places.map(p => p.city).join(", ")
    : `the biggest cities in ${countries.join(", ")} (${[...new Set(pairs.map(p => p.city))].join(", ")})`;
  return {
    question: `Businesses that need a website: ${trades.join(", ")} in ${where}`.slice(0, 400),
    summary: `Looking for ${trades.join(", ")} in ${where} and checking who has no website or a weak one.`.slice(0, 600),
    service: "web_development", perSearch: input.perSearch, source: "starter", purpose: "websites",
    // Businesses without a website rarely show an email, so they are kept unless the person asks otherwise.
    emailOnly: input.emailOnly || Boolean(input.ownSiteOnly),
    // "Has a website and an email": the best ones to email, since their old site gives the reason to write.
    ...(input.ownSiteOnly ? { ownSiteOnly: true } : {}),
    searches: pairs.map(p => ({ ...p, why: "Checking who needs a new website." })),
  };
}
