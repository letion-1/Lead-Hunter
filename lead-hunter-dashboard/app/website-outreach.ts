// Websites service, Phase 3: writing the website email for one business, and the
// "Make this website mine" answers owners send from their demo.
//
// The email is saved as an ordinary outreach draft (service web_development), so it waits
// on Outreach for a person to approve it, and is sent only through the normal send checks.
// The AI video lock ("Only pitch") is left alone: website emails are their own service and
// can only be written for a business whose demo website is published.
import { database, getProspect, getResearchData, now } from "./lib/db";
import { readProfile, signatureWebsite } from "./lib/business-profile";
import { agencyName, contentHash as demoHash, demoFor, type DemoRow } from "./lib/demo-site";
import { setting } from "./lib/settings";
import { usableEmails } from "./lib/email-quality";
import { platformOf } from "./lib/site-kind";
import { siteKind, websiteNeed, readSpeedChecks, type ResearchFacts } from "./lib/website-need";
import { composeWebsiteEmail, contactKit, senderKey, type ContactKit } from "./lib/website-email";
import { readDraft, saveNewDraft, senderName, type Proposal } from "./proposal-store";
import { readToken, sendMail } from "./lib/outlook";
import { getPage } from "./lib/business-profile";
import { isEmail, normalEmail } from "./lib/do-not-contact";
import { setDeal } from "./deal-store";

/** The public link of a demo, on this Lead Hunter's address. */
export const demoUrl = (origin: string, workspace: string, slug: string) => `${origin.replace(/\/$/, "")}/s/${workspace}/${slug}`;

/** The address public links are built on: the configured public URL, else the address the page was opened on. */
export function publicOrigin(request: Request): string {
  for (const raw of [process.env.LEAD_HUNTER_PUBLIC_URL, request.headers.get("origin")]) {
    try {
      if (raw && /^https?:$/.test(new URL(raw).protocol)) return new URL(raw).origin;
    } catch { /* try the next one */ }
  }
  return new URL(request.url).origin;
}

/** The page about web work for the signature (My business > services > Website Development), or "". */
async function workPage(): Promise<string> {
  const entry = (await readProfile()).services.find(s => s.id === "web_development");
  return entry?.page_url || "";
}

type Outcome = { code: 200; proposal: Proposal } | { code: number; error: string };

/** Write (or rewrite, while not approved) the website email for one business. Nothing is sent. */
export async function createWebsiteDraft(leadNumber: string, origin: string, workspace: string): Promise<Outcome> {
  const lead = await getProspect(leadNumber);
  if (!lead) return { code: 404, error: "This business is no longer in your list." };
  if (lead.human_decision === "REJECTED") return { code: 409, error: "This business was rejected on Prospects." };
  const demo = await demoFor(leadNumber);
  if (!demo || demo.status !== "APPROVED" || demo.approved_hash !== demoHash(demo.content)) {
    return { code: 409, error: "Publish the demo website first: the email links to it." };
  }
  if (!usableEmails([lead.email, lead.emails].filter(Boolean).join("; "), lead.website)[0]) {
    return { code: 409, error: "No email address for this business yet. Use Find email on Prospects first." };
  }
  const prior = await readDraft(leadNumber);
  if (prior?.status === "APPROVED") return { code: 409, error: "An approved email is already waiting for this business. Withdraw it on Outreach to write a new one." };
  const sent = await database().get("SELECT 1 AS one FROM send_log WHERE lead_number = ? AND step = 0 AND mode = 'live' AND status = 'sent'", [leadNumber]);
  if (sent) return { code: 409, error: "This business was already emailed. Its follow-ups are on Replies & pipeline." };

  const research = await getResearchData<ResearchFacts>(leadNumber);
  const fact = research && (research.website === undefined || (research.website || "") === (lead.website || "")) ? research : null;
  const speed = (await readSpeedChecks())[leadNumber];
  const need = websiteNeed(lead, fact, speed && speed.website === (lead.website || "") ? speed : null);
  const draft = composeWebsiteEmail({
    lead, need, siteLabel: siteKind(lead.website || "").label, language: demo.language,
    demoUrl: demoUrl(origin, workspace, demo.slug), demoSlug: demo.slug, demoHash: demo.approved_hash,
    sender: senderName(), booking: setting("BOOKING_URL"), workPage: await workPage(), website: await signatureWebsite(),
  });
  return saveNewDraft(leadNumber, "web_development", demo.language, draft, true);
}

// ------------------------------------------------------------------ "Make this website mine"

export const PACKAGES = ["small", "medium", "large", "unsure"] as const;
export const CARE = ["yes", "no", "unsure"] as const;
export type DemoRequest = {
  id: number; lead_number: string; slug: string; name: string; email: string; phone: string;
  package: string; care: string; changes: string; status: "new" | "seen"; created_at: string;
};

const clean = (value: unknown, max: number) => String(value ?? "").replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, "").trim().slice(0, max);
const EMAIL = /^[^\s@<>()",;]{1,64}@[^\s@<>()",;]{1,190}\.[a-z]{2,24}$/i;

