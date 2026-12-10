// Normalised identity keys used for duplicate detection.
// Kept in step with lead_db.py (domain_key, phone_key, normalize_name).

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
    return host;
  } catch {
    return "";
  }
}
