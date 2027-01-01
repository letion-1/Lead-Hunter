// The Lead Hunter worker: runs the heavy jobs the hosted dashboard queues in Supabase
// (Maps search, website research, contact scans, image and video rendering).
//
// Run it on any machine that has the repo's Python .venv (and ffmpeg and the Maps
// scraper, if you use them), with the same DATABASE_URL and SUPABASE_* keys as Vercel:
//   cd lead-hunter-dashboard && npm run worker
// Stop it with Ctrl+C (it finishes its current job first). If it is closed in the middle of
// a job, that job is marked failed as soon as a worker starts again on the same machine.
// Every 30 minutes it also checks each workspace's Outlook inbox for replies and writes
// drafts for follow-ups that are due (see app/inbox-sweep.ts).
// It never sends emails or publishes posts: those stay a person's click in the dashboard.
import { hostname } from "node:os";
import { listWorkspaces, workspaceById, tenantFor } from "../app/lib/control";
import { sweepInbox } from "../app/inbox-sweep";
import { queueWaits, sendDue } from "../app/send-queue";
import { claimJob, endOwnStopped, finishJob, heartbeat, requeueStale, runHandler, type JobKind } from "../app/lib/jobs";
import { loadSettings } from "../app/lib/settings";
import { patiently } from "../app/lib/retry";
import { usePostgres } from "../app/lib/sql";
import { runAs } from "../app/lib/tenant";

if (!usePostgres()) {
  console.error("DATABASE_URL is not set. The worker is only needed when the dashboard runs on Vercel with Supabase.");
  process.exit(1);
}

const name = `${hostname()}-${process.pid}`;
const once = process.argv.includes("--once");
let stopping = false;
process.on("SIGINT", () => { stopping = true; console.log("Stopping after the current job..."); });
process.on("SIGTERM", () => { stopping = true; });

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
console.log(`Lead Hunter worker ${name} is waiting for jobs.`);
/** Is that process still running? Our own id can only be a predecessor's: this worker has no job yet. */
const processAlive = (pid: number) => {
  if (pid === process.pid) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return (error as { code?: string }).code === "EPERM"; }
};
const ended = await endOwnStopped(hostname(), processAlive).catch(() => 0);
if (ended) console.log(`Ended ${ended} job(s) a stopped worker had left open.`);
let lastCleanup = 0;
let lastSweep = 0;
let lastQueue = 0;
/** When a workspace's waiting (not yet due) emails were last looked at in full. */
const lastLook = new Map<number, number>();

/** Emails queued with "Send selected" that are due now, for every workspace (one at a time, spaced). */
async function sendQueuesAll(): Promise<void> {
  for (const workspace of await listWorkspaces()) {
    try {
      const tenant = tenantFor(workspace, { id: 0, email: "worker", name: "Worker" }, "owner");
      const sent = await runAs(tenant, async () => {
        // Nothing waiting: nothing to load. Only later emails: a full look every 5 minutes is enough
        // (they can still move to today when the daily limit was raised).
        const waits = await queueWaits();
        if (waits === "no" || (waits === "later" && Date.now() - (lastLook.get(workspace.id) || 0) < 5 * 60_000)) return 0;
        lastLook.set(workspace.id, Date.now());
        await loadSettings();
        return sendDue(fetch, 1);
      });
      if (sent) console.log(`Outreach ${workspace.slug}: sent ${sent} queued email.`);
    } catch (error) {
      console.error(`Send queue for ${workspace.slug} failed:`, error instanceof Error ? error.message : error);
    }
  }
}

/** Replies and due follow-up drafts for every workspace. Never sends anything. */
async function sweepAll(): Promise<void> {
  for (const workspace of await listWorkspaces()) {
    try {
      const tenant = tenantFor(workspace, { id: 0, email: "worker", name: "Worker" }, "owner");
      const result = await runAs(tenant, async () => { await loadSettings(); return sweepInbox(); });
      if (result.found || result.drafted) console.log(`Inbox ${workspace.slug}: ${result.found} new replies, ${result.drafted} follow-up drafts.`);
    } catch (error) {
      console.error(`Inbox check for ${workspace.slug} failed:`, error instanceof Error ? error.message : error);
    }
  }
}