export const PACKAGE_LABELS: Record<string, string> = { small: "Simple one-page site", medium: "A few pages with a contact form", large: "Bookings, shop or many pages", unsure: "Not sure yet" };
export const CARE_LABELS: Record<string, string> = { yes: "Yes, a monthly care plan", no: "No, they'll look after it", unsure: "Not sure yet" };

export type FormResult = { ok: true } | { ok: false; error: "invalid" | "busy" };

/**
 * Save an owner's answer from their published demo. It also lands on Replies & pipeline as
 * an Interested reply, which stops follow-ups. Nothing is sent back to them automatically.
 */
export async function saveDemoRequest(demo: DemoRow, form: Record<string, unknown>, visitor: string, alert: Alert = { origin: "" }): Promise<FormResult> {
  // A field people can't see: only bots fill it in. Pretend it worked.
  if (clean(form.company_site, 200)) return { ok: true };
  const email = clean(form.email, 254).toLowerCase();
  if (!EMAIL.test(email)) return { ok: false, error: "invalid" };
  const pkg = (PACKAGES as readonly string[]).includes(String(form.package)) ? String(form.package) : "unsure";
  const care = (CARE as readonly string[]).includes(String(form.care)) ? String(form.care) : "unsure";
  const row = { name: clean(form.name, 120), email, phone: clean(form.phone, 40), changes: clean(form.changes, 3000) };
  const key = senderKey(visitor);
  const db = database();
  const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
  const recent = await db.get<{ per_demo: number; per_sender: number }>(
    "SELECT SUM(CASE WHEN slug = ? THEN 1 ELSE 0 END) AS per_demo, SUM(CASE WHEN sender_key = ? THEN 1 ELSE 0 END) AS per_sender FROM demo_requests WHERE created_at >= ?",
    [demo.slug, key, dayAgo]);
  if (Number(recent?.per_demo || 0) >= 5 || Number(recent?.per_sender || 0) >= 5) return { ok: false, error: "busy" };
  const stamp = now();
  await db.run(`INSERT INTO demo_requests (lead_number, slug, name, email, phone, package, care, changes, status, sender_key, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'new', ?, ?)`, [demo.lead_number, demo.slug, row.name, row.email, row.phone, pkg, care, row.changes, key, stamp]);
  const summary = [
    `"Make this website mine" on the demo website.`,
    row.name && `Name: ${row.name}`, `Email: ${row.email}`, row.phone && `Phone: ${row.phone}`,
    `Wants: ${PACKAGE_LABELS[pkg]}`, `Care plan: ${CARE_LABELS[care]}`, row.changes && `Changes: ${row.changes}`,
  ].filter(Boolean).join("\n");
  await db.run(`INSERT INTO replies (lead_number, kind, outcome, from_email, subject, snippet, received_at, source, message_id, actor, created_at)
    VALUES (?, 'reply', 'interested', ?, ?, ?, ?, 'manual', NULL, 'Demo website form', ?)`,
  [demo.lead_number, row.email, "Make this website mine", summary.slice(0, 4000), stamp, stamp]);
  await alertOwner(demo, summary, alert);
  return { ok: true };
}

type Alert = { origin: string; send?: (to: string, subject: string, body: string) => Promise<void> };

/** Where the alert goes: your own connected Outlook mailbox. Never the business that filled in the form. */
export function alertAddress(): string {
  const account = (readToken()?.account || "").trim().toLowerCase();
  return EMAIL.test(account) ? account : "";
}

/**
 * Tell you straight away that an owner wants their website: one email to your own mailbox.
 * Best effort: the owner's answer is already saved, so a failed alert never fails the form.
 * Turn it off with DEMO_REQUEST_ALERT=0.
 */
async function alertOwner(demo: DemoRow, summary: string, alert: Alert): Promise<void> {
  if (setting("DEMO_REQUEST_ALERT") === "0") return;
  const to = alertAddress();
  if (!to) return;
  const business = demo.content?.name || demo.lead_number;
  const link = alert.origin ? `${alert.origin.replace(/\/$/, "")}/websites` : "";
  const body = [
    `${business} wants their website.`, "",
    summary, "",
    ...(link ? [`See it in Lead Hunter: ${link}`] : []),
    "They are now marked Interested in Replies & pipeline, and their follow-up emails have stopped.",
  ].join("\n");
  try {
    await (alert.send || sendMail)(to, `New website request: ${business}`, body);
  } catch (error) {
    console.warn("Website request alert not sent:", error instanceof Error ? error.message : error);
  }
}

export async function demoRequests(): Promise<DemoRequest[]> {
  const rows = await database().all("SELECT id, lead_number, slug, name, email, phone, package, care, changes, status, created_at FROM demo_requests ORDER BY created_at DESC LIMIT 200");
  return rows.map(row => ({ ...(row as object), id: Number(row.id) }) as DemoRequest);
}

export async function markRequestsSeen(ids: number[]): Promise<void> {
  for (const id of ids) await database().run("UPDATE demo_requests SET status = 'seen' WHERE id = ?", [id]);
}

