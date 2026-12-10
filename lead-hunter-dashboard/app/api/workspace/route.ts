// The current workspace: its team, invites, settings and audit log.
import {
  auditHere, auditLog, createInvite, members, pendingInvites, removeMember, renameWorkspace, setRole,
} from "../../lib/control";
import { adminOnly, isAdmin, isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { isSettingKey, listSettings, saveSetting } from "../../lib/settings";
import { currentTenant, hostedMode, ROLES, type Role } from "../../lib/tenant";

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const tenant = currentTenant()!;
  const admin = isAdmin();
  return Response.json({
    workspace: { id: tenant.workspaceId, slug: tenant.slug, name: tenant.name, role: tenant.role },
    mode: hostedMode() ? "hosted" : "local",
    secrets_encrypted: Boolean(process.env.LEAD_HUNTER_SECRET_KEY),
    members: (await members(tenant.workspaceId)), invites: admin ? (await pendingInvites(tenant.workspaceId)) : [],
    settings: admin ? (await listSettings()) : [], audit: admin ? (await auditLog(tenant.workspaceId, 100)) : [],
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  if (!isAdmin()) return adminOnly();
  const tenant = currentTenant()!;
  const body = await readJsonObject(request, 30000);
  if (!body) return Response.json({ error: "Invalid request" }, { status: 400 });
  try {
    switch (body.action) {
      case "rename":
        await renameWorkspace(tenant.workspaceId, String(body.name || ""));
        await auditHere("workspace_renamed", String(body.name || "").slice(0, 80));
        return Response.json({ ok: true });
      case "setting": {
        if (!isSettingKey(body.key) || typeof body.value !== "string") return Response.json({ error: "Unknown setting." }, { status: 400 });
        await saveSetting(body.key, body.value);
        await auditHere(body.value.trim() ? "setting_changed" : "setting_cleared", body.key);
        return Response.json({ ok: true });
      }
      case "invite": {
        if (!hostedMode()) return Response.json({ error: "Invites need hosted mode; locally you are the only user." }, { status: 400 });
        const role = String(body.role) as Role;
        if (!["admin", "member", "viewer"].includes(role)) return Response.json({ error: "Pick a role." }, { status: 400 });
        const token = await createInvite(tenant.workspaceId, String(body.email || ""), role as Exclude<Role, "owner">, tenant.user?.id || 0, tenant.role);
        await auditHere("invite_created", `${String(body.email).slice(0, 100)} as ${role}`);
        return Response.json({ ok: true, link: `${new URL(request.url).origin}/login?invite=${token}` });
      }
      case "set_role": {
        const role = String(body.role) as Role;
        if (!ROLES.includes(role)) return Response.json({ error: "Pick a role." }, { status: 400 });
        await setRole(tenant.workspaceId, Number(body.user_id), role, tenant.role);
        await auditHere("role_changed", `user ${Number(body.user_id)} → ${role}`);
        return Response.json({ ok: true });
      }
      case "remove": {
        await removeMember(tenant.workspaceId, Number(body.user_id), tenant.role);
        await auditHere("member_removed", `user ${Number(body.user_id)}`);
        return Response.json({ ok: true });
      }
      default:
        return Response.json({ error: "Unknown action" }, { status: 400 });
    }
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Request failed" }, { status: 400 });
  }
}
