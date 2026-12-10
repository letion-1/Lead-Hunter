// One-way sync to a Google Sheet: Lead Hunter overwrites its tabs (Prospects, Send log,
// Replies, Do not contact) with its current data. Nothing is read back.
//
// Uses a Google Cloud service account (GOOGLE_SERVICE_ACCOUNT_FILE, the downloaded JSON
// key) and the spreadsheet id (GOOGLE_SHEET_ID). Share the sheet with the service
// account's email address as an editor. Only the spreadsheets scope is requested.
import { createSign } from "node:crypto";
import { readFileSync } from "node:fs";
import { setting } from "./settings";

type Fetch = typeof fetch;
type Key = { client_email: string; private_key: string; token_uri?: string };
export type Table = { tab: string; rows: (string | number)[][] };

const SCOPE = "https://www.googleapis.com/auth/spreadsheets";
const API = "https://sheets.googleapis.com/v4/spreadsheets";

export function sheetsConfigured(): boolean {
  return Boolean((setting("GOOGLE_SERVICE_ACCOUNT_JSON") || setting("GOOGLE_SERVICE_ACCOUNT_FILE")) && sheetId());
}
export function sheetId(): string {
  // Accept the id or the whole sheet link.
  const raw = (setting("GOOGLE_SHEET_ID") || "").trim();
  return (raw.match(/\/d\/([\w-]{20,})/)?.[1] || raw).replace(/[^\w-]/g, "");
}
export function serviceAccountEmail(): string {
  try { return readKey().client_email; } catch { return ""; }
}
function readKey(): Key {
  // Hosted workspaces paste the key JSON in Settings; locally a file path works too.
  const raw = setting("GOOGLE_SERVICE_ACCOUNT_JSON") || readFileSync(String(setting("GOOGLE_SERVICE_ACCOUNT_FILE")), "utf8");
  const key = JSON.parse(raw) as Key;
  if (!key.client_email || !key.private_key) throw new Error("The service account file has no client_email or private_key.");
  return key;
}

const b64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

/** A signed JWT exchanged for an access token (RFC 7523), without a Google library. */
export async function accessToken(post: Fetch = fetch, key: Key = readKey()): Promise<string> {
  const issued = Math.floor(Date.now() / 1000);
  const tokenUri = key.token_uri || "https://oauth2.googleapis.com/token";
  const claims = { iss: key.client_email, scope: SCOPE, aud: tokenUri, iat: issued, exp: issued + 3600 };
  const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify(claims))}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(key.private_key);
  const response = await post(tokenUri, {
    method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(20000),
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${b64url(signature)}` }).toString(),
  });
  const json = await response.json().catch(() => ({})) as { access_token?: string; error_description?: string };
  if (!json.access_token) throw new Error(`Google sign-in failed: ${json.error_description || response.status}`);
  return json.access_token;
}

async function call(post: Fetch, token: string, url: string, method: string, body?: unknown): Promise<Record<string, unknown>> {
  const response = await post(url, {
    method, signal: AbortSignal.timeout(30000),
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = await response.json().catch(() => ({})) as Record<string, unknown> & { error?: { message?: string } };
  if (!response.ok) {
    const hint = response.status === 403 || response.status === 404
      ? ` Share the sheet with ${serviceAccountEmail() || "the service account"} as an editor.` : "";
    throw new Error(`Google Sheets returned ${response.status}: ${json.error?.message || "no detail"}.${hint}`);
  }
  return json;
}

/** Values are written RAW (never parsed as formulas), so only length is limited. */
export function safeCell(value: string | number): string | number {
  return typeof value === "number" ? value : String(value ?? "").slice(0, 5000);
}

export async function syncTables(tables: Table[], post: Fetch = fetch): Promise<{ tab: string; rows: number }[]> {
  const id = sheetId();
  if (!id || !sheetsConfigured()) throw new Error("Add the service account key and the sheet in Settings (or .env.local) first.");
  const token = await accessToken(post);
  const meta = await call(post, token, `${API}/${id}?fields=sheets.properties.title`, "GET");
  const existing = new Set(((meta.sheets || []) as { properties: { title: string } }[]).map(sheet => sheet.properties.title));
  const missing = tables.filter(table => !existing.has(table.tab));
  if (missing.length) {
    await call(post, token, `${API}/${id}:batchUpdate`, "POST",
      { requests: missing.map(table => ({ addSheet: { properties: { title: table.tab } } })) });
  }
  const ranges = tables.map(table => `'${table.tab}'`);
  await call(post, token, `${API}/${id}/values:batchClear`, "POST", { ranges });
  await call(post, token, `${API}/${id}/values:batchUpdate`, "POST", {
    valueInputOption: "RAW",
    data: tables.map(table => ({ range: `'${table.tab}'!A1`, values: table.rows.map(row => row.map(safeCell)) })),
  });
  return tables.map(table => ({ tab: table.tab, rows: Math.max(0, table.rows.length - 1) }));
}
