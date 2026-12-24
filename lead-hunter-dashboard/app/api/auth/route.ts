// Sign-in, sign-out, first-owner setup, invites and switching workspaces.
import { after } from "next/server.js"; // with .js so the tests can load it too
import {
  acceptInvite, audit, changePassword, createFirstOwner, createSession, createWorkspace, endSession, finishPasswordReset, readInvite, readPasswordReset, sessionMaxAge, signIn,
  switchSession, userCount, workspaceById, workspacesOf, listWorkspaces,
} from "../../lib/control";
import { cookieHeader, isLocalRequest, readCookie, readJsonObject, resolveTenant, sameOrigin, SESSION_COOKIE, WORKSPACE_COOKIE } from "../../lib/local-request";
import { emailPasswordLink, siteOrigin } from "../../lib/password-email";
import { hostedMode } from "../../lib/tenant";

const str = (value: unknown, max = 300) => typeof value === "string" ? value.slice(0, max) : "";

export async function GET(request: Request) {
  const hosted = hostedMode();
  const tenant = sameOrigin(request) ? (await resolveTenant(request)) : null;
  const invite = new URL(request.url).searchParams.get("invite");
  const reset = hosted ? new URL(request.url).searchParams.get("reset") : null;
  const inviteInfo = invite ? (await readInvite(invite)) : null;
  return Response.json({
    mode: hosted ? "hosted" : "local",
    needs_setup: hosted && (await userCount()) === 0 && Boolean(process.env.LEAD_HUNTER_SETUP_TOKEN),
    user: tenant?.user || null,
    workspace: tenant ? { id: tenant.workspaceId, slug: tenant.slug, name: tenant.name, role: tenant.role } : null,
    workspaces: tenant ? (tenant.user ? (await workspacesOf(tenant.user.id)) : (await listWorkspaces()).map(w => ({ ...w, role: "owner" }))) : [],
    invite: inviteInfo ? { email: inviteInfo.email, workspace: inviteInfo.workspace, role: inviteInfo.role, has_account: inviteInfo.has_account } : null,
    reset: reset ? { email: (await readPasswordReset(reset))?.email || "" } : null,
  }, { headers: { "Cache-Control": "no-store" } });
}

function withSession(body: object, token: string) {
  return new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json",
    "Set-Cookie": cookieHeader(SESSION_COOKIE, token, sessionMaxAge()) } });
}

export const maxDuration = 60;

export async function POST(request: Request) {
  if (!sameOrigin(request) || request.headers.get("x-intrigue-local") !== "1") return Response.json({ error: "Not allowed." }, { status: 403 });
  const body = await readJsonObject(request, 8000);
  if (!body) return Response.json({ error: "Invalid request" }, { status: 400 });
  const hosted = hostedMode();
  try {
    switch (body.action) {
      case "login": {
        if (!hosted) return Response.json({ error: "Local mode has no sign-in." }, { status: 400 });
        const result = await signIn(str(body.email), str(body.password, 200));
        if ("error" in result) return Response.json({ error: result.error }, { status: 401 });
        const token = await createSession(result.user.id);
        await audit((await workspacesOf(result.user.id))[0]?.id || 0, result.user.email, "sign_in");
        return withSession({ ok: true }, token);
      }
      case "setup": {
        if (!hosted) return Response.json({ error: "Setup is only for hosted mode." }, { status: 400 });
        const user = await createFirstOwner(str(body.setup_token, 200), str(body.email), str(body.name, 80), str(body.password, 200));
        return withSession({ ok: true }, (await createSession(user.id, 1)));
      }
      case "accept_invite": {
        if (!hosted) return Response.json({ error: "Invites are for hosted mode." }, { status: 400 });
        const invite = await readInvite(str(body.invite, 100));
        const user = await acceptInvite(str(body.invite, 100), str(body.name, 80), str(body.password, 200));
        return withSession({ ok: true }, (await createSession(user.id, invite?.workspace_id)));
      }
      case "forgot_password": {
        if (!hosted) return Response.json({ error: "Local mode has no sign-in." }, { status: 400 });
        const email = str(body.email);
        const origin = siteOrigin(request);
        // Sent after the answer, so neither the words nor the time taken tell who has an account.
        after(async () => { await emailPasswordLink(email, origin).catch(error => console.error("Password link failed:", error)); });
        return Response.json({ ok: true });
      }
      case "reset_password": {
        if (!hosted) return Response.json({ error: "Local mode has no sign-in." }, { status: 400 });
        const user = await finishPasswordReset(str(body.reset, 200), str(body.password, 201));
        await audit((await workspacesOf(user.id))[0]?.id || 0, user.email, "password_reset");
        return withSession({ ok: true }, await createSession(user.id));
      }
      case "change_password": {
        const tenant = hosted && await isLocalRequest(request) ? await resolveTenant(request) : null;
        if (!tenant?.user) return Response.json({ error: "Sign in first." }, { status: 401 });
        const user = await changePassword(tenant.user.email, str(body.current, 201), str(body.password, 201));
        await audit(tenant.workspaceId, tenant.user.email, "password_changed");
        return withSession({ ok: true }, await createSession(user.id, tenant.workspaceId));
      }
      case "logout": {
        const token = readCookie(request.headers.get("cookie"), SESSION_COOKIE);
        if (token) await endSession(token);
        return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json", "Set-Cookie": cookieHeader(SESSION_COOKIE, "", 0) } });
      }
      case "switch": {
        if (!(await isLocalRequest(request))) return Response.json({ error: "Sign in first." }, { status: 401 });
        const id = Number(body.workspace_id);
        if (hosted) {
          if (!(await switchSession(readCookie(request.headers.get("cookie"), SESSION_COOKIE), id))) return Response.json({ error: "Not a member of that workspace." }, { status: 403 });
          return Response.json({ ok: true });
        }
        const workspace = await workspaceById(id);
        if (!workspace) return Response.json({ error: "Unknown workspace." }, { status: 404 });
        return new Response(JSON.stringify({ ok: true }), { headers: { "Content-Type": "application/json",
          "Set-Cookie": cookieHeader(WORKSPACE_COOKIE, workspace.slug, 365 * 86400) } });
      }
      case "create_workspace": {
        if (!(await isLocalRequest(request))) return Response.json({ error: "Sign in first." }, { status: 401 });
        const tenant = await resolveTenant(request);
        if (hosted && process.env.LEAD_HUNTER_ALLOW_NEW_WORKSPACES !== "1" && tenant?.role !== "owner") {
          return Response.json({ error: "Only owners can create workspaces." }, { status: 403 });
        }
        const workspace = await createWorkspace(str(body.name, 80), tenant?.user?.id || null);
        await audit(workspace.id, tenant?.user?.email || "local", "workspace_created", workspace.name);
        if (hosted) await switchSession(readCookie(request.headers.get("cookie"), SESSION_COOKIE), workspace.id);
        return new Response(JSON.stringify({ ok: true, workspace }), { headers: { "Content-Type": "application/json",
          ...(hosted ? {} : { "Set-Cookie": cookieHeader(WORKSPACE_COOKIE, workspace.slug, 365 * 86400) }) } });
      }
      default:
        return Response.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Request failed" }, { status: 400 });
  }
}
