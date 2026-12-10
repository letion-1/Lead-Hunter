// Ranked opportunities, and batch research runs started from the dashboard.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { dataDir, rankedProspects, researchCoverage, rootDir, serviceCatalogue } from "../../lib/db";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";

const python = path.join(rootDir, ".venv", "Scripts", "python.exe");
const worker = path.join(rootDir, "lead_research_batch.py");
const statusFile = path.join(dataDir, "research_jobs", "latest.json");

type JobStatus = { status: string; started_at: string; total: number; done: number; current: string;
  results: unknown[]; errors: unknown[]; ai: boolean; finished_at: string };

async function readJob(): Promise<JobStatus | null> {
  try { return JSON.parse(await readFile(statusFile, "utf8")) as JobStatus; }
  catch { return null; }
}

function isRunning(job: JobStatus | null): boolean {
  // A run older than three hours is treated as dead (the process was closed or crashed).
  return Boolean(job && job.status === "running" && Date.now() - Date.parse(job.started_at) < 3 * 3600_000);
}

export async function GET(request: Request) {
  if (!isLocalRequest(request)) return localOnly();
  try {
    const limit = Math.min(100, Math.max(1, Number(new URL(request.url).searchParams.get("limit")) || 30));
    return Response.json({
      ranked: rankedProspects(limit), coverage: researchCoverage(), services: serviceCatalogue(),
      job: await readJob(), aiConfigured: Boolean(process.env.OPENROUTER_API_KEY),
    }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Opportunity listing failed", error);
    return Response.json({ error: "Could not load opportunities" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!isLocalWrite(request)) return localOnly();
  const body = await readJsonObject(request, 500);
  const limit = Number(body?.limit);
  if (!body || !Number.isInteger(limit) || limit < 1 || limit > 30 || typeof body.ai !== "boolean") {
    return Response.json({ error: "Choose how many prospects (1 to 30) and whether to use AI." }, { status: 400 });
  }
  if (body.ai && !process.env.OPENROUTER_API_KEY) {
    return Response.json({ error: "AI review needs OPENROUTER_API_KEY in lead-hunter-dashboard/.env.local." }, { status: 409 });
  }
  if (isRunning(await readJob())) return Response.json({ error: "A research run is already in progress." }, { status: 409 });
  if (!existsSync(python) || !existsSync(worker)) {
    return Response.json({ error: "Python environment or research worker missing." }, { status: 503 });
  }
  const args = [worker, "--limit", String(limit)];
  if (body.ai) args.push("--ai");
  const child = spawn(python, args, {
    cwd: rootDir, windowsHide: true, shell: false, detached: true, stdio: "ignore",
    env: { ...process.env, PYTHONIOENCODING: "utf-8" },
  });
  child.unref();
  return Response.json({ ok: true, started: true }, { status: 202 });
}
