// Who may call the API, and for which workspace.
//
// Local mode (the default, LEAD_HUNTER_MODE unset): only the development server on this
// PC answers, and only same-origin requests from localhost. There is no sign-in; you
// act as the owner of the workspace picked in Settings (the default one at first).
//
// Hosted mode (LEAD_HUNTER_MODE=hosted): every request needs a signed-in session, and
// the session decides the workspace and role. Viewers can only read.
//
// In both modes writes also need the x-intrigue-local header (a cross-site form cannot
// set it without a CORS preflight) and a same-origin Origin header when one is sent.
// The function names are kept from Phase 2 so every route keeps the same guard.
import { auditHere, sessionTenant, tenantFor, workspaceById, workspaceBySlug } from "./control";
import { loadSettings } from "./settings";
import { beginRequest, currentTenant, enterTenant, hasRole, hostedMode, leaveTenant, type Tenant } from "./tenant";

export const SESSION_COOKIE = "lh_session";
export const WORKSPACE_COOKIE = "lh_workspace";

export function readCookie(header: string | null, name: string): string {
  for (const part of (header || "").split(";")) {
    const [key, ...rest] = part.trim().split("=");
    if (key === name) { try { return decodeURIComponent(rest.join("=")); } catch { return ""; } }
  }
  return "";
}

function requestHost(request: Request): string {
  if (process.env.LEAD_HUNTER_TRUST_PROXY === "1") {
    const forwarded = request.headers.get("x-forwarded-host");
    if (forwarded) return forwarded.split(",")[0].trim();
  }
  return request.headers.get("host") || "";
}

export function sameOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  try {
    const configured = process.env.LEAD_HUNTER_PUBLIC_URL;
    if (configured && new URL(origin).origin === new URL(configured).origin) return true;
    return new URL(origin).host === requestHost(request);
  } catch {
    return false;
  }
}

function localHost(request: Request): boolean {
  if (process.env.NODE_ENV !== "development") return false;
  const hostname = (request.headers.get("host") || "").replace(/:\d+$/, "");
  return ["localhost", "127.0.0.1", "[::1]"].includes(hostname);
}

/** The workspace and user this request is for, or null if it is not allowed at all. */
export async function resolveTenant(request: Request): Promise<Tenant | null> {
  const cookies = request.headers.get("cookie");
  if (hostedMode()) return await sessionTenant(readCookie(cookies, SESSION_COOKIE));
  if (!localHost(request)) return null;
  const picked = await workspaceBySlug(readCookie(cookies, WORKSPACE_COOKIE)) || await workspaceById(1);
  return picked ? tenantFor(picked, null, "owner") : null;
}

/** May this request read? Also makes its workspace current for the rest of the request. */
export async function isLocalRequest(request: Request): Promise<boolean> {
  // Synchronously, so the caller's async context holds the slot filled in below.
  beginRequest();
  const tenant = sameOrigin(request) ? await resolveTenant(request) : null;
  if (!tenant) { leaveTenant(); return false; }
  enterTenant(tenant);
  await loadSettings();
  return true;
}

/** May this request change data? Viewers may not. Every allowed write is audited. */
export async function isLocalWrite(request: Request): Promise<boolean> {
  if (!await isLocalRequest(request) || request.headers.get("x-intrigue-local") !== "1") return false;
  if (!hasRole("member")) return false;
  try { await auditHere(`${request.method} ${new URL(request.url).pathname}`); } catch (error) { console.error("Audit failed", error); }
  return true;
}

/** For connection and team settings: owners and admins only. */
export const isAdmin = () => hasRole("admin");

export const localOnly = () => {
  const tenant = currentTenant();
  if (tenant && !hasRole("member")) return Response.json({ error: "Your role can only view this workspace." }, { status: 403 });
  if (hostedMode() && !tenant) return Response.json({ error: "Sign in first." }, { status: 401 });
  return Response.json({ error: hostedMode() ? "Not allowed." : "Local development only" }, { status: 403 });
};
export const adminOnly = () => Response.json({ error: "Only owners and admins can change this." }, { status: 403 });

/** Parse a small JSON object body, or return null. */
export async function readJsonObject(request: Request, maxLength: number): Promise<Record<string, unknown> | null> {
  const raw = await request.text();
  if (raw.length > maxLength) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

/** Set-Cookie value. Secure in hosted mode unless LEAD_HUNTER_INSECURE_COOKIES=1 (plain-http testing). */
export function cookieHeader(name: string, value: string, maxAge: number): string {
  const secure = hostedMode() && process.env.LEAD_HUNTER_INSECURE_COOKIES !== "1" ? "; Secure" : "";
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
