// Which found email addresses are worth using. Website scans also pick up addresses that
// belong to the website's software (bug reports, form services, page builders) or are
// placeholders. Those are dropped. An address on the business's own web domain counts as
// verified: found on its website, matching its web address (mailbox delivery is not tested).
// Shared by the server and the Prospects page, so it has no server-only imports.

const JUNK_LOCAL = /^(?:bugs?|bugreport|bug-report|noreply|no-reply|donotreply|do-not-reply|mailer-daemon|postmaster|abuse|hostmaster|webmaster|example|test|user|username|name|email|e-mail|your|yourname|youremail|you|firstname|first\.last|john\.?doe|jane\.?doe|max\.?mustermann|sentry|wordpress|admin@admin)$/i;
const JUNK_DOMAINS = [
  "example.com", "example.org", "example.net", "example.de", "domain.com", "yourdomain.com", "your-domain.com", "email.com", "mail.com",
  "test.com", "mysite.com", "website.com", "company.com", "sentry.io", "wixpress.com", "wix.com", "moatable.com", "squarespace.com",
  "wordpress.com", "wordpress.org", "godaddy.com", "w3.org", "schema.org", "jquery.com", "cloudflare.com", "googleapis.com",
  "google.com", "gstatic.com", "facebook.com", "instagram.com", "sentry-next.wixpress.com", "placeholder.com", "musterfirma.de",
  "mustermann.de", "beispiel.de", "localhost",
];

const EMAIL = /[A-Z0-9][A-Z0-9._%+\-]*@[A-Z0-9.\-]+\.[A-Z]{2,24}/gi;

const host = (value: string) => {
  try { return new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`).hostname.toLowerCase().replace(/^www\./, ""); }
  catch { return ""; }
};

/** Every address in a text such as "a@b.de; c@d.de", lower case, without repeats. */
export function emailsIn(text: string | undefined): string[] {
  return [...new Set((text || "").match(EMAIL)?.map(e => e.toLowerCase().replace(/[.,;:]+$/, "")) || [])];
}

export function isJunkEmail(email: string): boolean {
  const [local = "", domain = ""] = email.toLowerCase().split("@");
  if (!local || !domain) return true;
  if (/\.(?:png|jpe?g|gif|svg|webp|css|js|woff2?)$/.test(domain)) return true;
  if (/^[0-9a-f]{20,}$/.test(local)) return true; // tracking ids, e.g. Sentry keys
  if (JUNK_LOCAL.test(local)) return true;
  return JUNK_DOMAINS.some(junk => domain === junk || domain.endsWith("." + junk));
}

/** The address is on the business's own web domain (or a subdomain of it). */
export function matchesWebsite(email: string, website: string | undefined): boolean {
  const site = host(website || "");
  const domain = (email.split("@")[1] || "").toLowerCase();
  if (!site || !domain) return false;
  return domain === site || domain.endsWith("." + site) || site.endsWith("." + domain);
}

/** Usable addresses for a business, best first: on its own domain first, then generic inboxes. */
export function usableEmails(text: string | undefined, website: string | undefined): string[] {
  return emailsIn(text).filter(email => !isJunkEmail(email))
    .sort((a, b) => Number(matchesWebsite(b, website)) - Number(matchesWebsite(a, website)));
}
