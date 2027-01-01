// Heavy work: Maps search, website research, contact lookups, video rendering, publishing.
//
// Local mode: runs right here, in the background of the dashboard process, as before.
// Postgres mode (Vercel + Supabase): the dashboard cannot run Python, the scraper or
// ffmpeg, so it puts the job in the lh_control.jobs table and a worker (worker/run.mts,
// on your PC or any server with the Docker image) picks it up and runs the same code.
import { controlDb } from "./control";
import { now } from "./db";
import { usePostgres } from "./sql";
import { currentTenant } from "./tenant";

export type JobKind = "discovery" | "research_batch" | "research_one" | "contact_enrichment" | "social_render" | "hunt" | "ads_build" | "video_studio" | "demo_video";
export type JobRow = { id: number; workspace_id: number; kind: JobKind; payload: string; status: "queued" | "running" | "done" | "failed";
  result: string; worker: string; created_by: string; created_at: string; started_at: string; finished_at: string };
type Handler = (payload: Record<string, unknown>) => Promise<unknown>;

// Handlers are loaded on first use, so this module stays free of import cycles.
const HANDLERS: Record<JobKind, () => Promise<Handler>> = {
  discovery: async () => (await import("./discovery-run")).runDiscoveryJob,
  research_batch: async () => (await import("./research-runner")).runResearchBatch,
  research_one: async () => (await import("./research-runner")).runResearchOne,
  contact_enrichment: async () => (await import("./contact-enrichment-run")).runContactEnrichment,
  social_render: async () => (await import("../social-store")).renderJob,
  hunt: async () => (await import("./hunt")).runHunt,
  ads_build: async () => (await import("../ads-store")).runAdsBuild,
  video_studio: async () => (await import("../video-store")).runVideoJob,
  demo_video: async () => (await import("./demo-videos")).runDemoVideoJob,
};

export async function runHandler(kind: JobKind, payload: Record<string, unknown>): Promise<unknown> {
  const load = HANDLERS[kind];
  if (!load) throw new Error(`Unknown job kind ${kind}`);
  return (await load())(payload);
}

/** Does work have to go to a worker (no local Python, scraper or ffmpeg here)? */
export const usesWorker = () => usePostgres() && process.env.LEAD_HUNTER_RUN_JOBS_HERE !== "1";

/**
 * Start a job. Locally it runs in the background of this process; with Supabase it is
 * queued for the worker. Returns the queued job id (0 when it ran locally).
 */
export async function startJob(kind: JobKind, payload: Record<string, unknown>): Promise<number> {
  if (!usesWorker()) {
    void runHandler(kind, payload).catch(error => console.error(`Job ${kind} failed:`, error));
    return 0;
  }
  const tenant = currentTenant();
  const row = await (await controlDb()).get<{ id: number }>(
    "INSERT INTO jobs (workspace_id, kind, payload, created_by, created_at) VALUES (?, ?, ?, ?, ?) RETURNING id",
    [tenant?.workspaceId || 1, kind, JSON.stringify(payload), tenant?.user?.email || "local", now()]);
  return Number(row?.id);
}

/** Run a job and wait for its result (locally at once; with Supabase up to `waitMs`). */
export async function runJob(kind: JobKind, payload: Record<string, unknown>, waitMs = 50_000): Promise<{ done: true; result: unknown } | { done: false; id: number }> {
  if (!usesWorker()) return { done: true, result: await runHandler(kind, payload) };
  const id = await startJob(kind, payload);
  const until = Date.now() + waitMs;
  while (Date.now() < until) {
    await new Promise(resolve => setTimeout(resolve, 1500));
    const job = await readJob(id);
    if (job?.status === "done") return { done: true, result: job.result ? JSON.parse(job.result) : null };
    if (job?.status === "failed") throw new Error(job.result || "The job failed.");
  }
  return { done: false, id };
}

export async function readJob(id: number): Promise<JobRow | null> {
  const row = await (await controlDb()).get<JobRow>("SELECT * FROM jobs WHERE id = ?", [id]);
  return row ? { ...row, id: Number(row.id), workspace_id: Number(row.workspace_id) } : null;
}

/** Jobs of the current workspace that are waiting or running, oldest first. */
export async function openJobs(kind?: JobKind): Promise<JobRow[]> {
  if (!usesWorker()) return [];
  const tenant = currentTenant();
  const rows = await (await controlDb()).all<JobRow>(
    `SELECT * FROM jobs WHERE workspace_id = ? AND status IN ('queued', 'running')${kind ? " AND kind = ?" : ""} ORDER BY id`,
    kind ? [tenant?.workspaceId || 1, kind] : [tenant?.workspaceId || 1]);
  return rows;
}

