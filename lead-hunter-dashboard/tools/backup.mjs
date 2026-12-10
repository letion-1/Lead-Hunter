// Back up every workspace: a consistent copy of each SQLite database (VACUUM INTO, safe
// while Lead Hunter runs), the control database and the connection tokens.
//   node tools/backup.mjs [target folder]      (default: ../lead_backups/<timestamp>)
// Add --media to include rendered social images and videos.
// The copy contains sign-in tokens and personal data: keep it somewhere private.
import { cpSync, existsSync, mkdirSync, readdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
const withMedia = args.includes("--media");
const root = path.resolve(process.cwd(), "..");
const dataRoot = process.env.LEAD_HUNTER_DATA_ROOT || path.dirname(path.resolve(process.env.LEAD_HUNTER_DB || path.join(root, "lead_data", "lead_hunter.db")));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const target = path.resolve(args.find(a => !a.startsWith("--")) || path.join(root, "lead_backups", stamp));

function copyDb(file, to) {
  if (!existsSync(file)) return false;
  mkdirSync(path.dirname(to), { recursive: true });
  const db = new DatabaseSync(file, { readOnly: true });
  db.exec(`VACUUM INTO '${to.replace(/'/g, "''")}'`);
  db.close();
  return true;
}
function copyFolder(from, to) {
  if (existsSync(from)) cpSync(from, to, { recursive: true });
}

const done = [];
if (copyDb(path.join(dataRoot, "control.db"), path.join(target, "control.db"))) done.push("control.db");
const defaultDb = path.resolve(process.env.LEAD_HUNTER_DB || path.join(dataRoot, "lead_hunter.db"));
const spaces = [["default", path.dirname(defaultDb), path.basename(defaultDb)]];
const dir = path.join(dataRoot, "workspaces");
if (existsSync(dir)) for (const slug of readdirSync(dir)) spaces.push([slug, path.join(dir, slug), "lead_hunter.db"]);
for (const [slug, folder, name] of spaces) {
  const out = path.join(target, "workspaces", slug);
  if (copyDb(path.join(folder, name), path.join(out, "lead_hunter.db"))) done.push(`${slug}/lead_hunter.db`);
  copyFolder(path.join(folder, "connections"), path.join(out, "connections"));
  if (withMedia) copyFolder(path.join(folder, "social"), path.join(out, "social"));
}
console.log(`Backed up ${done.length} databases to ${target}`);
for (const item of done) console.log(`  ${item}`);
