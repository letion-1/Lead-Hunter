// Copy your local Lead Hunter data (SQLite) to Supabase Postgres and Storage.
//
//   cd lead-hunter-dashboard
//   npm run migrate:supabase            (reads .env.local; DATABASE_URL must point at Supabase)
//   npm run migrate:supabase -- --dry-run
//
// Copies the control database (workspaces, users, roles, audit log) and every workspace's
// tables, then the small files the dashboard reads (discovery and research status, the
// latest discovery results, the contacts file, connected accounts) and the social media.
// Nothing local is changed or deleted. Rows that already exist in Postgres are skipped,
// so running it twice is safe.
import { existsSync, readdirSync, readFileSync, statSync, mkdirSync, copyFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { controlDb, controlFile, tenantFor, workspaceDbFile, type Workspace } from "../app/lib/control";
import { writeConnection } from "../app/lib/connections";
import { database } from "../app/lib/db";
import { diskPath, uploadMedia, writeStored } from "../app/lib/files";
import { CONTROL_TABLES, schemaFor, usePostgres, WORKSPACE_TABLES, type Db, type Params } from "../app/lib/sql";
import { runAs } from "../app/lib/tenant";

const dryRun = process.argv.includes("--dry-run");
if (!usePostgres()) {
  console.error("Set DATABASE_URL (your Supabase connection string) first. See the README: Hosting on Vercel and Supabase.");
  process.exit(1);
}

type Row = Record<string, unknown>;
const tableExists = (db: DatabaseSync, table: string) =>
  Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(table));

async function pgColumns(db: Db, schema: string, table: string): Promise<Set<string>> {
  const rows = await db.all<{ column_name: string }>(
    "SELECT column_name FROM information_schema.columns WHERE table_schema = ? AND table_name = ?", [schema, table]);
  return new Set(rows.map(row => row.column_name));
}

/** Copy one table's rows; existing rows (same key) are left alone. */
async function copyTable(source: DatabaseSync, target: Db, schema: string, table: string): Promise<number> {
  if (!tableExists(source, table)) return 0;
  const wanted = await pgColumns(target, schema, table);
  const rows = source.prepare(`SELECT * FROM ${table}`).all() as Row[];
  if (!rows.length) return 0;
  const columns = Object.keys(rows[0]).filter(column => wanted.has(column));
  let copied = 0;
  if (dryRun) return rows.length;
  await target.tx(async db => {
    for (const row of rows) {
      const values = columns.map(column => {
        const value = row[column];
        return typeof value === "bigint" ? Number(value) : value as Params[number];
      });
      const result = await db.run(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")}) ON CONFLICT DO NOTHING`, values);
      copied += result.changes;
    }
  });
  // Keep generated ids ahead of the copied ones.
  if (wanted.has("id")) {
    await target.exec(`SELECT setval(pg_get_serial_sequence('"${schema}".${table}', 'id'), GREATEST((SELECT COALESCE(MAX(id), 0) FROM "${schema}".${table}), 1))`);
  }
  return copied;
}

function walk(dir: string): string[] {
  if (!existsSync(dir)) return [];
  return readdirSync(dir).flatMap(name => {
    const full = path.join(dir, name);
    return statSync(full).isDirectory() ? walk(full) : [full];
  });
}

async function copyFiles(folder: string): Promise<{ files: number; media: number }> {
  let files = 0;
  let media = 0;
  const text = async (rel: string) => {
    const file = path.join(folder, ...rel.split("/"));
    if (!existsSync(file)) return;
    if (!dryRun) await writeStored(rel, readFileSync(file, "utf8"));
    files++;
  };
  await text("discovery_jobs/latest.json");
  try {
    const latest = JSON.parse(readFileSync(path.join(folder, "discovery_jobs", "latest.json"), "utf8")) as { id?: string };
    if (latest.id && /^[a-f0-9-]{36}$/i.test(latest.id)) await text(`discovery_jobs/${latest.id}/leads.csv`);
  } catch { /* no discovery yet */ }
  await text("research_jobs/latest.json");
  await text("intrigue_email_contacts.csv");
  for (const file of walk(path.join(folder, "connections"))) {
    const name = path.relative(path.join(folder, "connections"), file).split(path.sep).join("/");
    if (!/^[a-z0-9_-]+\.json$/i.test(name)) continue;
    if (!dryRun) await writeConnection(name, readFileSync(file, "utf8"));
    files++;
  }
  const social = path.join(folder, "social");
  for (const file of walk(social)) {
    const rel = `social/${path.relative(social, file).split(path.sep).join("/")}`;
    if (/\/(card\.png|short\.mp4)\.json$/.test(rel)) await text(rel);
    else if (/\/(card\.png|short\.mp4)$/.test(rel)) {
      if (!dryRun) {
        if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) continue;
        const target = diskPath(rel);
        mkdirSync(path.dirname(target), { recursive: true });
        if (path.resolve(target) !== path.resolve(file)) copyFileSync(file, target);
        await uploadMedia(rel);
      }
      media++;
    }
  }
  return { files, media };
}

// ------------------------------------------------------------------ control database
const controlPath = controlFile();
const control = existsSync(controlPath) ? new DatabaseSync(controlPath, { readOnly: true }) : null;
const pgControl = await controlDb();
let workspaces: Workspace[] = [{ id: 1, slug: "default", name: process.env.LEAD_HUNTER_WORKSPACE_NAME || "INTRIGUE Studios", created_at: "" }];
if (control) {
  for (const table of CONTROL_TABLES.filter(t => t !== "jobs" && t !== "login_attempts")) {
    const copied = await copyTable(control, pgControl, "lh_control", table);
    console.log(`control.${table}: ${copied} row(s) ${dryRun ? "to copy" : "copied"}`);
  }
  workspaces = (control.prepare("SELECT * FROM workspaces ORDER BY id").all() as Row[]).map(row => ({
    id: Number(row.id), slug: String(row.slug), name: String(row.name), created_at: String(row.created_at) }));
  // The default workspace already exists in Postgres; keep the name you gave it.
  const first = workspaces.find(w => w.id === 1);
  if (first && !dryRun) await pgControl.run("UPDATE workspaces SET name = ? WHERE id = 1", [first.name]);
} else {
  console.log("No control database yet: copying the default workspace only.");
}

// ------------------------------------------------------------------ workspaces
for (const workspace of workspaces) {
  const file = workspaceDbFile(workspace.slug);
  if (!existsSync(file)) { console.log(`${workspace.slug}: no database file, skipped.`); continue; }
  const source = new DatabaseSync(file, { readOnly: true });
  const tenant = tenantFor(workspace, null, "owner");
  await runAs(tenant, async () => {
    const target = database();
    await target.get("SELECT 1 AS ok"); // creates the schema and tables
    let total = 0;
    for (const table of WORKSPACE_TABLES) {
      const copied = await copyTable(source, target, schemaFor(workspace.slug), table);
      if (copied) console.log(`${workspace.slug}.${table}: ${copied} row(s) ${dryRun ? "to copy" : "copied"}`);
      total += copied;
    }
    const files = await copyFiles(path.dirname(path.resolve(file)));
    console.log(`${workspace.slug}: ${total} row(s), ${files.files} file(s), ${files.media} media file(s) ${dryRun ? "to copy" : "copied"}.`);
  });
  source.close();
}
console.log(dryRun ? "Dry run: nothing was written." : "Done. Your local data is unchanged.");
process.exit(0);
