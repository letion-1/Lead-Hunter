// Saves Supabase data traffic (egress). Pages that list every business used to download the
// whole table again on each look, page text included: several MB every few seconds while a
// search ran. In Postgres mode the rows are kept in this process's memory; each call only asks
// for every row's version (a few bytes) and downloads the rows that are new or changed.
//
// The version is Postgres's own (xmin + ctid): it changes on every write to the row, whoever
// makes it (the dashboard, the worker or Python), so a cached row is never out of date.
// Local mode (SQLite) reads the file directly, as before.
import { AsyncLocalStorage } from "node:async_hooks";
import { database } from "./db";
import { schemaFor, usePostgres } from "./sql";
import { currentTenant } from "./tenant";

type Row = Record<string, unknown>;
type Kept = Map<string, { version: string; row: Row }>;
const holder = globalThis as typeof globalThis & { __leadHunterRows?: Map<string, Kept> };
const MAX_TABLES = 60;
const CHUNK = 200;
const VERSION = "xmin::text || '/' || ctid::text";

/** Forget everything kept (tests). */
export const clearRowCache = () => { holder.__leadHunterRows = undefined; };

/**
 * All rows of a workspace table, in the order of `tail`.
 * key: its primary key. tail: WHERE / ORDER BY / LIMIT, as plain SQL without parameters.
 * columns: only these (give each choice its own `name`). keys: only these rows.
 */
export async function cachedRows<T = Row>(table: string, key: string,
  options: { tail?: string; columns?: string; name?: string; keys?: Set<string> } = {}): Promise<T[]> {
  const db = database();
  const { tail = "", columns = "*", name = "", keys } = options;
  const wanted = (rows: Row[]) => keys ? rows.filter(row => keys.has(String(row[key]))) : rows;
  if (!usePostgres()) return wanted(await db.all<Row>(`SELECT ${columns} FROM ${table} ${tail}`)) as T[];

  const all = (holder.__leadHunterRows ??= new Map());
  const id = `${schemaFor(currentTenant()?.slug || "default")}.${table}.${name}`;
  const kept: Kept = all.get(id) || new Map();
  // Most recently used last, so the table nobody asked for longest is dropped first.
  all.delete(id);
  all.set(id, kept);
  if (all.size > MAX_TABLES) all.delete(all.keys().next().value!);

  const current = (await db.all<{ k: string | number; v: string }>(`SELECT ${key} AS k, ${VERSION} AS v FROM ${table} ${tail}`))
    .filter(row => !keys || keys.has(String(row.k)));
  const result = new Map<string, Row>();
  const missing: (string | number)[] = [];
  for (const { k, v } of current) {
    const have = kept.get(String(k));
    if (have?.version === v) result.set(String(k), have.row); else missing.push(k);
  }
  for (let i = 0; i < missing.length; i += CHUNK) {
    const part = missing.slice(i, i + CHUNK);
    const rows = await db.all<Row>(`SELECT ${key} AS lh_key, ${VERSION} AS lh_version, ${columns} FROM ${table} WHERE ${key} IN (${part.map(() => "?").join(", ")})`, part);
    for (const { lh_key, lh_version, ...row } of rows) {
      kept.set(String(lh_key), { version: String(lh_version), row });
      result.set(String(lh_key), row);
    }
  }
  // Deleted rows leave the memory too (only when the whole table was looked at).
  if (!tail.includes("WHERE") && !tail.includes("LIMIT") && !keys) {
    const alive = new Set(current.map(row => String(row.k)));
    for (const k of kept.keys()) if (!alive.has(k)) kept.delete(k);
  }
  return current.flatMap(({ k }) => { const row = result.get(String(k)); return row ? [{ ...row }] : []; }) as T[];
}

// ------------------------------------------------------------------ one read per request
// A list page that checks every business calls the same helpers over and over (the business,
// its research, its draft...). Inside readOnce() each of those is read once. Only for requests
// that change nothing: inside it, a value read before a write would still be the old one.
const reads = ((globalThis as { __leadHunterReads?: AsyncLocalStorage<Map<string, Promise<unknown>>> }).__leadHunterReads ??= new AsyncLocalStorage());

export const readOnce = <T>(work: () => Promise<T>): Promise<T> => reads.run(new Map(), work);
export function remember<T>(key: string, load: () => Promise<T>): Promise<T> {
  const seen = reads.getStore();
  if (!seen) return load();
  let found = seen.get(key) as Promise<T> | undefined;
  if (!found) { found = load(); seen.set(key, found); }
  return found;
}
/** Put a value there that was already read for the whole list. */
export const known = (key: string, value: unknown): void => { reads.getStore()?.set(key, Promise.resolve(value)); };
