// Outlook sending through Microsoft Graph, signed in with Microsoft's device-code flow:
// Lead Hunter shows a short code, you enter it at microsoft.com/devicelogin and sign in
// there. Lead Hunter never sees your password. Only Mail.Send, Mail.Read and the profile name are requested.
//
// Needs an app registration (MS_CLIENT_ID) with "Allow public client flows" turned on.
// The sign-in token is kept in lead_data/connections/microsoft.json (git-ignored).
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { databaseFile } from "./db";
import { setting } from "./settings";

type Fetch = typeof fetch;
// Mail.Read lets Lead Hunter find replies, opt-outs and bounces from people it emailed.
const SCOPES = "offline_access User.Read Mail.Send Mail.Read";
const GRAPH = "https://graph.microsoft.com/v1.0";

export type Token = { access_token: string; refresh_token: string; expires_at: number; account: string; scope?: string };
export type DeviceCode = { device_code: string; user_code: string; verification_uri: string; expires_in: number; interval: number; message: string };

// Kept next to the database (lead_data/connections/ by default), never in the repo.
const tokenFile = () => path.join(path.dirname(path.resolve(databaseFile())), "connections", "microsoft.json");
const tenant = () => (setting("MS_TENANT") || "common").replace(/[^a-z0-9.-]/gi, "");
const authority = () => `https://login.microsoftonline.com/${tenant()}/oauth2/v2.0`;

export function outlookConfigured(): boolean {
  return Boolean(setting("MS_CLIENT_ID"));
}

export function readToken(): Token | null {
  try { return JSON.parse(readFileSync(tokenFile(), "utf8")) as Token; } catch { return null; }
}
function saveToken(token: Token): void {
  mkdirSync(path.dirname(tokenFile()), { recursive: true });
  writeFileSync(tokenFile(), JSON.stringify(token), { encoding: "utf8", mode: 0o600 });
}
export function disconnect(): void {
  rmSync(tokenFile(), { force: true });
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
  if (!clientId) throw new Error("MS_CLIENT_ID is not set in lead-hunter-dashboard/.env.local.");
  const { status, json } = await form(`${authority()}/devicecode`, { client_id: clientId, scope: SCOPES }, post);
  if (status !== 200) throw new Error(String(json.error_description || json.error || `Microsoft returned ${status}`));
  return json as unknown as DeviceCode;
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
    saveToken(toToken(json, await accountName(String(json.access_token), post)));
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
  const { status, json } = await form(`${authority()}/token`, {
    grant_type: "refresh_token", client_id: String(setting("MS_CLIENT_ID")), refresh_token: token.refresh_token, scope: SCOPES,
  }, post);
  if (status !== 200 || !json.access_token) return null;
  const next = toToken({ ...json, refresh_token: json.refresh_token || token.refresh_token }, token.account);
  saveToken(next);
  return next;
}

/** Send one plain-text email from the signed-in mailbox (it is kept in Sent Items). */
export async function sendMail(to: string, subject: string, body: string, post: Fetch = fetch): Promise<void> {
  const token = await accessToken(post);
  if (!token) throw new Error("Outlook is not connected, or the sign-in expired. Connect it again on the Connections page.");
  const response = await post(`${GRAPH}/me/sendMail`, {
    method: "POST", signal: AbortSignal.timeout(30000),
    headers: { Authorization: `Bearer ${token.access_token}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      message: { subject, body: { contentType: "Text", content: body }, toRecipients: [{ emailAddress: { address: to } }] },
      saveToSentItems: true,
    }),
  });
  if (response.status !== 202) {
    const json = await response.json().catch(() => ({})) as { error?: { message?: string } };
    throw new Error(`Outlook refused the email (${response.status}): ${json.error?.message || "no detail"}`);
  }
}

export type InboxMessage = { id: string; from: string; subject: string; preview: string; received: string };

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
    $select: "id,from,subject,bodyPreview,receivedDateTime", $top: "50",
  }).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join("&");
  let url: string | undefined = `${GRAPH}/me/mailFolders/inbox/messages?${query}`;
  const found: InboxMessage[] = [];
  while (url && found.length < limit) {
    const response: Response = await post(url, { headers: { Authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(30000) });
    const json = await response.json().catch(() => ({})) as {
      value?: { id: string; subject?: string; bodyPreview?: string; receivedDateTime: string; from?: { emailAddress?: { address?: string } } }[];
      "@odata.nextLink"?: string; error?: { message?: string };
    };
    if (response.status === 403) throw new Error("Outlook does not allow reading mail yet. Disconnect and connect Outlook again to grant it.");
    if (!response.ok) throw new Error(`Outlook returned ${response.status}: ${json.error?.message || "no detail"}`);
    for (const m of json.value || []) {
      found.push({ id: m.id, from: (m.from?.emailAddress?.address || "").toLowerCase(), subject: m.subject || "",
        preview: m.bodyPreview || "", received: m.receivedDateTime });
    }
    // Only follow Graph's own paging links.
    const next = json["@odata.nextLink"];
    url = next && next.startsWith(`${GRAPH}/`) ? next : undefined;
  }
  return found.slice(0, limit);
}
