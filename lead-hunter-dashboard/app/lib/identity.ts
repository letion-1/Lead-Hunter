// Normalised identity keys used for duplicate detection.
// Kept in step with lead_db.py (domain_key, phone_key, normalize_name).
import { platformPageKey } from "./site-kind";

const SHARED_HOSTS = [
  "mobile.de", "home.mobile.de", "facebook.com", "instagram.com",
  "google.com", "maps.google.com", "linktr.ee",
];

export function normalizeName(value: string): string {
  return (value || "").normalize("NFKD").replace(/\p{Mn}/gu, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
}

export function phoneKey(value: string): string {
  let digits = (value || "").replace(/\D/g, "");
  if (digits.startsWith("0049")) digits = digits.slice(2);
  if (digits.startsWith("490")) digits = "49" + digits.slice(3); // "+49 (0)211 ..." with the trunk zero
  else if (digits.startsWith("0") && digits.length >= 9) digits = "49" + digits.slice(1);
  return digits.length >= 9 ? digits : "";
}

export function domainKey(value: string): string {
  try {
    const url = new URL((value || "").trim());
    if (!["https:", "http:"].includes(url.protocol)) return "";
    const host = url.hostname.toLowerCase().replace(/^www\./, "");
    if (SHARED_HOSTS.some(item => host === item || host.endsWith("." + item))) return "";
    // Agents on one brokerage (kw.com, compass.com...) are different businesses: key on their own page.
    const platform = platformPageKey(url.toString());
    if (platform) return platform;
    if (platformPageKey(`https://${host}/x/y`)) return "";
    return host;
  } catch {
    return "";
  }
}

// Legal forms and filler words that do not tell two businesses apart
// ("Autohaus Müller GmbH & Co. KG" and "Autohaus Müller" are the same business).
const LEGAL_WORDS = new Set([
  "gmbh", "mbh", "ug", "haftungsbeschrankt", "ag", "kg", "ohg", "gbr", "ek", "e", "k", "eg", "ev", "v",
  "co", "und", "and", "ltd", "llc", "inc", "sa", "sarl", "bv", "nv", "srl", "the", "inh", "inhaber",
]);

/** A business name for comparison: lower case, no accents, without legal forms such as GmbH or & Co. KG. */
export function companyKey(value: string): string {
  const words = normalizeName(value).split(" ").filter(word => word && !LEGAL_WORDS.has(word));
  return words.join(" ");
}
