// Starts lead_research_batch.py in the background; shared by the opportunities page and Discovery import.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { dataDir, rootDir } from "./db";

const python = path.join(rootDir, ".venv", "Scripts", "python.exe");
const worker = path.join(rootDir, "lead_research_batch.py");
const statusFile = path.join(dataDir, "research_jobs", "latest.json");

export type ResearchJob = { status: string; started_at: string; total: number; done: number; current: string;
  results: unknown[]; errors: unknown[]; ai: boolean; finished_at: string };

export async function readResearchJob(): Promise<ResearchJob | null> {
  try { return JSON.parse(await readFile(statusFile, "utf8")) as ResearchJob; }
  catch { return null; }
}

export function isRunning(job: ResearchJob | null): boolean {
  // A run older than three hours is treated as dead (the process was closed or crashed).
  return Boolean(job && job.status === "running" && Date.now() - Date.parse(job.started_at) < 3 * 3600_000);
}

export type StartResult = "started" | "busy" | "unavailable";

/** Research the next `limit` prospects, or exactly the given leads. Never sends anything. */
export async function startResearch(options: { limit: number; ai: boolean; leads?: string[] }): Promise<StartResult> {
  if (isRunning(await readResearchJob())) return "busy";
  if (!existsSync(python) || !existsSync(worker)) return "unavailable";
  const leads = options.leads || [];
  const args = [worker, "--limit", String(leads.length || options.limit)];
  for (const lead of leads) args.push("--lead", lead);
  if (options.ai) args.push("--ai");
  const child = spawn(python, args, {
    cwd: rootDir, windowsHide: true, shell: false, detached: true, stdio: "ignore",
    env: { ...process.env, PYTHONIOENCODING: "utf-8" },
  });
  child.unref();
  return "started";
}
