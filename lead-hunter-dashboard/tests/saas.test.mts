// Phase 9: workspaces, users, roles, settings and the API guard.
import { after, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-saas-"));
process.env.LEAD_HUNTER_DB = path.join(folder, "default.db");
process.env.LEAD_HUNTER_SETUP_TOKEN = "setup-token-0123456789";
process.env.LEAD_HUNTER_SECRET_KEY = "test master key";
delete process.env.LEAD_HUNTER_MODE;

const db = await import("../app/lib/db.ts");
const control = await import("../app/lib/control.ts");
const tenant = await import("../app/lib/tenant.ts");
const settings = await import("../app/lib/settings.ts");
const guard = await import("../app/lib/local-request.ts");
const authRoute = await import("../app/api/auth/route.ts");
const mail = await import("../app/lib/password-email.ts");
const workspaceRoute = await import("../app/api/workspace/route.ts");

const PASSWORD = "correct horse battery";
const ORIGIN = "https://leads.example.com";
const req = (url: string, init: { method?: string; cookie?: string; body?: object; write?: boolean } = {}) => new Request(`${ORIGIN}${url}`, {
  method: init.method || (init.body ? "POST" : "GET"),
  headers: { host: "leads.example.com", origin: ORIGIN, ...(init.cookie ? { cookie: init.cookie } : {}),
    ...(init.body || init.write ? { "x-intrigue-local": "1", "Content-Type": "application/json" } : {}) },
  body: init.body ? JSON.stringify(init.body) : undefined,
});
const cookieOf = (response: Response) => String(response.headers.get("set-cookie")).split(";")[0];

async function hostedAsync<T>(work: () => Promise<T>): Promise<T> {
  process.env.LEAD_HUNTER_MODE = "hosted";
  try { return await work(); } finally { delete process.env.LEAD_HUNTER_MODE; }
}

beforeEach(async () => {
  const c = await control.controlDb();
  await c.exec("DELETE FROM sessions; DELETE FROM invites; DELETE FROM memberships; DELETE FROM users; DELETE FROM password_resets; DELETE FROM login_attempts; DELETE FROM audit_log; DELETE FROM workspaces WHERE id <> 1;");
});
after(async () => { db.closeDb(); control.closeControlDb(); rmSync(folder, { recursive: true, force: true }); });

describe("accounts", () => {
  test("first owner needs the setup code, once", async () => {
    await assert.rejects(async () => (await control.createFirstOwner("wrong", "a@b.de", "A", PASSWORD)), /setup code/);
    const owner = await control.createFirstOwner("setup-token-0123456789", "Owner@Example.com", "Olga", PASSWORD);
    assert.equal(owner.email, "owner@example.com");
    assert.equal((await control.roleIn(owner.id, 1)), "owner");
    await assert.rejects(async () => (await control.createFirstOwner("setup-token-0123456789", "x@y.de", "X", PASSWORD)), /already done/);
    assert.ok(!owner.password_hash.includes(PASSWORD));
  });

  test("sign-in checks the password and slows down guessing", async () => {
    await control.createFirstOwner("setup-token-0123456789", "o@x.de", "O", PASSWORD);
    assert.ok("user" in (await control.signIn("o@x.de", PASSWORD)));
    assert.ok("error" in (await control.signIn("o@x.de", "nope nope nope")));
    for (let i = 0; i < 10; i++) (await control.signIn("o@x.de", "wrong password"));
    assert.match(((await control.signIn("o@x.de", PASSWORD)) as { error: string }).error, /Too many/);
    await assert.rejects(async () => (await control.createInvite(1, "x@y.de", "member", 0, "member")), /Only owners and admins/);
  });

  test("invites, roles and the last owner", async () => {
    const owner = await control.createFirstOwner("setup-token-0123456789", "o@x.de", "O", PASSWORD);
    const token = await control.createInvite(1, "m@x.de", "viewer", owner.id, "owner");
    assert.equal((await control.readInvite(token))?.email, "m@x.de");
    const member = await control.acceptInvite(token, "Mia", "another long password");
    assert.equal((await control.roleIn(member.id, 1)), "viewer");
    assert.equal((await control.readInvite(token)), null, "an invite works once");
    await assert.rejects(async () => (await control.setRole(1, owner.id, "member", "owner")), /at least one owner/);
    await assert.rejects(async () => (await control.setRole(1, member.id, "owner", "admin")), /Only an owner/);
    await control.setRole(1, member.id, "member", "owner");
    const session = await control.createSession(member.id);
    assert.equal((await control.sessionTenant(session))?.role, "member");
    await control.removeMember(1, member.id, "owner");
    assert.equal((await control.sessionTenant(session)), null, "removing a member ends their sessions");
  });
});

describe("passwords", () => {
  const NEW = "a brand new password";
  const signedUp = () => control.createFirstOwner("setup-token-0123456789", "o@x.de", "O", PASSWORD);

  test("a forgotten password: the link works once, signs out other devices and lifts the lock", async () => {
    const owner = await signedUp();
    const old = await control.createSession(owner.id);
    for (let i = 0; i < 10; i++) await control.signIn("o@x.de", "wrong password");
    const first = (await control.startPasswordReset(" O@x.de "))!.token;
    const second = (await control.startPasswordReset("o@x.de"))!.token;
    await assert.rejects(() => control.finishPasswordReset(second, "short"), /10 characters/);
    await control.finishPasswordReset(second, NEW);
    assert.equal(await control.sessionTenant(old), null);
    assert.ok("user" in await control.signIn("o@x.de", NEW));
    assert.ok("error" in await control.signIn("o@x.de", PASSWORD));
    await assert.rejects(() => control.finishPasswordReset(second, NEW), /expired or was already used/);
    await assert.rejects(() => control.finishPasswordReset(first, NEW), /expired or was already used/, "older links stop too");
  });

  test("expired links, unknown emails and too many requests give nothing", async () => {
    await signedUp();
    assert.equal(await control.startPasswordReset("nobody@x.de"), null);
    const { token } = (await control.startPasswordReset("o@x.de"))!;
    await (await control.controlDb()).run("UPDATE password_resets SET expires_at = ?", ["2020-01-01T00:00:00.000Z"]);
    assert.equal(await control.readPasswordReset(token), null);
    await assert.rejects(() => control.finishPasswordReset(token, NEW), /expired/);
    await control.startPasswordReset("o@x.de"); await control.startPasswordReset("o@x.de");
    assert.equal(await control.startPasswordReset("o@x.de"), null, "three an hour");
  });

  test("the email goes to the account's own address, and only with Outlook connected", async () => {
    await signedUp();
    const sent: { to: string; body: string; keep?: boolean }[] = [];
    const send = async (to: string, _s: string, body: string, _p?: typeof fetch, keep?: boolean) => { sent.push({ to, body, keep }); };
    assert.equal(await mail.emailPasswordLink("o@x.de", ORIGIN, send), false);
    assert.equal(sent.length, 0);
    const connections = await import("../app/lib/connections.ts");
    const home = control.tenantFor((await control.workspaceById(1))!, null, "owner");
    await tenant.runAs(home, () => connections.writeConnection("microsoft.json", JSON.stringify({ account: "team@x.de" })));
    try {
      assert.equal(await mail.emailPasswordLink("nobody@x.de", ORIGIN, send), false);
      assert.equal(await mail.emailPasswordLink("o@x.de", ORIGIN, send), true);
    } finally { await tenant.runAs(home, () => connections.writeConnection("microsoft.json", null)); }
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, "o@x.de");
    assert.equal(sent[0].keep, false, "no copy in the shared mailbox's Sent folder");
    const token = /https:\/\/leads\.example\.com\/login\?reset=([\w-]+)/.exec(sent[0].body)![1];
    assert.equal((await control.readPasswordReset(token))?.email, "o@x.de");
  });

  test("changing it needs the current one", async () => {
    await signedUp();
    await assert.rejects(() => control.changePassword("o@x.de", "not this one", NEW), /current password is wrong/);
    await control.changePassword("o@x.de", PASSWORD, NEW);
    assert.ok("user" in await control.signIn("o@x.de", NEW));
  });

  test("the sign-in page's route: a used link says so, a good one signs in", async () => hostedAsync(async () => {
    await signedUp();
    const { token } = (await control.startPasswordReset("o@x.de"))!;
    assert.equal((await (await authRoute.GET(req(`/api/auth?reset=${token}`))).json()).reset.email, "o@x.de");
    const done = await authRoute.POST(req("/api/auth", { body: { action: "reset_password", reset: token, password: NEW } }));
    assert.equal(done.status, 200);
    assert.equal((await control.sessionTenant(decodeURIComponent(cookieOf(done).split("=")[1])))?.user?.email, "o@x.de");
    assert.equal((await (await authRoute.GET(req(`/api/auth?reset=${token}`))).json()).reset.email, "");
    assert.equal((await authRoute.POST(req("/api/auth", { body: { action: "change_password", current: NEW, password: PASSWORD } }))).status, 401);
  }));
});

