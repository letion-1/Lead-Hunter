// What kind of website a business lists: none, a social profile, a dead Google site, a free
// builder address, or a site of its own. No imports, so the hunt can use it too.

export type SiteKind = "none" | "social" | "google_site" | "free_builder" | "own";

/** Pages that are not a website of the business's own (a profile on someone else's platform). */
const SOCIAL: [string, string][] = [
  ["facebook.com", "Facebook"], ["fb.com", "Facebook"], ["fb.me", "Facebook"], ["instagram.com", "Instagram"],
  ["tiktok.com", "TikTok"], ["linktr.ee", "a Linktree page"], ["wa.me", "WhatsApp"], ["whatsapp.com", "WhatsApp"],
  ["linkedin.com", "LinkedIn"], ["xing.com", "XING"], ["yelp.com", "Yelp"], ["yelp.de", "Yelp"], ["tripadvisor.com", "Tripadvisor"],
  ["tripadvisor.de", "Tripadvisor"], ["twitter.com", "X"], ["x.com", "X"], ["youtube.com", "YouTube"], ["pinterest.com", "Pinterest"],
  ["treatwell.de", "a Treatwell listing"], ["treatwell.co.uk", "a Treatwell listing"], ["booksy.com", "a Booksy listing"],
  ["fresha.com", "a Fresha listing"], ["doctolib.de", "a Doctolib listing"], ["jameda.de", "a Jameda listing"],
  ["lieferando.de", "a Lieferando listing"], ["myhammer.de", "a MyHammer listing"], ["das-oertliche.de", "a directory entry"],
  ["gelbeseiten.de", "a directory entry"], ["google.com", "Google"], ["goo.gl", "Google"], ["g.page", "a Google profile"],
];
/** Google Business Profile websites: Google switched these off in 2024, so the link is dead or redirects. */
const GOOGLE_SITES = ["business.site"];
/** Free website builder addresses: the business never bought its own domain. */
const FREE_BUILDERS = [
  "wixsite.com", "jimdosite.com", "jimdofree.com", "jimdo.com", "weebly.com", "webnode.com", "webnode.page", "webnode.de",
  "site123.me", "godaddysites.com", "wordpress.com", "blogspot.com", "carrd.co", "strikingly.com", "mystrikingly.com",
  "squarespace.com", "my.canva.site", "canva.site", "sites.google.com", "ueniweb.com", "one.com", "beepworld.de", "npage.de",
  "homepage-baukasten.de", "wix.com", "webflow.io", "framer.website", "netlify.app", "vercel.app", "github.io",
];

/**
 * Big platforms where many businesses each have a page of their own: brokerage agent pages
 * (kw.com/agent, compass.com/agents/...), portals. The business has no site of its own there,
 * and two agents on the same platform are two businesses, not one.
 */
const PLATFORMS: [string, string][] = [
  ["kw.com", "Keller Williams"], ["kwrealty.com", "Keller Williams"], ["compass.com", "Compass"], ["remax.com", "RE/MAX"], ["remax.de", "RE/MAX"],
  ["coldwellbanker.com", "Coldwell Banker"], ["coldwellbankerhomes.com", "Coldwell Banker"], ["century21.com", "Century 21"], ["century21.de", "Century 21"],
  ["exprealty.com", "eXp Realty"], ["sothebysrealty.com", "Sotheby's"], ["bhhs.com", "Berkshire Hathaway"], ["elliman.com", "Douglas Elliman"],
  ["corcoran.com", "Corcoran"], ["weichert.com", "Weichert"], ["realtor.com", "Realtor.com"], ["zillow.com", "Zillow"], ["homes.com", "Homes.com"],
  ["redfin.com", "Redfin"], ["trulia.com", "Trulia"], ["engelvoelkers.com", "Engel & Völkers"], ["evrealestate.com", "Engel & Völkers"],
  ["immobilienscout24.de", "ImmoScout24"], ["immowelt.de", "Immowelt"], ["lpt.com", "LPT Realty"], ["realbrokerage.com", "Real Broker"],
  ["fathomrealty.com", "Fathom"], ["unitedrealestate.com", "United Real Estate"], ["howardhanna.com", "Howard Hanna"], ["onesothebysrealty.com", "Sotheby's"],
];
/** The platform a business's page is on ("Keller Williams"), or "" for a site of its own. */
export function platformOf(website: string): string {
  const host = hostOf(website);
  return host ? PLATFORMS.find(([domain]) => under(host, domain))?.[1] || "" : "";
}
/** Host plus the first two path parts for platform pages (kw.com/agent/jane), else "". */
export function platformPageKey(website: string): string {
  const host = hostOf(website);
  if (!host || !PLATFORMS.some(([domain]) => under(host, domain))) return "";
  try {
    const parts = new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).pathname.toLowerCase().split("/").filter(Boolean).slice(0, 2);
    return parts.length ? `${host}/${parts.join("/")}` : "";
  } catch {
    return "";
  }
}

const hostOf = (raw: string): string => {
  const value = (raw || "").trim();
  if (!value) return "";
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    return url.hostname.toLowerCase().replace(/^www\./, "").replace(/^m\./, "");
  } catch {
    return "";
  }
};
const under = (host: string, domain: string) => host === domain || host.endsWith("." + domain);

