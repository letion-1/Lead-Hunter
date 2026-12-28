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
