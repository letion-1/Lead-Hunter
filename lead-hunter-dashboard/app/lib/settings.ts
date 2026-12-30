// Phase 9: per-workspace settings. A workspace's own value wins; otherwise the server's
// environment (.env.local) is used, but only for the default workspace or for app-level
// settings that every workspace may share (OAuth app ids, versions, limits). That way one
// business never sends as another, or spends another's API credits.
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { database, databaseFile, now, openSqlite, reviewerName, workspaceDir } from "./db";
import { schemaFor, usePostgres } from "./sql";
import { currentSlot, currentTenant, hostedMode } from "./tenant";

type Spec = { key: string; label: string; group: string; secret?: boolean; shared?: boolean; help?: string; advanced?: boolean };
export const SETTINGS: Spec[] = [
  // Shown on Settings. Everything marked advanced sits under "More settings", folded away.
  { key: "OUTREACH_SENDER_NAME", label: "Your name in emails", group: "Outreach" },
  { key: "OUTREACH_SIGNATURE", label: "Signature lines (use \\n between lines)", group: "Outreach" },
  { key: "OUTREACH_SEND_MODE", label: "Send mode (test or live)", group: "Outreach" },
  { key: "OUTREACH_TEST_RECIPIENT", label: "Test emails go to", group: "Outreach" },
  { key: "OUTREACH_DAILY_LIMIT", label: "Emails per day (at most 200; 30 to 50 is safest from one mailbox)", group: "Outreach", shared: true },
  { key: "BOOKING_URL", label: "Booking link for website emails and demo sites (Calendly or Outlook Bookings)", group: "Outreach" },
  { key: "WEBSITE_PRICES", label: "Website prices in EUR, net: simple, few pages, bookings/shop (e.g. 490,990,1990)", group: "Website clients" },
  { key: "CARE_PLAN_PRICE", label: "Monthly care plan in EUR, net (hosting, updates, small changes; e.g. 49)", group: "Website clients" },
  { key: "INVOICE_ISSUER", label: "Your business on invoices: name, street, postcode and city (use \\n between lines)", group: "Website clients" },
  { key: "INVOICE_TAX_ID", label: "Steuernummer or USt-IdNr. (must be on every invoice)", group: "Website clients" },
  { key: "INVOICE_BANK", label: "Bank details for payment: account holder, IBAN, BIC (use \\n between lines)", group: "Website clients" },
  { key: "INVOICE_SMALL_BUSINESS", label: "Kleinunternehmer under §19 UStG, no VAT on invoices (1 = yes)", group: "Website clients" },
  { key: "OPENROUTER_API_KEY", label: "OpenRouter API key (AI wording and research)", group: "AI", secret: true },
  { key: "FAL_KEY", label: "fal.ai key (fixes lip sync in the Editing studio)", group: "AI", secret: true },
  { key: "UNSPLASH_ACCESS_KEY", label: "Unsplash Access Key (free; photos on demo websites)", group: "Websites", secret: true },
  { key: "PAGESPEED_API_KEY", label: "Google PageSpeed key (free; phone speed check on Websites)", group: "Websites", secret: true },
  { key: "DEMO_REQUEST_ALERT", label: "Email me when an owner asks for their website (to your connected Outlook mailbox; 0 = off)", group: "Outreach", advanced: true },
  { key: "FOLLOW_UP_DAYS", label: "Follow-up days (e.g. 3,7)", group: "Outreach", shared: true, advanced: true },
  { key: "ANALYTICS_MIN_SAMPLE", label: "Emails before a lesson", group: "Analytics", shared: true, advanced: true },
  { key: "OPENROUTER_MODEL", label: "OpenRouter model", group: "AI", shared: true, advanced: true },
  { key: "DEMO_AI_PHOTO", label: "AI hero photo on demo websites (about $0.04 each, uses the Ads picture model; 0 = off)", group: "AI", advanced: true },
  { key: "BRAVE_SEARCH_API_KEY", label: "Brave Search API key", group: "Lead sources", secret: true, advanced: true },
  { key: "AGENT_SITE_SEARCH", label: "Look for real estate agents' own websites when their listing has none (Brave Search, about $0.005 per agent; 1 = on)", group: "Lead sources", advanced: true },
  { key: "BRAVE_STORAGE_RIGHTS_CONFIRMED", label: "Brave storage rights confirmed (1)", group: "Lead sources", advanced: true },
  { key: "X_BEARER_TOKEN", label: "X API bearer token (read)", group: "Lead sources", secret: true, advanced: true },
  { key: "MS_CLIENT_ID", label: "Microsoft app (client) id (optional: leave empty to use Lead Hunter's shared app)", group: "Outlook", shared: true, advanced: true },
  { key: "MS_CLIENT_SECRET", label: "Microsoft client secret value (only with your own app id)", group: "Outlook", secret: true, shared: true, advanced: true },
  { key: "MS_TENANT", label: "Microsoft tenant (optional: leave empty for any account)", group: "Outlook", shared: true, advanced: true },
  { key: "GOOGLE_SHEET_ID", label: "Google Sheet link or id", group: "Google Sheets", advanced: true },
  { key: "GOOGLE_SERVICE_ACCOUNT_JSON", label: "Service account key (paste the JSON)", group: "Google Sheets", secret: true, advanced: true },
  { key: "GOOGLE_SERVICE_ACCOUNT_FILE", label: "Service account key file path (local only)", group: "Google Sheets", advanced: true },
  { key: "SOCIAL_PUBLIC_BASE_URL", label: "Public address of social media files", group: "Social", advanced: true },
  { key: "YOUTUBE_PRIVACY", label: "YouTube privacy (public, unlisted, private)", group: "Social", advanced: true },
  { key: "GOOGLE_OAUTH_CLIENT_ID", label: "Google OAuth client id (YouTube)", group: "Social", shared: true, advanced: true },
  { key: "GOOGLE_OAUTH_CLIENT_SECRET", label: "Google OAuth client secret", group: "Social", secret: true, shared: true, advanced: true },
  { key: "X_CLIENT_ID", label: "X OAuth client id", group: "Social", shared: true, advanced: true },
  { key: "X_CLIENT_SECRET", label: "X OAuth client secret", group: "Social", secret: true, shared: true, advanced: true },
  { key: "LINKEDIN_CLIENT_ID", label: "LinkedIn client id", group: "Social", shared: true, advanced: true },
  { key: "LINKEDIN_CLIENT_SECRET", label: "LinkedIn client secret", group: "Social", secret: true, shared: true, advanced: true },
  { key: "LINKEDIN_VERSION", label: "LinkedIn API version", group: "Social", shared: true, advanced: true },
  { key: "TIKTOK_CLIENT_KEY", label: "TikTok client key", group: "Social", shared: true, advanced: true },
  { key: "TIKTOK_CLIENT_SECRET", label: "TikTok client secret", group: "Social", secret: true, shared: true, advanced: true },
  { key: "META_PAGE_TOKEN", label: "Meta Page access token", group: "Social", secret: true, advanced: true },
  { key: "FACEBOOK_PAGE_ID", label: "Facebook Page id", group: "Social", advanced: true },
  { key: "INSTAGRAM_USER_ID", label: "Instagram user id", group: "Social", advanced: true },
  { key: "META_GRAPH_VERSION", label: "Meta Graph API version", group: "Social", shared: true, advanced: true },
  { key: "META_ADS_TOKEN", label: "Meta Ads token (system user, with ads_management)", group: "Ads", secret: true, advanced: true },
  { key: "META_AD_ACCOUNT_ID", label: "Meta ad account id (the number)", group: "Ads", advanced: true },
  { key: "META_AD_LIBRARY_TOKEN", label: "Meta Ad Library token (to read competitors' ads)", group: "Ads", secret: true, advanced: true },
  { key: "META_DSA_NAME", label: "Advertiser name shown in the EU (who pays for the ads)", group: "Ads", advanced: true },
  { key: "ADS_IMAGE_MODEL", label: "Picture model on OpenRouter", group: "Ads", shared: true, advanced: true },
  { key: "ADS_DAILY_BUDGET_MAX", label: "Highest daily budget allowed (EUR)", group: "Ads", shared: true, advanced: true },
  { key: "INVOICE_VAT_RATE", label: "VAT rate in % (default 19)", group: "Website clients", advanced: true },
  { key: "INVOICE_PAYMENT_DAYS", label: "Days to pay an invoice (default 14)", group: "Website clients", advanced: true },
  { key: "VIDEO_STUDIO_ENABLED", label: "Video studio on (on by default; 0 switches it off)", group: "Video studio", advanced: true },
  { key: "VIDEO_MODEL", label: "Video model on OpenRouter (default bytedance/seedance-2.5)", group: "Video studio", shared: true, advanced: true },
  { key: "VIDEO_IMAGE_MODEL", label: "Still picture model on OpenRouter (default Nano Banana)", group: "Video studio", shared: true, advanced: true },
  { key: "VIDEO_STILL_COST_USD", label: "Price of one still picture (USD, default 0.04)", group: "Video studio", shared: true, advanced: true },
  { key: "VIDEO_MAX_SPEND_USD", label: "Most one click may spend (USD, default 15)", group: "Video studio", shared: true, advanced: true },
  { key: "VIDEO_CONNECTOR_KEY", label: "Connector key for Claude and Codex (any 24+ characters; empty = connector off)", group: "Video studio", secret: true, advanced: true },
];
const SPEC = new Map(SETTINGS.map(spec => [spec.key, spec]));
export const isSettingKey = (key: unknown): key is string => typeof key === "string" && SPEC.has(key);

