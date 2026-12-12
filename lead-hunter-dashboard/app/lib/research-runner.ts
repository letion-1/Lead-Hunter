// Website research: lead_research_batch.py for many prospects, lead_research_one.py for one.
// Locally the batch starts in the background as before; with a hosted dashboard the
// worker runs it (jobs.ts) and copies its progress file into the shared store.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { getResearchData, pythonExe, rootDir } from "./db";
import { readStored, syncToStore } from "./files";
import { openJobs, startJob, usesWorker } from "./jobs";
import { workerEnv } from "./settings";

const batchScript = () => path.join(rootDir, "lead_research_batch.py");
const oneScript = () => path.join(rootDir, "lead_research_one.py");
const STATUS = "research_jobs/latest.json";

export type ResearchJob = { status: string; started_at: string; total: number; done: number; current: string;
  results: unknown[]; errors: unknown[]; ai: boolean; finished_at: string; queued?: boolean };

export async function readResearchJob(): Promise<ResearchJob | null> {
  const text = await readStored(STATUS);
  let job: ResearchJob | null = null;
  try { job = text ? JSON.parse(text) as ResearchJob : null; } catch { job = null; }
  // Hosted: a run waiting for the worker shows as running, so it is not started twice.
  if (usesWorker() && !isRunning(job) && (await openJobs("research_batch")).length) {
    return { status: "running", queued: true, started_at: new Date().toISOString(), total: 0, done: 0, current: "Waiting for the worker",
      results: [], errors: [], ai: false, finished_at: "" };
  }
  return job;
}

export function isRunning(job: ResearchJob | null): boolean {
  // A run older than three hours is treated as dead (the process was closed or crashed).
  return Boolean(job && job.status === "running" && Date.now() - Date.parse(job.started_at) < 3 * 3600_000);
}

export type StartResult = "started" | "queued" | "busy" | "unavailable";
type BatchOptions = { limit: number; ai: boolean; leads?: string[]; queue?: boolean; onlyNew?: boolean };

function batchArgs(options: BatchOptions): string[] {
  const leads = options.leads || [];
  const args = [batchScript(), "--limit", String(leads.length || options.limit)];
  for (const lead of leads) args.push("--lead", lead);
  if (options.ai) args.push("--ai");
  return args;
}

/** Research the next `limit` prospects, or exactly the given leads. Never sends anything. */
// queue: with the worker, a run that is already going does not block this one: the worker
// takes jobs one at a time, so it runs straight after. onlyNew: skip leads researched by then.
export async function startResearch(options: BatchOptions): Promise<StartResult> {
  if (isRunning(await readResearchJob())) {
    if (!options.queue || !usesWorker()) return "busy";
    await startJob("research_batch", options);
    return "queued";
  }
  if (usesWorker()) {
    await startJob("research_batch", options);
    return "started";
  }
  const python = pythonExe();
  if (!existsSync(python) || !existsSync(batchScript())) return "unavailable";
  const child = spawn(python, batchArgs(options), {
    cwd: rootDir, windowsHide: true, shell: false, detached: true, stdio: "ignore", env: workerEnv(),
  });
  child.unref();
  return "started";
}

/** Worker: run the batch to the end, copying its progress file up every few seconds. */
export async function runResearchBatch(input: Record<string, unknown>): Promise<{ code: number | null }> {
  const options = { ...input } as BatchOptions;
  if (options.onlyNew && options.leads?.length) {
    const left: string[] = [];
    for (const lead of options.leads) if (!(await getResearchData(lead))) left.push(lead);
    if (!left.length) return { code: 0 };
    options.leads = left;
    options.limit = left.length;
  }
  const python = pythonExe();
  if (!existsSync(python) || !existsSync(batchScript())) throw new Error("Python or lead_research_batch.py is missing on the worker.");
  const child = spawn(python, batchArgs(options), { cwd: rootDir, windowsHide: true, shell: false, stdio: "ignore", env: workerEnv() });
  const timer = setInterval(() => { void syncToStore(STATUS).catch(() => undefined); }, 3000);
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  }).finally(() => clearInterval(timer));
  await syncToStore(STATUS);
  return { code };
}

/** Research one prospect and wait for it (up to three minutes). */
export async function runResearchOne(input: Record<string, unknown>): Promise<{ ok: true }> {
  const lead = String(input.lead || "");
  const args = [oneScript(), "--lead-number", lead];
  if (input.ai) args.push("--ai");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(pythonExe(), args, { cwd: rootDir, windowsHide: true, shell: false, env: workerEnv() });
    let stderr = "";
    let timeout = false;
    const timer = setTimeout(() => { timeout = true; child.kill(); }, 180000);
    child.stderr.on("data", part => { stderr += part.toString().slice(0, 1000); });
    child.on("error", err => { clearTimeout(timer); reject(err); });
    child.on("close", code => {
      clearTimeout(timer);
      if (timeout) reject(new Error("Research timed out after 180 seconds"));
      else if (code === 0) resolve();
      else reject(new Error(stderr.slice(0, 400) || `Worker exited with status ${code}`));
    });
  });
  return { ok: true };
}
