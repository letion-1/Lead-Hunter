// Website contact scan for one prospect (intrigue_email_enrichment.py). It reads the
// prospect's public website for a published business email; nothing is ever sent.
// Runs here locally, or in the worker when the dashboard is hosted (see jobs.ts).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { parse } from "csv-parse/sync";
import { database, pythonExe, rootDir } from "./db";
import { usableEmails } from "./email-quality";
import { readStored, syncToDisk, syncToStore } from "./files";
import { workerEnv } from "./settings";

const execFileAsync = promisify(execFile);
export const CONTACTS_FILE = "intrigue_email_contacts.csv";

export async function runContactEnrichment(input: Record<string, unknown>): Promise<{ details: string }> {
  const lead = String(input.lead || "");
  if (!/^(?:\d{1,5}|imp-[a-f0-9]{24})$/.test(lead)) throw new Error("Invalid lead ID");
  const python = pythonExe();
  const script = path.join(rootDir, "intrigue_email_enrichment.py");
  if (!existsSync(python) || !existsSync(script)) throw new Error("Email enrichment worker or Python virtual environment missing");
  // The script adds to the contacts file, so start from the shared copy.
  await syncToDisk(CONTACTS_FILE);
  const result = await execFileAsync(python, [script, "--lead-id", lead], {
    // A scan reads up to five pages and tries a few more on slow sites; 70 s cut some off midway.
    cwd: rootDir, windowsHide: true, timeout: 150_000, maxBuffer: 12_000, env: workerEnv(),
  });
  await syncToStore(CONTACTS_FILE);
  await saveScannedEmails(lead);
  return { details: result.stdout };
}

/**
 * Emails "Find email" found on each business's website, by lead. Prospects showed these, but
 * Outreach only looked at the email saved on the business, so it said "no email address".
 */
export async function scannedEmails(): Promise<Map<string, string[]>> {
  const byLead = new Map<string, string[]>();
  const text = await readStored(CONTACTS_FILE).catch(() => null);
  if (!text?.trim()) return byLead;
  let rows: Record<string, string>[] = [];
  try { rows = parse(text, { columns: true, bom: true, skip_empty_lines: true, relax_column_count: true, relax_quotes: true }) as Record<string, string>[]; }
  catch { return byLead; }
  for (const row of rows) {
    const email = (row.email || "").trim().toLowerCase();
    if (!row.lead_number || !email) continue;
    byLead.set(row.lead_number, [...(byLead.get(row.lead_number) || []), email]);
  }
  return byLead;
}

/** Put the emails a scan found on the business itself (only when it has none yet). */
export async function saveScannedEmails(lead: string): Promise<void> {
  const found = (await scannedEmails()).get(lead) || [];
  const row = await database().get<{ website: string }>("SELECT website FROM prospects WHERE lead_number = ?", [lead]);
  if (!row) return;
  const usable = usableEmails(found.join("; "), row.website || "");
  if (!usable.length) return;
  await database().run("UPDATE prospects SET email = ?, emails = ?, email_status = 'found' WHERE lead_number = ? AND (email IS NULL OR email = '')",
    [usable[0], usable.join("; "), lead]);
}
