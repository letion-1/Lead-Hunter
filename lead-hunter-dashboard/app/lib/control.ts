// Phase 9: workspaces, users, roles, sessions, invites and the audit log, kept in the
// control database. Each workspace's business data is in its own SQLite file.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { defaultDatabaseFile, now, rootDir } from "./db";
import { CONTROL_SCHEMA, CONTROL_TABLES, ddlText, postgresDb, sqliteDb, usePostgres, type Db } from "./sql";
import { atLeast, currentTenant, type Role, type Tenant, type TenantUser } from "./tenant";

export type Workspace = { id: number; slug: string; name: string; created_at: string };
export type Member = { user_id: number; email: string; name: string; role: Role; created_at: string; last_login_at: string };

const SESSION_DAYS = 14;
const INVITE_DAYS = 7;
const RESET_MINUTES = 30;
const MAX_RESETS = 3; // links per email, per hour
const MAX_FAILED_LOGINS = 10; // per email, per 15 minutes

/** Where all workspaces live: next to the default database (lead_data/ normally). */
export const dataRoot = () => process.env.LEAD_HUNTER_DATA_ROOT || path.dirname(path.resolve(defaultDatabaseFile()));
export const controlFile = () => process.env.LEAD_HUNTER_CONTROL_DB || path.join(dataRoot(), "control.db");

type Holder = typeof globalThis & { __leadHunterControl?: { file: string; db: DatabaseSync }; __leadHunterControlPg?: Db; __leadHunterControlSeeded?: boolean };
function openControlSqlite(): DatabaseSync {
  const holder = globalThis as Holder;
  const file = controlFile();
  if (holder.__leadHunterControl?.file === file) return holder.__leadHunterControl.db;
  holder.__leadHunterControl?.db.close();
  mkdirSync(path.dirname(file), { recursive: true });
  const { DatabaseSync: Sqlite } = process.getBuiltinModule("node:sqlite") as typeof import("node:sqlite");
  const db = new Sqlite(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON;");
  db.exec(ddlText("control"));
  // The default workspace is the existing single-business data (lead_data/lead_hunter.db).
  db.prepare("INSERT OR IGNORE INTO workspaces (id, slug, name, created_at) VALUES (1, 'default', ?, ?)")
    .run(process.env.LEAD_HUNTER_WORKSPACE_NAME || "INTRIGUE Studios", now());
  holder.__leadHunterControl = { file, db };
  return db;
}

/** The control database: SQLite file locally, the lh_control schema on Postgres. */
export async function controlDb(): Promise<Db> {
  if (!usePostgres()) return sqliteDb(openControlSqlite, `sqlite:${controlFile()}`);
  const holder = globalThis as Holder;
  if (!holder.__leadHunterControlPg) holder.__leadHunterControlPg = postgresDb(CONTROL_SCHEMA, CONTROL_TABLES, "control");
  const db = holder.__leadHunterControlPg;
  if (!holder.__leadHunterControlSeeded) {
    await db.run("INSERT OR IGNORE INTO workspaces (id, slug, name, created_at) VALUES (1, 'default', ?, ?)", [process.env.LEAD_HUNTER_WORKSPACE_NAME || "INTRIGUE Studios", now()]);
    // Keep the id sequence ahead of the seeded row.
    await db.exec(`SELECT setval(pg_get_serial_sequence('"${CONTROL_SCHEMA}".workspaces', 'id'), GREATEST((SELECT MAX(id) FROM "${CONTROL_SCHEMA}".workspaces), 1))`);
    holder.__leadHunterControlSeeded = true;
  }
  return db;
}
export function closeControlDb(): void {
  const holder = globalThis as Holder;
  holder.__leadHunterControl?.db.close();
  holder.__leadHunterControl = undefined;
  holder.__leadHunterControlPg = undefined;
  holder.__leadHunterControlSeeded = undefined;
}

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const plain = <T>(row: unknown) => ({ ...(row as object) }) as T;
export const normalEmail = (email: string) => email.trim().toLowerCase();
const isEmail = (email: string) => /^[^\s@]{1,64}@[^\s@]{1,190}\.[a-z]{2,}$/i.test(email);

// ------------------------------------------------------------------ workspaces
export function workspaceDbFile(slug: string): string {
  if (slug === "default") return path.resolve(defaultDatabaseFile());
  if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(slug)) throw new Error("Invalid workspace.");
  return path.join(dataRoot(), "workspaces", slug, "lead_hunter.db");
}
export async function workspaceById(id: number): Promise<Workspace | null> {
  const row = await (await controlDb()).get("SELECT * FROM workspaces WHERE id = ?", [id]);
  return row ? workspaceRow(row) : null;
}
export async function workspaceBySlug(slug: string): Promise<Workspace | null> {
  if (!slug) return null;
  const row = await (await controlDb()).get("SELECT * FROM workspaces WHERE slug = ?", [slug]);
  return row ? workspaceRow(row) : null;
}
export async function listWorkspaces(): Promise<Workspace[]> {
  return (await (await controlDb()).all("SELECT * FROM workspaces ORDER BY id")).map(workspaceRow);
}
const workspaceRow = (row: unknown) => { const w = plain<Workspace>(row); return { ...w, id: Number(w.id) }; };
export async function slugify(name: string): Promise<string> {
  const base = name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "workspace";
  const start = /^[a-z0-9]/.test(base) ? base : `w${base}`;
  let slug = start.length >= 2 ? start : `${start}0`;
  for (let i = 2; (await workspaceBySlug(slug)) || slug === "default"; i++) slug = `${start.slice(0, 26)}-${i}`;
  return slug;
}
export async function createWorkspace(name: string, ownerId: number | null): Promise<Workspace> {
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new Error("Give the workspace a name.");
  const db = await controlDb();
  const row = await db.get<{ id: number }>("INSERT INTO workspaces (slug, name, created_at) VALUES (?, ?, ?) RETURNING id", [await slugify(clean), clean, now()]);
  const workspace = await workspaceById(Number(row?.id)) as Workspace;
  if (ownerId) await db.run("INSERT INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, ?, 'owner', ?)", [ownerId, workspace.id, now()]);
  return workspace;
}
export async function renameWorkspace(id: number, name: string): Promise<void> {
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new Error("Give the workspace a name.");
  await (await controlDb()).run("UPDATE workspaces SET name = ? WHERE id = ?", [clean, id]);
}

