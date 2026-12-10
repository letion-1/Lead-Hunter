// Website contact scan for one prospect (intrigue_email_enrichment.py). It reads the
// prospect's public website for a published business email; nothing is ever sent.
// Runs here locally, or in the worker when the dashboard is hosted (see jobs.ts).
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { pythonExe, rootDir } from "./db";
import { syncToDisk, syncToStore } from "./files";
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
    cwd: rootDir, windowsHide: true, timeout: 70_000, maxBuffer: 12_000, env: workerEnv(),
  });
  await syncToStore(CONTACTS_FILE);
  return { details: result.stdout };
}
