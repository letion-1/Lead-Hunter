// Website research: lead_research_batch.py for many prospects, lead_research_one.py for one.
// Locally the batch starts in the background as before; with a hosted dashboard the
// worker runs it (jobs.ts) and copies its progress file into the shared store.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import path from "node:path";
import { database, pythonExe, rootDir, workspaceDir } from "./db";
import { readStored, writeStored } from "./files";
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
  // Hosted: a run marked running whose job has ended (the research stopped without saying
  // so) is shown as stopped, so its leads can be researched again straight away.
  if (usesWorker() && job && isRunning(job) && !(await openJobs("research_batch")).length && !(await openJobs("hunt")).length) {
    job = { ...job, status: "stopped", current: "" };
  }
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

/** How many websites the worker reads at the same time (each part is its own Python process). */
const PARALLEL = 4;

type PartStatus = Partial<ResearchJob> & { results?: unknown[]; errors?: unknown[] };

/** Run one Python batch for these leads (or the next `limit`), writing progress to its own file. */
async function runPart(options: BatchOptions, statusFile: string): Promise<{ code: number | null; stderr: string }> {
  const args = [...batchArgs(options), "--status-file", statusFile];
  const child = spawn(pythonExe(), args, { cwd: rootDir, windowsHide: true, shell: false, stdio: ["ignore", "ignore", "pipe"], env: workerEnv() });
  let stderr = "";
  child.stderr?.on("data", part => { stderr = (stderr + part.toString()).slice(-1500); });
  const code = await new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  return { code, stderr };
}

async function readPart(file: string): Promise<PartStatus | null> {
  try { return JSON.parse(await readFile(file, "utf8")) as PartStatus; } catch { return null; }
}

/** Leads from the list that have no stored research yet. */
async function unresearched(leads: string[]): Promise<string[]> {
  const done = new Set<string>();
  for (let i = 0; i < leads.length; i += 200) {
    const part = leads.slice(i, i + 200);
    for (const row of await database().all<{ lead_number: string }>(
      `SELECT lead_number FROM research_results WHERE lead_number IN (${part.map(() => "?").join(", ")})`, part)) done.add(row.lead_number);
  }
  return leads.filter(lead => !done.has(lead));
}

/**
 * Worker: research the leads to the end, several websites at a time, and keep the
 * dashboard's progress honest. Leads a part did not get to (it crashed or lost its
 * connection) are tried once more, and the run never stays marked "running" afterwards.
 */
export async function runResearchBatch(input: Record<string, unknown>): Promise<{ code: number | null; researched?: number; missing?: number }> {
  const options = { ...input } as BatchOptions;
  if (options.onlyNew && options.leads?.length) {
    options.leads = await unresearched(options.leads);
    if (!options.leads.length) return { code: 0 };
    options.limit = options.leads.length;
  }
  const python = pythonExe();
  if (!existsSync(python) || !existsSync(batchScript())) throw new Error("Python or lead_research_batch.py is missing on the worker.");

  const startedAt = new Date().toISOString();
  const folder = path.join(workspaceDir(), "research_jobs");
  await mkdir(folder, { recursive: true });
  const wanted = options.leads || [];
  const total = wanted.length || options.limit;
  const finished: PartStatus[] = [];
  let live: string[] = [];
  const problems: string[] = [];

  async function publish(status: "running" | "completed" | "failed", missing = 0) {
    const parts = [...finished, ...(await Promise.all(live.map(readPart))).filter((p): p is PartStatus => Boolean(p))];
    const counted = Math.min(total, parts.reduce((sum, p) => sum + Number(p.done || 0), 0));
    // At the end the database is the truth: a lead tried twice is counted once.
    const done = status !== "running" && wanted.length ? total - missing : counted;
    const job: ResearchJob = {
      status, ai: options.ai, started_at: startedAt, total, done,
      current: status === "running" ? parts.map(p => p.current).filter(Boolean).join(", ") : "",
      results: parts.flatMap(p => p.results || []),
      errors: [...parts.flatMap(p => p.errors || []), ...problems.map(error => ({ lead_number: "", company: "", error }))],
      finished_at: status === "running" ? "" : new Date().toISOString(),
    };
    if (missing) (job as ResearchJob & { missing: number }).missing = missing;
    await writeStored(STATUS, JSON.stringify(job));
  }

  async function round(leads: string[], label: string) {
    const groups: string[][] = Array.from({ length: Math.min(PARALLEL, leads.length) }, () => []);
    leads.forEach((lead, i) => groups[i % groups.length].push(lead));
    live = groups.map((_, i) => path.join(folder, `${label}-${i}.json`));
    await Promise.all(live.map(file => rm(file, { force: true })));
    const runs = groups.map((group, i) => runPart({ ...options, leads: group, limit: group.length }, live[i]));
    const outcomes = await Promise.all(runs);
    for (const [i, outcome] of outcomes.entries()) {
      if (outcome.code !== 0) problems.push(`Research part stopped early (exit ${outcome.code}): ${outcome.stderr.trim().split("\n").slice(-2).join(" ").slice(0, 300)}`);
      const part = await readPart(live[i]);
      if (part) finished.push(part);
    }
    live = [];
  }

  // Progress updates run one after another, so a late one can never overwrite the final result.
  let inflight: Promise<void> = Promise.resolve();
  const timer = setInterval(() => { inflight = inflight.then(() => publish("running")).catch(() => undefined); }, 4000);
  try {
    await publish("running");
    if (!wanted.length) {
      // "Research the next N": one process picks the leads itself.
      live = [path.join(folder, "next-0.json")];
      await rm(live[0], { force: true });
      const outcome = await runPart(options, live[0]);
      if (outcome.code !== 0) problems.push(`Research stopped early (exit ${outcome.code}): ${outcome.stderr.slice(-300)}`);
      const part = await readPart(live[0]);
      if (part) finished.push(part);
      live = [];
    } else {
      await round(wanted, "part");
      // Anything a part did not reach gets one more try.
      const left = await unresearched(wanted);
      if (left.length && left.length < wanted.length) await round(left, "retry");
    }
  } finally {
    clearInterval(timer);
    await inflight;
  }
  const missing = wanted.length ? (await unresearched(wanted)).length : 0;
  await publish(missing && missing === wanted.length ? "failed" : "completed", missing);
  return { code: problems.length ? 1 : 0, researched: wanted.length - missing, missing };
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
