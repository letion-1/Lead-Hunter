// The do-not-contact list: email addresses and whole domains that are never emailed.
// Opt-out replies, complaints and manual additions all land here. Nothing ever removes
// an entry automatically; only a person can, on the Connections page.
import { database, now } from "./db";

export type Blocked = { value: string; kind: "email" | "domain"; reason: string; lead_number: string; added_by: string; added_at: string };

const EMAIL = /^[^\s@<>()",;:]+@[a-z0-9-]+(\.[a-z0-9-]+)+$/i;

export function normalEmail(value: string): string {
  return value.trim().toLowerCase();
}
export function isEmail(value: string): boolean {
  return value.length <= 254 && EMAIL.test(value.trim());
}
export function domainOf(email: string): string {
  return normalEmail(email).split("@")[1] || "";
}

/** Accepts an email address or a bare domain such as example.de (or @example.de). */
export function parseEntry(raw: string): { value: string; kind: "email" | "domain" } | null {
  const value = normalEmail(raw).replace(/^@/, "").replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
  if (isEmail(value)) return { value, kind: "email" };
  if (/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(value) && value.length <= 253) return { value, kind: "domain" };
  return null;
}

/** The entry that blocks this address, or null. */
export async function blockedBy(email: string): Promise<Blocked | null> {
  const address = normalEmail(email);
  const row = await database().get("SELECT * FROM do_not_contact WHERE value = ? OR value = ? ORDER BY kind LIMIT 1", [address, domainOf(address)]);
  return row ? { ...(row as object) } as Blocked : null;
}

export async function addDoNotContact(raw: string, reason: string, leadNumber: string, actor: string): Promise<Blocked | null> {
  const entry = parseEntry(raw);
  if (!entry) return null;
  const row: Blocked = { ...entry, reason: reason.slice(0, 300), lead_number: leadNumber, added_by: actor, added_at: now() };
  await database().run(`INSERT INTO do_not_contact (value, kind, reason, lead_number, added_by, added_at)
    VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(value) DO NOTHING`, [row.value, row.kind, row.reason, row.lead_number, row.added_by, row.added_at]);
  return await blockedBy(entry.kind === "email" ? entry.value : `x@${entry.value}`);
}

export async function removeDoNotContact(value: string): Promise<boolean> {
  return (await database().run("DELETE FROM do_not_contact WHERE value = ?", [normalEmail(value)])).changes > 0;
}

export async function listDoNotContact(): Promise<Blocked[]> {
  return (await database().all("SELECT * FROM do_not_contact ORDER BY added_at DESC")).map(row => ({ ...(row as object) }) as Blocked);
}