/** When a worker last took a job or checked in (empty when never). */
export async function lastWorkerSeen(): Promise<string> {
  if (!usePostgres()) return "";
  const row = await (await controlDb()).get<{ at: string }>("SELECT MAX(started_at) AS at FROM jobs");
  return row?.at || "";
}

// ------------------------------------------------------------------ worker side
/** Take the oldest queued job (safe with several workers). */
export async function claimJob(worker: string, only?: JobKind): Promise<JobRow | null> {
  const db = await controlDb();
  // Asked every few seconds, day and night, so first the smallest possible question.
  if (!(await db.get(`SELECT 1 AS n FROM jobs WHERE status = 'queued'${only ? " AND kind = ?" : ""} LIMIT 1`, only ? [only] : []))) return null;
  const row = await db.get<JobRow>(`UPDATE jobs SET status = 'running', worker = ?, started_at = ?
    WHERE id = (SELECT id FROM jobs WHERE status = 'queued'${only ? " AND kind = ?" : ""} ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`,
    only ? [worker, now(), only] : [worker, now()]);
  return row ? { ...row, id: Number(row.id), workspace_id: Number(row.workspace_id) } : null;
}

export async function finishJob(id: number, ok: boolean, result: unknown): Promise<void> {
  const text = ok ? JSON.stringify(result ?? null) : String(result instanceof Error ? result.message : result).slice(0, 2000);
  await (await controlDb()).run("UPDATE jobs SET status = ?, result = ?, finished_at = ? WHERE id = ?", [ok ? "done" : "failed", text, now(), id]);
}

/** A running job is still alive (its start time moves on, so it never looks stopped). */
export async function heartbeat(id: number): Promise<void> {
  await (await controlDb()).run("UPDATE jobs SET started_at = ? WHERE id = ? AND status = 'running'", [now(), id]);
}

/**
 * A worker that starts again on the same machine ends the jobs its stopped predecessor left
 * "running", so the dashboard frees them at once. Workers are named <machine>-<process id>.
 */
export async function endOwnStopped(machine: string, alive: (pid: number) => boolean): Promise<number> {
  const running = await (await controlDb()).all<{ id: number; worker: string }>("SELECT id, worker FROM jobs WHERE status = 'running'");
  const left = running.filter(job => {
    const pid = job.worker.startsWith(`${machine}-`) ? Number(job.worker.slice(machine.length + 1)) : NaN;
    return Number.isInteger(pid) && !alive(pid);
  });
  for (const job of left) await stopJob(Number(job.id), "The worker stopped before finishing.");
  return left.length;
}

/** Jobs left "running" by a worker that stopped (crash, PC turned off) go back to the queue once. */
export async function requeueStale(maxMinutes = 60): Promise<number> {
  const since = new Date(Date.now() - maxMinutes * 60_000).toISOString();
  return (await (await controlDb()).run(
    "UPDATE jobs SET status = 'failed', result = 'The worker stopped before finishing.', finished_at = ? WHERE status = 'running' AND started_at < ?",
    [now(), since])).changes;
}

/** The newest queue job of this workspace whose payload mentions `text` (e.g. a discovery run id). */
export async function findJob(kind: JobKind, text: string): Promise<JobRow | null> {
  const tenant = currentTenant();
  const row = await (await controlDb()).get<JobRow>(
    "SELECT * FROM jobs WHERE workspace_id = ? AND kind = ? AND payload LIKE ? ORDER BY id DESC LIMIT 1",
    [tenant?.workspaceId || 1, kind, `%${text}%`]);
  return row ? { ...row, id: Number(row.id), workspace_id: Number(row.workspace_id) } : null;
}

/** Mark a job failed with a reason. A job a worker is running keeps running; its result then wins. */
export async function stopJob(id: number, reason: string): Promise<void> {
  await (await controlDb()).run("UPDATE jobs SET status = 'failed', result = ?, finished_at = ? WHERE id = ? AND status IN ('queued', 'running')",
    [reason, now(), id]);
}

/** How many queued or running jobs of this workspace come before job `id`. */
export async function jobsAhead(id: number): Promise<number> {
  return (await openJobs()).filter(job => Number(job.id) < id).length;
}