// Sending queued emails and checking the inbox run on their own timers, so a long client
// search or research run (often over an hour) no longer holds up "Send selected" emails
// or reply checks until it ends.
let queueBusy = false;
let sweepBusy = false;
const background = once ? null : setInterval(() => {
  if (stopping) return;
  if (!queueBusy && Date.now() - lastQueue > 20_000) {
    queueBusy = true;
    lastQueue = Date.now();
    void sendQueuesAll().catch(error => console.error("Send queue failed:", error instanceof Error ? error.message : error))
      .finally(() => { queueBusy = false; });
  }
  if (!sweepBusy && Date.now() - lastSweep > 30 * 60_000) {
    sweepBusy = true;
    lastSweep = Date.now();
    void sweepAll().catch(error => console.error("Inbox check failed:", error instanceof Error ? error.message : error))
      .finally(() => { sweepBusy = false; });
  }
}, 5000);

/** One job from start to finish (its result or error goes back to the dashboard). */
async function runJob(job: NonNullable<Awaited<ReturnType<typeof claimJob>>>): Promise<void> {
  const started = Date.now();
  console.log(`Job ${job.id}: ${job.kind} for workspace ${job.workspace_id}...`);
  // A long job tells the queue it is still alive, so it is never mistaken for a stopped one.
  const alive = setInterval(() => { void heartbeat(job.id).catch(() => undefined); }, 60_000);
  try {
    const workspace = await workspaceById(job.workspace_id);
    if (!workspace) throw new Error("The workspace no longer exists.");
    const tenant = tenantFor(workspace, { id: 0, email: job.created_by || "worker", name: "Worker" }, "owner");
    const result = await runAs(tenant, async () => {
      await loadSettings();
      return runHandler(job.kind as JobKind, JSON.parse(job.payload || "{}") as Record<string, unknown>);
    });
    await patiently(() => finishJob(job.id, true, result));
    console.log(`Job ${job.id} done in ${Math.round((Date.now() - started) / 1000)} s.`);
  } catch (error) {
    await patiently(() => finishJob(job.id, false, error)).catch(() => undefined);
    console.error(`Job ${job.id} failed:`, error instanceof Error ? error.message : error);
  } finally {
    clearInterval(alive);
  }
}

// Hero videos take a minute or two, so they get their own lane: a long client search
// (often over an hour) no longer keeps a just-uploaded video "being made smaller".
let quickBusy = false;
const quick = once ? null : setInterval(() => {
  if (stopping || quickBusy) return;
  quickBusy = true;
  void claimJob(name, "demo_video").then(job => job ? runJob(job) : undefined)
    .catch(error => console.error("Hero video lane:", error instanceof Error ? error.message : error))
    .finally(() => { quickBusy = false; });
}, 5000);

while (!stopping) {
  if (Date.now() - lastCleanup > 10 * 60_000) {
    const stale = await requeueStale().catch(() => 0);
    if (stale) console.log(`Marked ${stale} stuck job(s) as failed.`);
    lastCleanup = Date.now();
  }
  const job = await claimJob(name).catch(error => { console.error("Could not read the queue:", error instanceof Error ? error.message : error); return null; });
  if (!job) {
    if (once) break;
    await sleep(3000);
    continue;
  }
  await runJob(job);
  if (once) break;
}
if (background) clearInterval(background);
if (quick) clearInterval(quick);
for (let n = 0; n < 300 && quickBusy; n++) await sleep(1000);
// Let an email that is being sent right now finish before the worker exits.
for (let n = 0; n < 60 && (queueBusy || sweepBusy); n++) await sleep(1000);
process.exit(0);
