// Keeps the Discovery page honest when the dashboard is hosted (Vercel + Supabase).
// The page shows the shared "latest" file, which only the worker updates when a search ends.
// If the PC worker is not running, or stopped in the middle, that file says "running" forever.
// This check looks at the search's queue job and turns that into a plain message, or a failure.
import { DISCOVERY_DEADLINE_MINUTES, saveJob, type DiscoveryJob } from "./discovery-run";
import { findJob, jobsAhead, readJob, stopJob, usesWorker, type JobRow } from "./jobs";

const minutesSince = (iso: string) => (Date.now() - Date.parse(iso)) / 60_000;
// The worker refreshes a running job every 5 minutes (heartbeat), so 20 quiet minutes means it stopped.
const HEARTBEAT_LOST_MINUTES = 20;
const WORKER_HINT = "Start the worker on your PC (open a terminal in the Lead-Hunter folder, then: cd lead-hunter-dashboard and npm run worker).";

async function fail(job: DiscoveryJob, message: string, queueId?: number): Promise<DiscoveryJob> {
  if (queueId) await stopJob(queueId, message).catch(() => undefined);
  const failed: DiscoveryJob = { ...job, status: "failed", message, finishedAt: new Date().toISOString() };
  await saveJob(failed);
  return failed;
}

/** For a "running" search: is it waiting for the worker, really running, finished, or lost? */
export async function checkDiscovery(job: DiscoveryJob | null): Promise<DiscoveryJob | null> {
  if (!job || job.status !== "running" || !usesWorker()) return job;
  let row: JobRow | null = job.queueId ? await readJob(job.queueId) : null;
  // Searches started before queueId was saved: find their queue job by the search id.
  if (!row) row = await findJob("discovery", `"id":"${job.id}"`);
  if (!row) {
    return minutesSince(job.startedAt) > 10 ? fail(job, "This search never reached the worker queue. Please start it again.") : job;
  }
  if (row.status === "done" || row.status === "failed") {
    let result: DiscoveryJob | null = null;
    if (row.status === "done") { try { result = JSON.parse(row.result) as DiscoveryJob; } catch { result = null; } }
    if (result?.id === job.id && result.status !== "running") { await saveJob(result); return result; }
    return fail(job, row.status === "failed" ? (row.result || "The search failed on the worker.") : "The worker finished without a result. Please start the search again.");
  }
  if (row.status === "queued") {
    const ahead = await jobsAhead(row.id);
    const waited = Math.round(minutesSince(row.created_at));
    const waiting = ahead
      ? `Waiting in line: ${ahead} other job${ahead === 1 ? " is" : "s are"} ahead of this search on the PC worker.`
      : waited >= 2
        ? `Waiting ${waited} minutes for the PC worker to pick this search up. The worker is probably not running. ${WORKER_HINT} The search starts by itself once it runs.`
        : "Waiting for the PC worker to pick this search up...";
    return { ...job, waiting };
  }
  // Running on the worker.
  if (minutesSince(row.started_at) > HEARTBEAT_LOST_MINUTES) {
    return fail(job, `The PC worker stopped in the middle of this search (closed window, sleep or restart). ${WORKER_HINT} Then start the search again.`, row.id);
  }
  if (minutesSince(job.startedAt) > DISCOVERY_DEADLINE_MINUTES + 30) {
    return fail(job, `The search took longer than ${DISCOVERY_DEADLINE_MINUTES} minutes and was stopped. Update the worker on your PC (git pull, then restart npm run worker), then try again.`, row.id);
  }
  return job;
}

/** Stop a search from the page: it no longer blocks a new one. */
export async function cancelDiscovery(job: DiscoveryJob): Promise<DiscoveryJob> {
  const row = usesWorker() ? (job.queueId ? await readJob(job.queueId) : await findJob("discovery", `"id":"${job.id}"`)) : null;
  return fail(job, "Search cancelled.", row && row.status === "queued" ? row.id : undefined);
}
