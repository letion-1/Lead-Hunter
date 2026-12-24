// Outlook sending through Microsoft Graph. Two ways to sign in, both on Microsoft's own
// page, so Lead Hunter never sees your password:
//   - Browser sign-in (when MS_CLIENT_SECRET is set): "Connect Outlook" opens Microsoft's
//     sign-in page and comes back to /api/connections/outlook/callback. This is the one to
//     use on a hosted dashboard; it also works where a company blocks device-code sign-in.
//   - Device code (only MS_CLIENT_ID): Lead Hunter shows a short code, you enter it at
//     microsoft.com/devicelogin. Needs "Allow public client flows" on the app registration.
// Only Mail.Send, Mail.Read and the profile name are requested.
// The sign-in token is kept with the workspace's connections: lead_data/connections/ locally,
// encrypted in Postgres when hosted.
import { createHash, randomBytes } from "node:crypto";
import { readConnection, writeConnection } from "./connections";
import { setting, storedSetting } from "./settings";
import { currentTenant } from "./tenant";

type Fetch = typeof fetch;
// Mail.Read lets Lead Hunter find replies, opt-outs and bounces from people it emailed.
const SCOPES = "offline_access User.Read Mail.Send Mail.Read";
const GRAPH = "https://graph.microsoft.com/v1.0";

export type Token = { access_token: string; refresh_token: string; expires_at: number; account: string; scope?: string; flow?: "web" | "device" };
export type DeviceCode = { device_code: string; user_code: string; verification_uri: string; expires_in: number; interval: number; message: string };

// Kept next to the database (lead_data/connections/ by default), never in the repo.
const tenant = () => (setting("MS_TENANT") || "common").replace(/[^a-z0-9.-]/gi, "");
const authority = () => `https://login.microsoftonline.com/${tenant()}/oauth2/v2.0`;

export function outlookConfigured(): boolean {
  return Boolean(setting("MS_CLIENT_ID"));
}
/** Browser sign-in is used when the app registration has a client secret. */
export function browserSignIn(): boolean {
  return Boolean(setting("MS_CLIENT_ID") && setting("MS_CLIENT_SECRET"));
}
/**
 * True when this workspace brought its own Microsoft app (its own MS_CLIENT_ID in Settings).
 * Otherwise it uses the platform's shared app from the server's environment, and the
 * business only has to click Connect Outlook and sign in.
 */
export function ownApp(): boolean {
  return Boolean(storedSetting("MS_CLIENT_ID"));
}

/**
 * A link a company's Microsoft 365 admin can open once to approve Lead Hunter for everyone
 * in their company, for companies that do not let staff approve apps themselves.
 */
export function adminConsentUrl(origin: string): string {
  const clientId = setting("MS_CLIENT_ID");
  if (!clientId) return "";
  const graph = SCOPES.split(" ").filter(s => s.includes(".")).map(s => `https://graph.microsoft.com/${s}`).join(" ");
  const query = new URLSearchParams({ client_id: clientId, scope: graph, redirect_uri: redirectUri(origin), state: "admin_consent" })
    .toString().replace(/\+/g, "%20");
  return `https://login.microsoftonline.com/organizations/v2.0/adminconsent?${query}`;
}

/** Where Microsoft sends the browser back to. Must be listed in the app registration. */
export const redirectUri = (origin: string) => `${origin}/api/connections/outlook/callback`;

export function readToken(): Token | null {
  try { return JSON.parse(readConnection("microsoft.json") || "null") as Token | null; } catch { return null; }
}
async function saveToken(token: Token): Promise<void> {
  await writeConnection("microsoft.json", JSON.stringify(token));
}
export async function disconnect(): Promise<void> {
  await writeConnection("microsoft.json", null);
}

async function form(url: string, fields: Record<string, string>, post: Fetch): Promise<{ status: number; json: Record<string, unknown> }> {
  const response = await post(url, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(fields).toString(), signal: AbortSignal.timeout(20000),
  });
  return { status: response.status, json: await response.json().catch(() => ({})) as Record<string, unknown> };
}

/** Step 1 of signing in: get the code the person types at microsoft.com/devicelogin. */
export async function startSignIn(post: Fetch = fetch): Promise<DeviceCode> {
  const clientId = setting("MS_CLIENT_ID");
  if (!clientId) throw new Error("MS_CLIENT_ID is not set. Add it on the Settings page or in the server's environment.");
  const { status, json } = await form(`${authority()}/devicecode`, { client_id: clientId, scope: SCOPES }, post);
  if (status !== 200) throw new Error(String(json.error_description || json.error || `Microsoft returned ${status}`));
  return json as unknown as DeviceCode;
}