/** The tenant for a workspace, as a given user and role. */
export function tenantFor(workspace: Workspace, user: TenantUser | null, role: Role): Tenant {
  return { workspaceId: workspace.id, slug: workspace.slug, name: workspace.name, dbFile: workspaceDbFile(workspace.slug), user, role };
}

// ------------------------------------------------------------------ users and passwords
export function hashPassword(password: string): string {
  const salt = randomBytes(16);
  const key = scryptSync(password, salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return `scrypt$32768$${salt.toString("base64")}$${key.toString("base64")}`;
}
export function verifyPassword(password: string, stored: string): boolean {
  const [scheme, n, salt, key] = stored.split("$");
  if (scheme !== "scrypt" || !salt || !key) return false;
  const expected = Buffer.from(key, "base64");
  const actual = scryptSync(password, Buffer.from(salt, "base64"), expected.length, { N: Number(n), r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}
export function passwordProblem(password: string): string | null {
  if (password.length < 10) return "Use at least 10 characters.";
  if (password.length > 200) return "That password is too long.";
  if (/^(.)\1+$/.test(password) || /^(0123456789|1234567890|password)/i.test(password)) return "That password is too easy to guess.";
  return null;
}

type UserRow = { id: number; email: string; name: string; password_hash: string; created_at: string; last_login_at: string };
export async function userByEmail(email: string): Promise<UserRow | null> {
  const row = await (await controlDb()).get("SELECT * FROM users WHERE email = ?", [normalEmail(email)]);
  if (!row) return null;
  const user = plain<UserRow>(row);
  return { ...user, id: Number(user.id) };
}
export const userCount = async () => Number((await (await controlDb()).get<{ n: number }>("SELECT COUNT(*) AS n FROM users"))?.n || 0);

async function upsertUser(email: string, name: string, password: string): Promise<UserRow> {
  const address = normalEmail(email);
  if (!isEmail(address)) throw new Error("Enter a valid email address.");
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const db = await controlDb();
  const existing = await userByEmail(address);
  if (existing?.password_hash) throw new Error("This email already has an account. Sign in instead.");
  if (existing) await db.run("UPDATE users SET name = ?, password_hash = ? WHERE id = ?", [name.trim().slice(0, 80), hashPassword(password), existing.id]);
  else await db.run("INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)", [address, name.trim().slice(0, 80), hashPassword(password), now()]);
  return await userByEmail(address) as UserRow;
}

/** First start of a hosted install: the setup token creates the owner of the default workspace. */
export async function createFirstOwner(setupToken: string, email: string, name: string, password: string): Promise<UserRow> {
  const expected = process.env.LEAD_HUNTER_SETUP_TOKEN || "";
  if (await userCount() > 0) throw new Error("Setup is already done. Sign in instead.");
  if (expected.length < 16 || hash(setupToken) !== hash(expected)) throw new Error("The setup code is wrong.");
  const user = await upsertUser(email, name, password);
  await (await controlDb()).run(`INSERT INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, 1, 'owner', ?)
    ON CONFLICT (user_id, workspace_id) DO UPDATE SET role = 'owner'`, [user.id, now()]);
  await audit(1, user.email, "setup", "First owner created");
  return user;
}

// ------------------------------------------------------------------ members and invites
export async function members(workspaceId: number): Promise<Member[]> {
  return (await (await controlDb()).all(`SELECT m.user_id, u.email, u.name, m.role, m.created_at, u.last_login_at
    FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at`, [workspaceId]))
    .map(row => { const m = plain<Member>(row); return { ...m, user_id: Number(m.user_id) }; });
}
export async function roleIn(userId: number, workspaceId: number): Promise<Role | null> {
  const row = await (await controlDb()).get<{ role: Role }>("SELECT role FROM memberships WHERE user_id = ? AND workspace_id = ?", [userId, workspaceId]);
  return row?.role || null;
}
export async function workspacesOf(userId: number): Promise<(Workspace & { role: Role })[]> {
  return (await (await controlDb()).all(`SELECT w.*, m.role FROM workspaces w JOIN memberships m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY w.name`, [userId]))
    .map(row => { const w = plain<Workspace & { role: Role }>(row); return { ...w, id: Number(w.id) }; });
}
const owners = async (workspaceId: number) => (await members(workspaceId)).filter(m => m.role === "owner").length;

/** Change a member's role. Only owners can make or unmake owners; the last owner stays. */
export async function setRole(workspaceId: number, userId: number, role: Role, actorRole: Role): Promise<void> {
  const current = await roleIn(userId, workspaceId);
  if (!current) throw new Error("Not a member of this workspace.");
  if ((role === "owner" || current === "owner") && actorRole !== "owner") throw new Error("Only an owner can change owners.");
  if (current === "owner" && role !== "owner" && await owners(workspaceId) <= 1) throw new Error("A workspace needs at least one owner.");
  await (await controlDb()).run("UPDATE memberships SET role = ? WHERE user_id = ? AND workspace_id = ?", [role, userId, workspaceId]);
}
export async function removeMember(workspaceId: number, userId: number, actorRole: Role): Promise<void> {
  const current = await roleIn(userId, workspaceId);
  if (!current) return;
  if (current === "owner" && actorRole !== "owner") throw new Error("Only an owner can remove an owner.");
  if (current === "owner" && await owners(workspaceId) <= 1) throw new Error("A workspace needs at least one owner.");
  const db = await controlDb();
  await db.run("DELETE FROM memberships WHERE user_id = ? AND workspace_id = ?", [userId, workspaceId]);
  await db.run("DELETE FROM sessions WHERE user_id = ? AND workspace_id = ?", [userId, workspaceId]);
}

/** Create an invite link token (shown once). Nothing is emailed. */
export async function createInvite(workspaceId: number, email: string, role: Exclude<Role, "owner">, invitedBy: number, actorRole: Role): Promise<string> {
  const address = normalEmail(email);
  if (!isEmail(address)) throw new Error("Enter a valid email address.");
  if (!atLeast(actorRole, "admin")) throw new Error("Only owners and admins can invite.");
  if (role === "admin" && actorRole !== "owner") throw new Error("Only an owner can invite an admin.");
  const existing = await userByEmail(address);
  if (existing && await roleIn(existing.id, workspaceId)) throw new Error("This person is already a member.");
  const token = randomBytes(24).toString("base64url");
  await (await controlDb()).run("INSERT INTO invites (token_hash, workspace_id, email, role, invited_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
    [hash(token), workspaceId, address, role, invitedBy, now(), new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString()]);
  return token;
}
type InviteRow = { token_hash: string; workspace_id: number; email: string; role: Role; expires_at: string; accepted_at: string };
export async function readInvite(token: string): Promise<(InviteRow & { workspace: string; has_account: boolean }) | null> {
  const row = await (await controlDb()).get("SELECT i.*, w.name AS workspace FROM invites i JOIN workspaces w ON w.id = i.workspace_id WHERE token_hash = ?", [hash(token)]);
  if (!row) return null;
  const invite = plain<InviteRow & { workspace: string }>(row);
  if (invite.accepted_at || invite.expires_at < now()) return null;
  return { ...invite, workspace_id: Number(invite.workspace_id), has_account: Boolean((await userByEmail(invite.email))?.password_hash) };
}
export async function pendingInvites(workspaceId: number) {
  return (await (await controlDb()).all("SELECT email, role, created_at, expires_at FROM invites WHERE workspace_id = ? AND accepted_at = '' AND expires_at > ? ORDER BY created_at DESC",
    [workspaceId, now()])).map(row => plain<{ email: string; role: Role; created_at: string; expires_at: string }>(row));
}
/** Accept an invite: new people choose a password; existing users confirm theirs. */
export async function acceptInvite(token: string, name: string, password: string): Promise<UserRow> {
  const invite = await readInvite(token);
  if (!invite) throw new Error("This invite link is invalid or has expired.");
  const existing = await userByEmail(invite.email);
  let user: UserRow;
  if (existing?.password_hash) {
    if (!verifyPassword(password, existing.password_hash)) throw new Error("Wrong password for this account.");
    user = existing;
  } else user = await upsertUser(invite.email, name, password);
  const db = await controlDb();
  await db.run("INSERT OR IGNORE INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, ?, ?, ?)", [user.id, invite.workspace_id, invite.role, now()]);
  await db.run("UPDATE invites SET accepted_at = ? WHERE token_hash = ?", [now(), invite.token_hash]);
  await audit(invite.workspace_id, user.email, "invite_accepted", invite.role);
  return user;
}

// ------------------------------------------------------------------ sign-in and sessions
async function tooManyAttempts(email: string): Promise<boolean> {
  const since = new Date(Date.now() - 15 * 60_000).toISOString();
  const row = await (await controlDb()).get<{ n: number }>("SELECT COUNT(*) AS n FROM login_attempts WHERE key = ? AND at > ?", [normalEmail(email), since]);
  return Number(row?.n || 0) >= MAX_FAILED_LOGINS;
}

/** Check email and password. Returns the user, or an error message. */
export async function signIn(email: string, password: string): Promise<{ user: UserRow } | { error: string }> {
  const address = normalEmail(email);
  if (await tooManyAttempts(address)) return { error: "Too many attempts. Wait 15 minutes and try again." };
  const user = await userByEmail(address);
  // Hash anyway for unknown users so timing does not reveal who has an account.
  const ok = user?.password_hash ? verifyPassword(password, user.password_hash) : (verifyPassword(password, hashPassword("x".repeat(12))), false);
  const db = await controlDb();
  if (!ok || !user) {
    await db.run("INSERT INTO login_attempts (key, at) VALUES (?, ?)", [address, now()]);
    return { error: "Wrong email or password." };
  }
  await db.run("DELETE FROM login_attempts WHERE key = ?", [address]);
  await db.run("UPDATE users SET last_login_at = ? WHERE id = ?", [now(), user.id]);
  return { user };
}

// ------------------------------------------------------------------ passwords: forgotten or changed
/**
 * A one-time link token for a forgotten password, or null when there is no such account or it
 * asked too often. The caller must answer the visitor the same way in every case.
 */
export async function startPasswordReset(email: string): Promise<{ token: string; user: UserRow } | null> {
  const user = await userByEmail(email);
  if (!user?.password_hash) return null;
  const db = await controlDb();
  const key = `reset:${user.email}`;
  const since = new Date(Date.now() - 60 * 60_000).toISOString();
  const asked = await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM login_attempts WHERE key = ? AND at > ?", [key, since]);
  if (Number(asked?.n || 0) >= MAX_RESETS) return null;
  await db.run("INSERT INTO login_attempts (key, at) VALUES (?, ?)", [key, now()]);
  await db.run("DELETE FROM password_resets WHERE expires_at < ?", [now()]);
  const token = randomBytes(32).toString("base64url");
  await db.run("INSERT INTO password_resets (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)",
    [hash(token), user.id, now(), new Date(Date.now() + RESET_MINUTES * 60_000).toISOString()]);
  return { token, user };
}
export async function readPasswordReset(token: string): Promise<{ user_id: number; email: string } | null> {
  if (!token || token.length > 200) return null;
  const row = await (await controlDb()).get<{ user_id: number; email: string; expires_at: string }>(
    "SELECT r.user_id, r.expires_at, u.email FROM password_resets r JOIN users u ON u.id = r.user_id WHERE r.token_hash = ?", [hash(token)]);
  return row && row.expires_at > now() ? { user_id: Number(row.user_id), email: row.email } : null;
}
/** Store a new password. Every device is signed out and every open reset link stops working. */
async function setPassword(userId: number, email: string, password: string): Promise<void> {
  const db = await controlDb();
  await db.run("UPDATE users SET password_hash = ? WHERE id = ?", [hashPassword(password), userId]);
  await db.run("DELETE FROM sessions WHERE user_id = ?", [userId]);
  await db.run("DELETE FROM password_resets WHERE user_id = ?", [userId]);
  await db.run("DELETE FROM login_attempts WHERE key = ?", [normalEmail(email)]);
}
export async function finishPasswordReset(token: string, password: string): Promise<{ id: number; email: string }> {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const reset = await readPasswordReset(token);
  // Deleting the link is what claims it, so two clicks at once cannot both use it.
  if (!reset || !(await (await controlDb()).run("DELETE FROM password_resets WHERE token_hash = ?", [hash(token)])).changes) {
    throw new Error("This link has expired or was already used. Ask for a new one.");
  }
  await setPassword(reset.user_id, reset.email, password);
  return { id: reset.user_id, email: reset.email };
}
export async function changePassword(email: string, current: string, password: string): Promise<{ id: number }> {
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const checked = await signIn(email, current);
  if ("error" in checked) throw new Error(checked.error.startsWith("Wrong") ? "The current password is wrong." : checked.error);
  await setPassword(checked.user.id, checked.user.email, password);
  return { id: checked.user.id };
}

export async function createSession(userId: number, workspaceId?: number): Promise<string> {
  const spaces = await workspacesOf(userId);
  const workspace = spaces.find(w => w.id === workspaceId) || spaces[0];
  if (!workspace) throw new Error("This account is not a member of any workspace yet.");
  const token = randomBytes(32).toString("base64url");
  const db = await controlDb();
  await db.run("DELETE FROM sessions WHERE expires_at < ?", [now()]);
  await db.run("INSERT INTO sessions (token_hash, user_id, workspace_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)",
    [hash(token), userId, workspace.id, now(), new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString()]);
  return token;
}
export const sessionMaxAge = () => SESSION_DAYS * 86_400;

/** The tenant for a session token, or null when it is unknown, expired or no longer a member. */
export async function sessionTenant(token: string): Promise<Tenant | null> {
  if (!token || token.length > 200) return null;
  const row = await (await controlDb()).get<{ workspace_id: number; expires_at: string; id: number; email: string; name: string }>(
    `SELECT s.workspace_id, s.expires_at, u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ?`, [hash(token)]);
  if (!row || row.expires_at < now()) return null;
  const role = await roleIn(Number(row.id), Number(row.workspace_id));
  const workspace = await workspaceById(Number(row.workspace_id));
  if (!role || !workspace) return null;
  return tenantFor(workspace, { id: Number(row.id), email: row.email, name: row.name }, role);
}
export async function switchSession(token: string, workspaceId: number): Promise<boolean> {
  const tenant = await sessionTenant(token);
  if (!tenant?.user || !await roleIn(tenant.user.id, workspaceId)) return false;
  await (await controlDb()).run("UPDATE sessions SET workspace_id = ? WHERE token_hash = ?", [workspaceId, hash(token)]);
  return true;
}
export async function endSession(token: string): Promise<void> {
  await (await controlDb()).run("DELETE FROM sessions WHERE token_hash = ?", [hash(token)]);
}

// ------------------------------------------------------------------ audit log
export async function audit(workspaceId: number, userEmail: string, action: string, detail = ""): Promise<void> {
  await (await controlDb()).run("INSERT INTO audit_log (workspace_id, user_email, action, detail, created_at) VALUES (?, ?, ?, ?, ?)",
    [workspaceId, userEmail.slice(0, 200), action.slice(0, 80), detail.slice(0, 500), now()]);
}
/** Log an action for the current request's workspace and user. */
export async function auditHere(action: string, detail = ""): Promise<void> {
  const tenant = currentTenant();
  await audit(tenant?.workspaceId || 1, tenant?.user?.email || "local", action, detail);
}
export async function auditLog(workspaceId: number, limit = 200) {
  return (await (await controlDb()).all("SELECT id, user_email, action, detail, created_at FROM audit_log WHERE workspace_id = ? ORDER BY id DESC LIMIT ?", [workspaceId, limit]))
    .map(row => { const r = plain<{ id: number; user_email: string; action: string; detail: string; created_at: string }>(row); return { ...r, id: Number(r.id) }; });
}