// ------------------------------------------------------------------ businesses with only a phone number

/** Save an address you found yourself (by phone, on Instagram ...). The website email then works as usual. */
export async function setLeadEmail(leadNumber: string, raw: string): Promise<string> {
  const lead = await getProspect(leadNumber);
  if (!lead) throw new Error("That business is not in your leads any more.");
  const email = normalEmail(String(raw || ""));
  if (!isEmail(email) || !usableEmails(email, lead.website)[0]) throw new Error("That doesn't look like a real email address.");
  await database().run("UPDATE prospects SET email = ?, email_status = 'manual' WHERE lead_number = ?", [email, leadNumber]);
  return email;
}

// Link pages that often list an email: Linktree and similar. Instagram and Facebook hide
// addresses from anyone not signed in, so they are not read.
const LINK_PAGES = /(^|\.)(linktr\.ee|linktree\.com|beacons\.ai|lnk\.bio|campsite\.bio|bio\.link|taplink\.cc|carrd\.co|solo\.to|komi\.io|stan\.store|msha\.ke|linkin\.bio)$/i;
const SOCIAL = /(^|\.)(instagram\.com|facebook\.com|fb\.com|tiktok\.com|linkedin\.com|x\.com|twitter\.com)$/i;

export function emailsOnPage(html: string, website = ""): string[] {
  const decoded = html.replace(/\\u0040/gi, "@").replace(/&#64;|&#x40;/gi, "@").replace(/%40/g, "@");
  const mailto = [...decoded.matchAll(/mailto:([^"'?<>\s\\]+)/gi)].map(m => { try { return decodeURIComponent(m[1]); } catch { return m[1]; } });
  return usableEmails([...mailto, decoded.replace(/<[^>]+>/g, " ")].join(" ; "), website).slice(0, 3);
}

/**
 * Look for an email on the page the business links to instead of a website (Linktree and
 * similar), and on its own website if it has one. Saves the first one found.
 */
export async function findLeadEmail(leadNumber: string, get: typeof fetch = fetch): Promise<{ email: string; note: string }> {
  const lead = await getProspect(leadNumber);
  if (!lead) throw new Error("That business is not in your leads any more.");
  const site = String(lead.website || "").trim();
  if (!site) return { email: "", note: "This business lists no page to look on. Call them and ask where to send the link." };
  let host = "";
  try { host = new URL(/^https?:\/\//i.test(site) ? site : `https://${site}`).hostname.toLowerCase(); } catch { /* bad address */ }
  if (["Compass", "Keller Williams"].includes(platformOf(site))) return { email: "", note: "Compass and Keller Williams don't allow apps to read their pages. Open their page yourself, or look for the agent's own website." };
  if (SOCIAL.test(host)) return { email: "", note: "Instagram and Facebook hide email addresses from apps. Open their page and look for an Email button, or message them there." };
  const page = await getPage(site, get).catch(() => null);
  if (!page) return { email: "", note: "Their page could not be read. Open it yourself, or call them." };
  const found = emailsOnPage(page.html, LINK_PAGES.test(host) ? "" : site);
  if (!found.length) return { email: "", note: "No email on their page. Call them, or message them on social media." };
  await database().run("UPDATE prospects SET email = ?, emails = ?, email_status = 'found' WHERE lead_number = ? AND (email IS NULL OR email = '')",
    [found[0], found.join("; "), leadNumber]);
  return { email: found[0], note: "" };
}

/** You reached them by phone or a message: the business counts as contacted (deal stage Contacted). */
export async function markContacted(leadNumber: string, how: string): Promise<void> {
  if (!(await getProspect(leadNumber))) throw new Error("That business is not in your leads any more.");
  await setDeal(leadNumber, "contacted", `Reached about the demo website (${String(how || "phone").slice(0, 40)})`);
}

/** The call script and the ready message for one business, with its published demo link (if published). */
export async function contactKitFor(leadNumber: string, origin: string, workspace: string): Promise<ContactKit & { phone: string; published: boolean }> {
  const lead = await getProspect(leadNumber);
  if (!lead) throw new Error("That business is not in your leads any more.");
  const demo = await demoFor(leadNumber);
  const published = Boolean(demo && demo.status === "APPROVED" && demo.approved_hash === demoHash(demo.content));
  const research = await getResearchData<ResearchFacts>(leadNumber);
  const fact = research && (research.website === undefined || (research.website || "") === (lead.website || "")) ? research : null;
  const speed = (await readSpeedChecks())[leadNumber];
  const need = websiteNeed(lead, fact, speed && speed.website === (lead.website || "") ? speed : null);
  const kit = contactKit({
    company: lead.company || "", address: lead.address || "", language: demo?.language || "en", need, siteLabel: siteKind(lead.website || "").label,
    demoUrl: published ? demoUrl(origin, workspace, demo!.slug) : "", booking: setting("BOOKING_URL"), sender: senderName(), agency: await agencyName(),
  });
  return { ...kit, phone: String(lead.phone || ""), published };
}