// Pending browser sign-ins, keyed by the state parameter. Kept with the workspace's
// connections so the callback works on any server instance (Vercel runs several).
type Pending = { verifier: string; redirect: string; created: number; workspace: string };
const pendingName = (state: string) => `pending/ms_${state.replace(/[^a-z0-9_-]/gi, "").slice(0, 60)}.json`;

/** Browser sign-in, step 1: the Microsoft page to send the person to. */
export async function startBrowserSignIn(origin: string): Promise<string> {
  const clientId = setting("MS_CLIENT_ID");
  if (!clientId || !setting("MS_CLIENT_SECRET")) throw new Error("MS_CLIENT_ID and MS_CLIENT_SECRET are needed for browser sign-in.");
  const state = randomBytes(18).toString("base64url");
  const verifier = randomBytes(48).toString("base64url");
  const redirect = redirectUri(origin);
  await writeConnection(pendingName(state), JSON.stringify({ verifier, redirect, created: Date.now(),
    workspace: currentTenant()?.slug || "default" } satisfies Pending));
  const query = new URLSearchParams({ client_id: clientId, response_type: "code", redirect_uri: redirect, response_mode: "query",
    scope: SCOPES, state, prompt: "select_account", code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256" }).toString().replace(/\+/g, "%20");
  return `${authority()}/authorize?${query}`;
}

/** Browser sign-in, step 2: Microsoft sent the person back with a code. */
export async function finishBrowserSignIn(code: string, state: string, post: Fetch = fetch): Promise<string> {
  let entry: Pending | undefined;
  try { entry = JSON.parse(readConnection(pendingName(state)) || "null") || undefined; } catch { entry = undefined; }
  await writeConnection(pendingName(state), null);
  if (entry && Date.now() - entry.created > 15 * 60_000) entry = undefined;
  if (!entry || entry.workspace !== (currentTenant()?.slug || "default")) {
    throw new Error("This sign-in link expired or was not started here. Click Connect Outlook again.");
  }
  const { status, json } = await form(`${authority()}/token`, {
    grant_type: "authorization_code", client_id: String(setting("MS_CLIENT_ID")), client_secret: String(setting("MS_CLIENT_SECRET")),
    code, redirect_uri: entry.redirect, code_verifier: entry.verifier, scope: SCOPES,
  }, post);
  if (status !== 200 || !json.access_token) throw new Error(`Microsoft sign-in failed: ${friendly(json)}`);
  const account = await accountName(String(json.access_token), post);
  await saveToken({ ...toToken(json, account), flow: "web" });
  return account;
}

/** Microsoft's error, with a plain hint for the mistakes people make most often. */
function friendly(json: Record<string, unknown>): string {
  const text = String(json.error_description || json.error || "no detail").split("\r\n")[0];
  if (/AADSTS7000215|AADSTS7000222/.test(text)) return "the client secret is wrong or has expired. Make a new one in Azure and update MS_CLIENT_SECRET.";
  if (/AADSTS50011/.test(text)) return "the redirect URI is not registered. Add the address shown on the Connections page in Azure.";
  return text;
}

async function accountName(accessToken: string, get: Fetch): Promise<string> {
  const response = await get(`${GRAPH}/me?$select=mail,userPrincipalName`, {
    headers: { Authorization: `Bearer ${accessToken}` }, signal: AbortSignal.timeout(20000),
  });
  const me = await response.json().catch(() => ({})) as { mail?: string; userPrincipalName?: string };
  return me.mail || me.userPrincipalName || "";
}

function toToken(json: Record<string, unknown>, account: string): Token {
  return {
    access_token: String(json.access_token), refresh_token: String(json.refresh_token || ""),
    expires_at: Date.now() + (Number(json.expires_in) || 3600) * 1000 - 60_000, account, scope: String(json.scope || ""),
  };
}

/** Step 2: check whether the person has finished signing in. */
export async function pollSignIn(deviceCode: string, post: Fetch = fetch): Promise<"pending" | "connected" | "expired" | "declined"> {
  const clientId = setting("MS_CLIENT_ID");
  if (!clientId) throw new Error("MS_CLIENT_ID is not set.");
  const { status, json } = await form(`${authority()}/token`, {
    grant_type: "urn:ietf:params:oauth:grant-type:device_code", client_id: clientId, device_code: deviceCode,
  }, post);
  if (status === 200 && json.access_token) {
    await saveToken({ ...toToken(json, await accountName(String(json.access_token), post)), flow: "device" });
    return "connected";
  }
  if (json.error === "authorization_pending" || json.error === "slow_down") return "pending";
  if (json.error === "authorization_declined") return "declined";
  return "expired";
}

/** A valid access token, refreshed when needed; null when not signed in. */
export async function accessToken(post: Fetch = fetch): Promise<Token | null> {
  const token = readToken();
  if (!token) return null;
  if (token.expires_at > Date.now()) return token;
  if (!token.refresh_token || !setting("MS_CLIENT_ID")) return null;
  // A browser sign-in belongs to the app with its secret, so refreshing it needs the secret too.
  const secret = token.flow === "web" ? setting("MS_CLIENT_SECRET") : undefined;
  if (token.flow === "web" && !secret) return null;
  const { status, json } = await form(`${authority()}/token`, {
    grant_type: "refresh_token", client_id: String(setting("MS_CLIENT_ID")), refresh_token: token.refresh_token, scope: SCOPES,
    ...(secret ? { client_secret: secret } : {}),
  }, post);
  if (status !== 200 || !json.access_token) return null;
  const next = { ...toToken({ ...json, refresh_token: json.refresh_token || token.refresh_token }, token.account), flow: token.flow };
  await saveToken(next);
  return next;
}

/** Send one plain-text email from the signed-in mailbox (it is kept in Sent Items). */
/** keepCopy false: not stored in Sent, for emails others with access to the mailbox must not read (password links). */
export async function sendMail(to: string, subject: string, body: string, post: Fetch = fetch, keepCopy = true): Promise<void> {
  const token = await accessToken(post);
  if (!token) throw new Error("Outlook is not connected, or the sign-in expired. Connect it again on the Connections page.");
  const response = await post(`${GRAPH}/me/sendMail`, {
    method: "POST", signal: AbortSignal.timeout(30000),
    headers: { Authorization: `Bearer ${token.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: { subject, body: { contentType: "Text", content: body }, toRecipients: [{ emailAddress: { address: to } }] },
      saveToSentItems: keepCopy,
    }),
  });
  if (response.status !== 202) {
    const json = await response.json().catch(() => ({})) as { error?: { message?: string } };
    throw new Error(`Outlook refused the email (${response.status}): ${json.error?.message || "no detail"}`);
  }
}

/**
 * The sent email to this address with this subject, from Sent Items, or null.
 * Used to send a follow-up as a reply in the same conversation. Needs Mail.Read.
 */
export async function findSent(to: string, subject: string, post: Fetch = fetch): Promise<{ id: string; conversationId: string } | null> {
  const token = await accessToken(post);
  if (!token || !canReadMail()) return null;
  const query = `$search=${encodeURIComponent(`"to:${to.replace(/"/g, "")}"`)}&$select=id,subject,sentDateTime,conversationId&$top=25`;
  try {
    const response = await post(`${GRAPH}/me/mailFolders/sentitems/messages?${query}`, {
      headers: { Authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return null;
    const json = await response.json().catch(() => ({})) as { value?: { id: string; subject?: string; sentDateTime?: string; conversationId?: string }[] };
    const same = (json.value || []).filter(m => (m.subject || "").trim() === subject.trim())
      .sort((a, b) => String(a.sentDateTime).localeCompare(String(b.sentDateTime)));
    return same[0] ? { id: same[0].id, conversationId: same[0].conversationId || "" } : null;
  } catch {
    return null;
  }
}

/** The reply could not be prepared, so nothing was sent and a plain email may go instead. */
export class ThreadSetupError extends Error { name = "ThreadSetupError"; }

/**
 * Send a reply to one of our own sent emails, so it lands in the same conversation
 * (with In-Reply-To headers). The text replaces Outlook's default reply body.
 */
export async function replyInThread(sentId: string, to: string, subject: string, body: string, post: Fetch = fetch): Promise<void> {
  const token = await accessToken(post);
  if (!token) throw new Error("Outlook is not connected, or the sign-in expired. Connect it again on the Connections page.");
  const auth = { Authorization: `Bearer ${token.access_token}`, "Content-Type": "application/json" };
  const id = encodeURIComponent(sentId);
  const created = await post(`${GRAPH}/me/messages/${id}/createReply`, {
    method: "POST", headers: auth, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ message: { toRecipients: [{ emailAddress: { address: to } }] } }),
  });
  const draft = await created.json().catch(() => ({})) as { id?: string; error?: { message?: string } };
  if (created.status !== 201 || !draft.id) throw new ThreadSetupError(`Outlook could not start the reply (${created.status}): ${draft.error?.message || "no detail"}`);
  const draftId = encodeURIComponent(draft.id);
  const patched = await post(`${GRAPH}/me/messages/${draftId}`, {
    method: "PATCH", headers: auth, signal: AbortSignal.timeout(30000),
    body: JSON.stringify({ subject, body: { contentType: "Text", content: body }, toRecipients: [{ emailAddress: { address: to } }] }),
  });
  if (!patched.ok) {
    await post(`${GRAPH}/me/messages/${draftId}`, { method: "DELETE", headers: auth, signal: AbortSignal.timeout(20000) }).catch(() => undefined);
    throw new ThreadSetupError(`Outlook could not write the reply (${patched.status}).`);
  }
  const sent = await post(`${GRAPH}/me/messages/${draftId}/send`, { method: "POST", headers: auth, signal: AbortSignal.timeout(30000) });
  if (sent.status !== 202) {
    const json = await sent.json().catch(() => ({})) as { error?: { message?: string } };
    throw new Error(`Outlook refused the email (${sent.status}): ${json.error?.message || "no detail"}`);
  }
}

// preview: the reply's own words (Outlook's uniqueBody, without the quoted history) when
// available, else the short preview Outlook shows in the list.
export type InboxMessage = { id: string; from: string; subject: string; preview: string; received: string; conversationId?: string };

/** True when the sign-in includes reading mail (sign-ins from before Phase 6 do not). */
export function canReadMail(): boolean {
  return /\bMail\.Read\b/i.test(readToken()?.scope || "");
}

/** Inbox messages received since a time, newest first, at most `limit`. */
export async function inboxSince(since: string, limit = 500, post: Fetch = fetch): Promise<InboxMessage[]> {
  const token = await accessToken(post);
  if (!token) throw new Error("Outlook is not connected, or the sign-in expired. Connect it again on the Connections page.");
  // Spaces as %20, not "+": OData query options are not form-encoded.
  const query = Object.entries({
    $filter: `receivedDateTime ge ${new Date(since).toISOString()}`, $orderby: "receivedDateTime desc",
    $select: "id,from,subject,bodyPreview,uniqueBody,receivedDateTime,conversationId", $top: "50",
  }).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");
  let url: string | undefined = `${GRAPH}/me/mailFolders/inbox/messages?${query}`;
  const found: InboxMessage[] = [];
  while (url && found.length < limit) {
    const response: Response = await post(url, { headers: { Authorization: `Bearer ${token.access_token}`, Prefer: 'outlook.body-content-type="text"' },
      signal: AbortSignal.timeout(30000) });
    const json = await response.json().catch(() => ({})) as {
      value?: { id: string; subject?: string; bodyPreview?: string; receivedDateTime: string; conversationId?: string;
        uniqueBody?: { content?: string }; from?: { emailAddress?: { address?: string } } }[];
      "@odata.nextLink"?: string; error?: { message?: string };
    };
    if (response.status === 403) throw new Error("Outlook does not allow reading mail yet. Disconnect and connect Outlook again to grant it.");
    if (!response.ok) throw new Error(`Outlook returned ${response.status}: ${json.error?.message || "no detail"}`);
    for (const m of json.value || []) {
      const own = (m.uniqueBody?.content || "").replace(/\r\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim();
      found.push({ id: m.id, from: (m.from?.emailAddress?.address || "").toLowerCase(), subject: m.subject || "",
        preview: (own || m.bodyPreview || "").slice(0, 4000), received: m.receivedDateTime, conversationId: m.conversationId || "" });
    }
    // Only follow Graph's own paging links.
    const next = json["@odata.nextLink"];
    url = next && next.startsWith(`${GRAPH}/`) ? next : undefined;
  }
  return found.slice(0, limit);
}