describe("phone", () => {
  test("every page is in the bottom bar or the menu, once", async () => {
    const nav = await import("../app/components/navigation.ts");
    const all = nav.navigation.flatMap(g => g.items.map(i => i.href)).sort();
    assert.deepEqual([...nav.phoneBar.map(i => i.href), ...nav.phoneMenu.flatMap(g => g.items.map(i => i.href))].sort(), all);
  });
  test("videos are sent in parts when Safari asks for them", async () => {
    const { mediaResponse } = await import("../app/lib/media-response.ts");
    const ask = (range?: string) => mediaResponse(new Request(ORIGIN, { headers: range ? { range } : {} }), Buffer.from("0123456789"), { "Content-Type": "video/mp4" });
    const part = ask("bytes=0-1");
    assert.equal(part.status, 206);
    assert.equal(part.headers.get("content-range"), "bytes 0-1/10");
    assert.equal(await part.text(), "01");
    assert.equal(await ask("bytes=-3").text(), "789");
    assert.equal(ask("bytes=99-").status, 416);
    assert.equal((await ask().text()).length, 10);
  });
});

describe("workspaces", () => {
  test("each workspace has its own database and folder", async () => {
    const b = await control.createWorkspace("Bäckerei Schmidt GmbH", null);
    assert.equal(b.slug, "backerei-schmidt-gmbh");
    const asB = control.tenantFor(b, null, "owner");
    (await tenant.runAs(asB, async () => (await db.insertImportedProspects([{ lead_number: "imp-" + "b".repeat(24), company: "Only in B" }]))));
    assert.equal((await db.listProspects()).some(p => p.company === "Only in B"), false);
    assert.equal((await tenant.runAs(asB, async () => (await db.listProspects()).length)), 1);
    assert.notEqual(tenant.runAs(asB, () => db.workspaceDir()), db.workspaceDir());
    assert.ok(existsSync(control.workspaceDbFile(b.slug)));
  });

  test("settings: own values win; other workspaces do not inherit the server's keys", async () => {
    process.env.OPENROUTER_API_KEY = "server-key";
    process.env.OPENROUTER_MODEL = "server-model";
    const b = await control.createWorkspace("Client B", null);
    const asB = control.tenantFor(b, null, "owner");
    assert.equal(settings.setting("OPENROUTER_API_KEY"), "server-key", "the default workspace uses .env.local");
    assert.equal(tenant.runAs(asB, () => settings.setting("OPENROUTER_API_KEY")), undefined);
    assert.equal(tenant.runAs(asB, () => settings.setting("OPENROUTER_MODEL")), "server-model", "app-level settings are shared");
    (await tenant.runAs(asB, async () => (await settings.saveSetting("OPENROUTER_API_KEY", "client-b-key"))));
    assert.equal(tenant.runAs(asB, () => settings.setting("OPENROUTER_API_KEY")), "client-b-key");
    const raw = tenant.runAs(asB, () => db.openSqlite().prepare("SELECT value FROM workspace_settings WHERE key = 'OPENROUTER_API_KEY'").get() as { value: string });
    assert.match(raw.value, /^enc:v1:/);
    assert.ok(!raw.value.includes("client-b-key"));
    const env = tenant.runAs(asB, () => settings.workerEnv());
    assert.equal(env.OPENROUTER_API_KEY, "client-b-key");
    assert.equal(env.LEAD_HUNTER_DB, control.workspaceDbFile(b.slug));
    assert.equal(env.LEAD_HUNTER_SECRET_KEY, undefined);
    assert.equal((await tenant.runAs(asB, async () => (await settings.listSettings()))).find(s => s.key === "OPENROUTER_API_KEY")?.value, "", "secrets are never shown");
    delete process.env.OPENROUTER_API_KEY; delete process.env.OPENROUTER_MODEL;
  });
});

