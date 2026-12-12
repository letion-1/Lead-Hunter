// Where the Google Maps scraper (gosom/google-maps-scraper) lives, and how to search with it.
import { existsSync } from "node:fs";
import path from "node:path";
import { rootDir as root } from "./db";

const CANDIDATES = ["google-maps-scraper-diagnostic.exe", "google-maps-scraper.exe", "google-maps-scraper"];

/** The scraper binary: GOOGLE_MAPS_SCRAPER if set, otherwise a known name in the repo root. */
export function scraperPath(): string | null {
  const configured = process.env.GOOGLE_MAPS_SCRAPER?.trim();
  if (configured) return existsSync(configured) ? configured : null;
  for (const name of CANDIDATES) {
    const file = path.join(root, name);
    if (existsSync(file)) return file;
  }
  return null;
}

// Google answers in the language of the market, which gives better local results.
const LANGUAGES: [RegExp, string][] = [
  [/germany|deutschland|austria|österreich|osterreich|switzerland|schweiz|liechtenstein/i, "de"],
  [/france|frankreich|belgium|belgien|belgique|luxembourg|luxemburg|monaco/i, "fr"],
  [/netherlands|niederlande|nederland|holland/i, "nl"],
  [/spain|spanien|españa|espana|mexico|méxico|argentina|colombia|chile|peru/i, "es"],
  [/italy|italien|italia|san marino/i, "it"],
  [/portugal|brazil|brasil|brasilien/i, "pt"],
  [/poland|polen|polska/i, "pl"],
  [/czech|tschechien|česko|cesko/i, "cs"],
  [/denmark|dänemark|danmark/i, "da"],
  [/sweden|schweden|sverige/i, "sv"],
  [/norway|norwegen|norge/i, "no"],
  [/finland|finnland|suomi/i, "fi"],
  [/turkey|türkei|turkiye|türkiye/i, "tr"],
  [/greece|griechenland|hellas/i, "el"],
  [/hungary|ungarn|magyarország/i, "hu"],
  [/romania|rumänien|românia/i, "ro"],
];

export function searchLanguage(country: string): string {
  return LANGUAGES.find(([pattern]) => pattern.test(country))?.[1] || "en";
}

// Google is blocked in mainland China, so businesses there rarely list themselves on Google Maps.
const MAINLAND_CHINA = /^(china|people'?s republic of china|prc|mainland china|中国|volksrepublik china)$/i;

export function mapsWeakIn(country: string): boolean {
  return MAINLAND_CHINA.test(country.trim());
}

/** Plain words for a search where Google Maps found nothing. */
export function noResultsMessage(industry: string, city: string, country: string): string {
  return `Google Maps found no businesses for "${industry}" in ${city}.` + (mapsWeakIn(country)
    ? " Google Maps has very few business listings in mainland China, because Google is blocked there. Try Hong Kong, Taiwan or Singapore instead."
    : " Try a more common wording (for example \"marketing agency\" instead of a long description) or another city.");
}

/** Allowed lead targets per run. */
export const TARGETS = [10, 20, 30, 50, 100] as const;