export function siteKind(website: string): { kind: SiteKind; label: string; host: string } {
  const host = hostOf(website);
  if (!host) return { kind: "none", label: "", host: "" };
  const social = SOCIAL.find(([domain]) => under(host, domain));
  if (social) return { kind: "social", label: social[1], host };
  if (GOOGLE_SITES.some(domain => under(host, domain))) return { kind: "google_site", label: "a Google business site", host };
  if (FREE_BUILDERS.some(domain => under(host, domain))) return { kind: "free_builder", label: host, host };
  return { kind: "own", label: host, host };
}

// Big real estate franchises: their offices can't replace the corporate website, so an office or
// company listing ("Coldwell Banker Realty", "RE/MAX Premier") is no website client. Their
// individual agents ("Jane Doe - Keller Williams") are, so those stay.
const FRANCHISES: [RegExp, string][] = [
  [/keller\s*williams|\bkw\s+(realty|luxury|commercial)\b/i, "Keller Williams"], [/coldwell\s*banker/i, "Coldwell Banker"],
  [/\bre\s*\/?\s*max\b/i, "RE/MAX"], [/\bcompass\b/i, "Compass"], [/century\s*21/i, "Century 21"], [/\bexp\s+realty\b/i, "eXp Realty"],
  [/sotheby'?s/i, "Sotheby's"], [/berkshire\s+hathaway/i, "Berkshire Hathaway"], [/douglas\s+elliman/i, "Douglas Elliman"],
  [/\bcorcoran\b/i, "Corcoran"], [/\bweichert\b/i, "Weichert"], [/howard\s+hanna/i, "Howard Hanna"], [/engel\s*(&|und|and)\s*v(ö|oe|o)lkers/i, "Engel & Völkers"],
  [/\bredfin\b/i, "Redfin"], [/realty\s+one\s+group/i, "Realty ONE Group"], [/\bhomesmart\b/i, "HomeSmart"], [/united\s+real\s+estate/i, "United Real Estate"],
  [/fathom\s+realty/i, "Fathom Realty"], [/\blpt\s+realty\b/i, "LPT Realty"], [/better\s+homes\s+(and|&)\s+gardens/i, "Better Homes and Gardens"],
  [/\bera\s+(real\s+estate|[a-z]+\s+realty)\b/i, "ERA"], [/long\s*(&|and)\s*foster/i, "Long & Foster"], [/\bwindermere\b/i, "Windermere"],
  [/john\s+l\.?\s+scott/i, "John L. Scott"], [/william\s+raveis/i, "William Raveis"], [/baird\s*(&|and)\s*warner/i, "Baird & Warner"],
  [/@properties/i, "@properties"], [/von\s+poll/i, "Von Poll"], [/dahler/i, "Dahler"],
];
const GENERIC = /^(the|of|and|&|at|by|in|realty|realtors?|real|estate|immobilien|group|team|office|offices|homes?|properties|property|luxury|premier|elite|premium|select|signature|associates|partners|international|services|brokerage|brokers?|inc|llc|ltd|gmbh|co|company|commercial|residential|metro|north|south|east|west|central|downtown|uptown|road|rd|street|st|avenue|ave|boulevard|blvd|drive|dr|parkway|pkwy|plaza|center|centre|city|county|area|region|\d+|[a-z]{2})$/i;
const AGENT_PAGE = /\/(agent|agents|realtor|realtors|associate|associates|profile|profiles|bio|people|person|team-member|makler|berater)(\/|$|-)/i;

/** The franchise brand when this is one of its office or company listings (not one of its agents), else "". */
export function franchiseOffice(name: string, website = "", city = ""): string {
  const brand = FRANCHISES.find(([pattern]) => pattern.test(name || ""))?.[1] || "";
  if (!brand) return "";
  try {
    if (website && AGENT_PAGE.test(new URL(/^https?:\/\//i.test(website) ? website : `https://${website}`).pathname)) return "";
  } catch { /* not a link: go by the name */ }
  // A part of the name that is neither the brand nor a place or generic word is a person's name: an agent.
  const place = new Set((city || "").toLowerCase().split(/[^\p{L}\d]+/u).filter(Boolean));
  const segments = name.split(/\s+[-–—|·:]\s+|\s*\|\s*|,\s+|\s+at\s+|\s+with\s+|\s+@\s+|\s*\(\s*|\s*\)\s*/i).map(s => s.trim()).filter(Boolean);
  const personal = segments.some(segment => {
    // Inside the brand's own part, only words before the brand count ("Jane Doe Keller Williams").
    const hit = FRANCHISES.map(([pattern]) => pattern.exec(segment)).find(Boolean);
    if (hit) segment = segment.slice(0, hit.index);
    const words = segment.replace(/[^\p{L}\d'&.\s-]/gu, " ").split(/\s+/).filter(Boolean);
    return words.some(word => !GENERIC.test(word.replace(/\.$/, "")) && !place.has(word.toLowerCase()));
  });
  return personal ? "" : brand;
}
