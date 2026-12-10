// Phase 9: workspaces, users, roles, sessions, invites and the audit log, kept in the
// control database. Each workspace's business data is in its own SQLite file.
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { defaultDatabaseFile, now, rootDir } from "./db";
import { atLeast, currentTenant, type Role, type Tenant, type TenantUser } from "./tenant";

export type Workspace = { id: number; slug: string; name: string; created_at: string };
export type Member = { user_id: number; email: string; name: string; role: Role; created_at: string; last_login_at: string };

const SESSION_DAYS = 14;
const INVITE_DAYS = 7;
const MAX_FAILED_LOGINS = 10; // per email, per 15 minutes

/** Where all workspaces live: next to the default database (lead_data/ normally). */
export const dataRoot = () => process.env.LEAD_HUNTER_DATA_ROOT || path.dirname(path.resolve(defaultDatabaseFile()));
export const controlFile = () => process.env.LEAD_HUNTER_CONTROL_DB || path.join(dataRoot(), "control.db");

type Holder = typeof globalThis & { __leadHunterControl?: { file: string; db: DatabaseSync } };
export function controlDb(): DatabaseSync {
  const holder = globalThis as Holder;
  const file = controlFile();
  if (holder.__leadHunterControl?.file === file) return holder.__leadHunterControl.db;
  holder.__leadHunterControl?.db.close();
  mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 10000; PRAGMA foreign_keys = ON;");
  db.exec(readFileSync(path.join(rootDir, "db", "control.sql"), "utf8"));
  // The default workspace is the existing single-business data (lead_data/lead_hunter.db).
  db.prepare("INSERT OR IGNORE INTO workspaces (id, slug, name, created_at) VALUES (1, 'default', ?, ?)")
    .run(process.env.LEAD_HUNTER_WORKSPACE_NAME || "INTRIGUE Studios", now());
  holder.__leadHunterControl = { file, db };
  return db;
}
export function closeControlDb(): void {
  const holder = globalThis as Holder;
  holder.__leadHunterControl?.db.close();
  holder.__leadHunterControl = undefined;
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
export function workspaceById(id: number): Workspace | null {
  const row = controlDb().prepare("SELECT * FROM workspaces WHERE id = ?").get(id);
  return row ? plain<Workspace>(row) : null;
}
export function workspaceBySlug(slug: string): Workspace | null {
  const row = controlDb().prepare("SELECT * FROM workspaces WHERE slug = ?").get(slug);
  return row ? plain<Workspace>(row) : null;
}
export function listWorkspaces(): Workspace[] {
  return controlDb().prepare("SELECT * FROM workspaces ORDER BY id").all().map(row => plain<Workspace>(row));
}
export function slugify(name: string): string {
  const base = name.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 30) || "workspace";
  const start = /^[a-z0-9]/.test(base) ? base : `w${base}`;
  let slug = start.length >= 2 ? start : `${start}0`;
  for (let i = 2; workspaceBySlug(slug) || slug === "default"; i++) slug = `${start.slice(0, 26)}-${i}`;
  return slug;
}
export function createWorkspace(name: string, ownerId: number | null): Workspace {
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new Error("Give the workspace a name.");
  const db = controlDb();
  const result = db.prepare("INSERT INTO workspaces (slug, name, created_at) VALUES (?, ?, ?)").run(slugify(clean), clean, now());
  const workspace = workspaceById(Number(result.lastInsertRowid)) as Workspace;
  if (ownerId) db.prepare("INSERT INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, ?, 'owner', ?)").run(ownerId, workspace.id, now());
  return workspace;
}
export function renameWorkspace(id: number, name: string): void {
  const clean = name.trim().slice(0, 80);
  if (!clean) throw new Error("Give the workspace a name.");
  controlDb().prepare("UPDATE workspaces SET name = ? WHERE id = ?").run(clean, id);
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
export function userByEmail(email: string): UserRow | null {
  const row = controlDb().prepare("SELECT * FROM users WHERE email = ?").get(normalEmail(email));
  return row ? plain<UserRow>(row) : null;
}
export const userCount = () => (controlDb().prepare("SELECT COUNT(*) AS n FROM users").get() as { n: number }).n;

function upsertUser(email: string, name: string, password: string): UserRow {
  const address = normalEmail(email);
  if (!isEmail(address)) throw new Error("Enter a valid email address.");
  const problem = passwordProblem(password);
  if (problem) throw new Error(problem);
  const db = controlDb();
  const existing = userByEmail(address);
  if (existing?.password_hash) throw new Error("This email already has an account. Sign in instead.");
  if (existing) db.prepare("UPDATE users SET name = ?, password_hash = ? WHERE id = ?").run(name.trim().slice(0, 80), hashPassword(password), existing.id);
  else db.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES (?, ?, ?, ?)").run(address, name.trim().slice(0, 80), hashPassword(password), now());
  return userByEmail(address) as UserRow;
}

/** First start of a hosted install: the setup token creates the owner of the default workspace. */
export function createFirstOwner(setupToken: string, email: string, name: string, password: string): UserRow {
  const expected = process.env.LEAD_HUNTER_SETUP_TOKEN || "";
  if (userCount() > 0) throw new Error("Setup is already done. Sign in instead.");
  if (expected.length < 16 || hash(setupToken) !== hash(expected)) throw new Error("The setup code is wrong.");
  const user = upsertUser(email, name, password);
  controlDb().prepare("INSERT OR REPLACE INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, 1, 'owner', ?)").run(user.id, now());
  audit(1, user.email, "setup", "First owner created");
  return user;
}

// ------------------------------------------------------------------ members and invites
export function members(workspaceId: number): Member[] {
  return controlDb().prepare(`SELECT m.user_id, u.email, u.name, m.role, m.created_at, u.last_login_at
    FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? ORDER BY m.created_at`).all(workspaceId).map(row => plain<Member>(row));
}
export function roleIn(userId: number, workspaceId: number): Role | null {
  const row = controlDb().prepare("SELECT role FROM memberships WHERE user_id = ? AND workspace_id = ?").get(userId, workspaceId) as { role: Role } | undefined;
  return row?.role || null;
}
export function workspacesOf(userId: number): (Workspace & { role: Role })[] {
  return controlDb().prepare(`SELECT w.*, m.role FROM workspaces w JOIN memberships m ON m.workspace_id = w.id WHERE m.user_id = ? ORDER BY w.name`)
    .all(userId).map(row => plain<Workspace & { role: Role }>(row));
}
const owners = (workspaceId: number) => members(workspaceId).filter(m => m.role === "owner").length;

/** Change a member's role. Only owners can make or unmake owners; the last owner stays. */
export function setRole(workspaceId: number, userId: number, role: Role, actorRole: Role): void {
  const current = roleIn(userId, workspaceId);
  if (!current) throw new Error("Not a member of this workspace.");
  if ((role === "owner" || current === "owner") && actorRole !== "owner") throw new Error("Only an owner can change owners.");
  if (current === "owner" && role !== "owner" && owners(workspaceId) <= 1) throw new Error("A workspace needs at least one owner.");
  controlDb().prepare("UPDATE memberships SET role = ? WHERE user_id = ? AND workspace_id = ?").run(role, userId, workspaceId);
}
export function removeMember(workspaceId: number, userId: number, actorRole: Role): void {
  const current = roleIn(userId, workspaceId);
  if (!current) return;
  if (current === "owner" && actorRole !== "owner") throw new Error("Only an owner can remove an owner.");
  if (current === "owner" && owners(workspaceId) <= 1) throw new Error("A workspace needs at least one owner.");
  const db = controlDb();
  db.prepare("DELETE FROM memberships WHERE user_id = ? AND workspace_id = ?").run(userId, workspaceId);
  db.prepare("DELETE FROM sessions WHERE user_id = ? AND workspace_id = ?").run(userId, workspaceId);
}

/** Create an invite link token (shown once). Nothing is emailed. */
export function createInvite(workspaceId: number, email: string, role: Exclude<Role, "owner">, invitedBy: number, actorRole: Role): string {
  const address = normalEmail(email);
  if (!isEmail(address)) throw new Error("Enter a valid email address.");
  if (!atLeast(actorRole, "admin")) throw new Error("Only owners and admins can invite.");
  if (role === "admin" && actorRole !== "owner") throw new Error("Only an owner can invite an admin.");
  const existing = userByEmail(address);
  if (existing && roleIn(existing.id, workspaceId)) throw new Error("This person is already a member.");
  const token = randomBytes(24).toString("base64url");
  controlDb().prepare("INSERT INTO invites (token_hash, workspace_id, email, role, invited_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .run(hash(token), workspaceId, address, role, invitedBy, now(), new Date(Date.now() + INVITE_DAYS * 86_400_000).toISOString());
  return token;
}
type InviteRow = { token_hash: string; workspace_id: number; email: string; role: Role; expires_at: string; accepted_at: string };
export function readInvite(token: string): (InviteRow & { workspace: string; has_account: boolean }) | null {
  const row = controlDb().prepare("SELECT i.*, w.name AS workspace FROM invites i JOIN workspaces w ON w.id = i.workspace_id WHERE token_hash = ?").get(hash(token));
  if (!row) return null;
  const invite = plain<InviteRow & { workspace: string }>(row);
  if (invite.accepted_at || invite.expires_at < now()) return null;
  return { ...invite, has_account: Boolean(userByEmail(invite.email)?.password_hash) };
}
export function pendingInvites(workspaceId: number) {
  return controlDb().prepare("SELECT email, role, created_at, expires_at FROM invites WHERE workspace_id = ? AND accepted_at = '' AND expires_at > ? ORDER BY created_at DESC")
    .all(workspaceId, now()).map(row => plain<{ email: string; role: Role; created_at: string; expires_at: string }>(row));
}
/** Accept an invite: new people choose a password; existing users confirm theirs. */
export function acceptInvite(token: string, name: string, password: string): UserRow {
  const invite = readInvite(token);
  if (!invite) throw new Error("This invite link is invalid or has expired.");
  const existing = userByEmail(invite.email);
  let user: UserRow;
  if (existing?.password_hash) {
    if (!verifyPassword(password, existing.password_hash)) throw new Error("Wrong password for this account.");
    user = existing;
  } else user = upsertUser(invite.email, name, password);
  const db = controlDb();
  db.prepare("INSERT OR IGNORE INTO memberships (user_id, workspace_id, role, created_at) VALUES (?, ?, ?, ?)").run(user.id, invite.workspace_id, invite.role, now());
  db.prepare("UPDATE invites SET accepted_at = ? WHERE token_hash = ?").run(now(), invite.token_hash);
  audit(invite.workspace_id, user.email, "invite_accepted", invite.role);
  return user;
}

// ------------------------------------------------------------------ sign-in and sessions
function tooManyAttempts(email: string): boolean {
  const since = new Date(Date.now() - 15 * 60_000).toISOString();
  const row = controlDb().prepare("SELECT COUNT(*) AS n FROM login_attempts WHERE key = ? AND at > ?").get(normalEmail(email), since) as { n: number };
  return row.n >= MAX_FAILED_LOGINS;
}

/** Check email and password. Returns the user, or an error message. */
export function signIn(email: string, password: string): { user: UserRow } | { error: string } {
  const address = normalEmail(email);
  if (tooManyAttempts(address)) return { error: "Too many attempts. Wait 15 minutes and try again." };
  const user = userByEmail(address);
  // Hash anyway for unknown users so timing does not reveal who has an account.
  const ok = user?.password_hash ? verifyPassword(password, user.password_hash) : (verifyPassword(password, hashPassword("x".repeat(12))), false);
  if (!ok || !user) {
    controlDb().prepare("INSERT INTO login_attempts (key, at) VALUES (?, ?)").run(address, now());
    return { error: "Wrong email or password." };
  }
  controlDb().prepare("DELETE FROM login_attempts WHERE key = ?").run(address);
  controlDb().prepare("UPDATE users SET last_login_at = ? WHERE id = ?").run(now(), user.id);
  return { user };
}

export function createSession(userId: number, workspaceId?: number): string {
  const spaces = workspacesOf(userId);
  const workspace = spaces.find(w => w.id === workspaceId) || spaces[0];
  if (!workspace) throw new Error("This account is not a member of any workspace yet.");
  const token = randomBytes(32).toString("base64url");
  const db = controlDb();
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now());
  db.prepare("INSERT INTO sessions (token_hash, user_id, workspace_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?)")
    .run(hash(token), userId, workspace.id, now(), new Date(Date.now() + SESSION_DAYS * 86_400_000).toISOString());
  return token;
}
export const sessionMaxAge = () => SESSION_DAYS * 86_400;

/** The tenant for a session token, or null when it is unknown, expired or no longer a member. */
export function sessionTenant(token: string): Tenant | null {
  if (!token || token.length > 200) return null;
  const row = controlDb().prepare(`SELECT s.workspace_id, s.expires_at, u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE s.token_hash = ?`).get(hash(token)) as { workspace_id: number; expires_at: string; id: number; email: string; name: string } | undefined;
  if (!row || row.expires_at < now()) return null;
  const role = roleIn(row.id, row.workspace_id);
  const workspace = workspaceById(row.workspace_id);
  if (!role || !workspace) return null;
  return tenantFor(workspace, { id: row.id, email: row.email, name: row.name }, role);
}
export function switchSession(token: string, workspaceId: number): boolean {
  const tenant = sessionTenant(token);
  if (!tenant?.user || !roleIn(tenant.user.id, workspaceId)) return false;
  controlDb().prepare("UPDATE sessions SET workspace_id = ? WHERE token_hash = ?").run(workspaceId, hash(token));
  return true;
}
export function endSession(token: string): void {
  controlDb().prepare("DELETE FROM sessions WHERE token_hash = ?").run(hash(token));
}

// ------------------------------------------------------------------ audit log
export function audit(workspaceId: number, userEmail: string, action: string, detail = ""): void {
  controlDb().prepare("INSERT INTO audit_log (workspace_id, user_email, action, detail, created_at) VALUES (?, ?, ?, ?, ?)")
    .run(workspaceId, userEmail.slice(0, 200), action.slice(0, 80), detail.slice(0, 500), now());
}
/** Log an action for the current request's workspace and user. */
export function auditHere(action: string, detail = ""): void {
  const tenant = currentTenant();
  audit(tenant?.workspaceId || 1, tenant?.user?.email || "local", action, detail);
}
export function auditLog(workspaceId: number, limit = 200) {
  return controlDb().prepare("SELECT id, user_email, action, detail, created_at FROM audit_log WHERE workspace_id = ? ORDER BY id DESC LIMIT ?")
    .all(workspaceId, limit).map(row => plain<{ id: number; user_email: string; action: string; detail: string; created_at: string }>(row));
}