// ------------------------------------------------------------------ encryption of secrets
const masterKey = () => process.env.LEAD_HUNTER_SECRET_KEY ? createHash("sha256").update(process.env.LEAD_HUNTER_SECRET_KEY).digest() : null;
export function seal(value: string): string {
  const key = masterKey();
  if (!key) return value;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const data = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  return `enc:v1:${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${data.toString("base64")}`;
}
export function unseal(value: string): string {
  if (!value.startsWith("enc:v1:")) return value;
  const key = masterKey();
  if (!key) return "";
  try {
    const [, , iv, tag, data] = value.split(":");
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return "";
  }
}

// ------------------------------------------------------------------ reading and writing
const isDefaultWorkspace = () => (currentTenant()?.slug || "default") === "default";
const sharedByOperator = () => new Set((process.env.LEAD_HUNTER_SHARED_SETTINGS || "").split(",").map(s => s.trim()).filter(Boolean));

function stored(key: string): string | undefined {
  try {
    if (usePostgres()) {
      const value = currentSlot()?.settings?.get(key);
      return value ? unseal(value) : undefined;
    }
    const row = openSqlite().prepare("SELECT value FROM workspace_settings WHERE key = ?").get(key) as { value: string } | undefined;
    return row ? unseal(row.value) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Postgres mode: read the current workspace's saved settings once per request, so that
 * setting() can stay synchronous. The API guard calls this; workers call it after runAs().
 */
export async function loadSettings(): Promise<void> {
  if (!usePostgres()) return;
  const slot = currentSlot();
  if (!slot) return;
  const rows = await database().all<{ key: string; value: string }>("SELECT key, value FROM workspace_settings");
  slot.settings = new Map(rows.map(row => [row.key, row.value]));
  // Sign-in tokens of connected accounts (connections.ts), read synchronously later.
  const files = await database().all<{ path: string; content: string }>("SELECT path, content FROM workspace_files WHERE path LIKE 'connections/%'");
  slot.connections = new Map(files.map(row => [row.path, row.content]));
}

/** Only the current workspace's own saved value, ignoring the server's environment. */
export function storedSetting(key: string): string | undefined {
  return SPEC.has(key) ? stored(key) || undefined : undefined;
}

/** A setting for the current workspace (or the environment where that is allowed). */
export function setting(key: string): string | undefined {
  const own = SPEC.has(key) ? stored(key) : undefined;
  if (own) return own;
  const spec = SPEC.get(key);
  if (!spec || isDefaultWorkspace() || spec.shared || sharedByOperator().has(key)) return process.env[key] || undefined;
  return undefined;
}

/** process.env-shaped view of the settings, for code that reads many keys. */
export function settingsEnv(): Record<string, string | undefined> {
  return new Proxy({}, { get: (_target, key) => typeof key === "string" ? setting(key) : undefined });
}

export async function saveSetting(key: string, value: string): Promise<void> {
  const spec = SPEC.get(key);
  if (!spec) throw new Error("Unknown setting.");
  const clean = value.trim().slice(0, 20000);
  if (!clean) { await database().run("DELETE FROM workspace_settings WHERE key = ?", [key]); await loadSettings(); return; }
  if (spec.secret && hostedMode() && !masterKey()) throw new Error("Set LEAD_HUNTER_SECRET_KEY on the server before saving keys.");
  if (key === "GOOGLE_SERVICE_ACCOUNT_FILE" && hostedMode()) throw new Error("In hosted mode paste the key JSON instead of a file path.");
  await database().run(`INSERT INTO workspace_settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
  [key, spec.secret ? seal(clean) : clean, reviewerName(), now()]);
  await loadSettings();
}

/** What the settings page shows: secrets only as "set", never their value. */
export async function listSettings() {
  const rows = new Map((await database().all<{ key: string; value: string; updated_by: string; updated_at: string }>("SELECT key, value, updated_by, updated_at FROM workspace_settings"))
    .map(row => [row.key, row]));
  return SETTINGS.map(spec => {
    const row = rows.get(spec.key);
    const own = row ? unseal(row.value) : "";
    const inherited = !own && setting(spec.key) ? "server" : "";
    return { ...spec, value: spec.secret ? "" : own, set: Boolean(own), inherited, updated_by: row?.updated_by || "", updated_at: row?.updated_at || "" };
  });
}

/**
 * Environment for a Python worker started for the current workspace: its database and
 * folder, its settings, and none of the server's own keys unless they may be shared.
 */
export function workerEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, PYTHONIOENCODING: "utf-8" };
  for (const spec of SETTINGS) {
    const value = setting(spec.key);
    if (value) env[spec.key] = value; else delete env[spec.key];
  }
  env.LEAD_HUNTER_DB = databaseFile();
  if (usePostgres()) env.LEAD_HUNTER_PG_SCHEMA = schemaFor(currentTenant()?.slug || "default");
  env.LEAD_HUNTER_DATA = workspaceDir();
  delete env.LEAD_HUNTER_SECRET_KEY;
  delete env.LEAD_HUNTER_SETUP_TOKEN;
  return env;
}