describe("guard", () => {
  test("local mode answers localhost in development only", async () => {
    const local = (host: string) => new Request(`http://${host}/api/x`, { headers: { host } });
    const before = process.env.NODE_ENV;
    (process.env as Record<string, string>).NODE_ENV = "production";
    assert.equal((await guard.resolveTenant(local("localhost:3200"))), null);
    (process.env as Record<string, string>).NODE_ENV = "development";
    assert.equal((await guard.resolveTenant(local("localhost:3200")))?.slug, "default");
    assert.equal((await guard.resolveTenant(local("evil.example.com"))), null);
    (process.env as Record<string, string | undefined>).NODE_ENV = before;
  });

  test("hosted mode: sign in, use the session, viewers cannot write, writes are audited", async () => {
    await hostedAsync(async () => {
      assert.equal((await guard.resolveTenant(req("/api/analytics"))), null);
      const setup = await authRoute.POST(req("/api/auth", { body: { action: "setup", setup_token: "setup-token-0123456789", email: "o@x.de", name: "O", password: PASSWORD } }));
      assert.equal(setup.status, 200, await setup.clone().text());
      assert.match(String(setup.headers.get("set-cookie")), /HttpOnly; SameSite=Lax; Max-Age=\d+; Secure/);
      const login = await authRoute.POST(req("/api/auth", { body: { action: "login", email: "o@x.de", password: PASSWORD } }));
      const cookie = cookieOf(login);
      assert.equal((await workspaceRoute.GET(req("/api/workspace", { cookie }))).status, 200);

      // Cross-site requests are refused even with a valid cookie.
      const evil = new Request(`${ORIGIN}/api/workspace`, { headers: { host: "leads.example.com", origin: "https://evil.example", cookie } });
      assert.ok([401, 403].includes((await workspaceRoute.GET(evil)).status));

      const invite = await workspaceRoute.POST(req("/api/workspace", { cookie, body: { action: "invite", email: "v@x.de", role: "viewer" } }));
      const link = new URL((await invite.json()).link);
      const joined = await authRoute.POST(req("/api/auth", { body: { action: "accept_invite", invite: link.searchParams.get("invite"), name: "V", password: "viewer password 1" } }));
      const viewer = cookieOf(joined);
      assert.equal((await workspaceRoute.GET(req("/api/workspace", { cookie: viewer }))).status, 200);
      const denied = await workspaceRoute.POST(req("/api/workspace", { cookie: viewer, body: { action: "rename", name: "Hacked" } }));
      assert.equal(denied.status, 403);
      assert.match((await denied.json()).error, /only view/);
      assert.ok((await control.auditLog(1)).some(a => a.action === "POST /api/workspace" && a.user_email === "o@x.de"));

      const out = await authRoute.POST(req("/api/auth", { cookie, body: { action: "logout" } }));
      assert.equal(out.status, 200);
      assert.equal((await workspaceRoute.GET(req("/api/workspace", { cookie }))).status, 401);
    });
  });
});
