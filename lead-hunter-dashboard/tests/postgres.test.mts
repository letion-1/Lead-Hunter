// Hosted mode (Supabase): the same code against a real Postgres, run in-process with PGlite.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-pg-"));
process.env.DATABASE_URL = "postgres://pglite.invalid/test";
process.env.LEAD_HUNTER_WORK_DIR = folder;
process.env.LEAD_HUNTER_SETUP_TOKEN = "setup-token-0123456789";
process.env.LEAD_HUNTER_SECRET_KEY = "test secret key for sealing";
delete process.env.SUPABASE_URL;

const sql = await import("../app/lib/sql.ts");
const db = await import("../app/lib/db.ts");
const control = await import("../app/lib/control.ts");
const tenant = await import("../app/lib/tenant.ts");
const settings = await import("../app/lib/settings.ts");
const files = await import("../app/lib/files.ts");
const jobs = await import("../app/lib/jobs.ts");
const connections = await import("../app/lib/connections.ts");
const proposals = await import("../app/proposal-store.ts");
const dnc = await import("../app/lib/do-not-contact.ts");

// PGlite is one connection; hand it out like a pool, one borrower at a time.
const pg = new PGlite();
let queue: Promise<void> = Promise.resolve();
const run = async (text: string, params: unknown[] = []) => {
  if (params.length) {
    const result = await pg.query(text, params);
    return { rows: result.rows as Record<string, unknown>[], rowCount: result.affectedRows ?? result.rows.length };
  }
  const results = await pg.exec(text);
  const last = results[results.length - 1];
  return { rows: (last?.rows || []) as Record<string, unknown>[], rowCount: last?.affectedRows ?? last?.rows.length ?? 0 };
};
sql.setPostgresPool({
  query: async (text, params) => { await queue; return run(text, params); },
  connect: async () => {
    const previous = queue;
    let release = () => {};
    queue = previous.then(() => new Promise<void>(resolve => { release = resolve; }));
    await previous;
    return { query: run, release: () => release() };
  },
});

const QUOTE = "Senden Sie uns Schadensbilder und wir ermitteln die anfallenden Kosten.";
const LEAD = "imp-" + "p".repeat(24);

before(async () => { await pg.waitReady; });
after(async () => { sql.setPostgresPool(null); await pg.close(); rmSync(folder, { recursive: true, force: true }); });

describe("postgres", () => {
  test("prospects, review and the approval flow work unchanged", async () => {
    await db.insertImportedProspects([{ lead_number: LEAD, company: "Beispiel Karosserie", website: "https://www.beispiel.de/", phone: "0211 1234567" }]);
    const lead = await db.getProspect(LEAD);
    assert.equal(lead?.domain, "beispiel.de");
    assert.equal(lead?.human_decision, "PENDING");
    await assert.rejects(() => db.insertImportedProspects([{ lead_number: LEAD, company: "Duplicate" }]));

    await db.database().run("INSERT INTO research_results (lead_number, data, ai_status, updated_at) VALUES (?, ?, 'evidence_only', ?)",
      [LEAD, JSON.stringify({ evidence_status: "read", pages: [{ url: "https://beispiel.de/s", excerpt: `Intro. ${QUOTE}` }] }), db.now()]);
    await db.database().run(`INSERT INTO opportunities (lead_number, service, fit, confidence, title, hypothesis, insight_question, reasons, evidence, source, created_at)
      VALUES (?, 'ai_automation', 60, 'medium', 't', 'h', 'q', '[]', ?, 'rules', ?)`,
      [LEAD, JSON.stringify([{ signal: "quote_request", label: "Quotes", url: "https://beispiel.de/s", quote: QUOTE }]), db.now()]);
    await db.saveReview(LEAD, "SHORTLIST", "Good fit", "tester");
    await db.saveReview(LEAD, "SHORTLIST", "Good fit", "tester");
    assert.deepEqual((await db.reviewHistory(LEAD)).map(e => e.decision), ["SHORTLIST"]);
    await assert.rejects(() => db.saveReview(LEAD, "APPROVED" as never, "", "tester"), "the CHECK constraint holds");

    assert.equal((await proposals.createDraft(LEAD)).code, 200);
    const draft = (await proposals.readDraft(LEAD))!;
    assert.equal((await proposals.approveDraft(LEAD, proposals.contentHash(draft), "tester", "")).code, 200);
    assert.equal((await proposals.readDraft(LEAD))?.status, "APPROVED");
    assert.deepEqual((await db.approvalHistory(LEAD)).map(e => e.action), ["APPROVED"]);
    await db.database().run(`INSERT INTO prospect_scores (lead_number, score, breakdown, reasons, top_service, research_status, scored_at)
      VALUES (?, 72, '{}', '[]', 'ai_automation', 'read', ?)`, [LEAD, db.now()]);
    const ranked = await db.rankedProspects();
    assert.equal(ranked.length, 1);
    assert.equal(ranked[0].has_proposal, true);
    assert.equal(ranked[0].opportunities.length, 1);

    await dnc.addDoNotContact("info@beispiel.de", "asked", LEAD, "tester");
    assert.ok(await dnc.blockedBy("Info@Beispiel.de"));
  });

  test("workspaces are separate schemas; settings are sealed and cached per request", async () => {
    await control.createFirstOwner("setup-token-0123456789", "o@x.de", "Olga", "a long enough password");
    assert.ok("user" in await control.signIn("o@x.de", "a long enough password"));
    const b = await control.createWorkspace("Client B GmbH", null);
    const asB = control.tenantFor(b, null, "owner");
    await tenant.runAs(asB, async () => {
      assert.equal((await db.listProspects()).length, 0, "workspace B starts empty");
      await settings.saveSetting("OPENROUTER_API_KEY", "client-b-key");
      assert.equal(settings.setting("OPENROUTER_API_KEY"), "client-b-key");
      assert.equal(settings.workerEnv().LEAD_HUNTER_PG_SCHEMA, sql.schemaFor(b.slug));
    });
    await tenant.runAs(asB, async () => {
      assert.equal(settings.setting("OPENROUTER_API_KEY"), undefined, "nothing is read until the request loads settings");
      await settings.loadSettings();
      assert.equal(settings.setting("OPENROUTER_API_KEY"), "client-b-key");
    });
    const raw = await pg.query<{ value: string }>(`SELECT value FROM "${sql.schemaFor(b.slug)}".workspace_settings WHERE key = 'OPENROUTER_API_KEY'`);
    assert.match(raw.rows[0].value, /^enc:v1:/);
    assert.equal((await db.listProspects()).length, 1, "the default workspace still has its prospect");
  });

  test("files and connected accounts live in the database, sealed", async () => {
    await files.writeStored("research_jobs/latest.json", JSON.stringify({ status: "running" }));
    assert.equal(JSON.parse(String(await files.readStored("research_jobs/latest.json"))).status, "running");
    const asDefault = control.tenantFor({ id: 1, slug: "default", name: "D", created_at: "" }, null, "owner");
    await tenant.runAs(asDefault, async () => {
      await settings.loadSettings();
      await connections.writeConnection("microsoft.json", JSON.stringify({ access_token: "secret-token" }));
      assert.match(String(connections.readConnection("microsoft.json")), /secret-token/);
    });
    await tenant.runAs(asDefault, async () => {
      await settings.loadSettings();
      assert.match(String(connections.readConnection("microsoft.json")), /secret-token/, "a later request sees it");
    });
    const stored = await pg.query<{ content: string }>(`SELECT content FROM ws_default.workspace_files WHERE path = 'connections/microsoft.json'`);
    assert.ok(!stored.rows[0].content.includes("secret-token"));
  });

  test("jobs are queued for the worker, claimed once and finished", async () => {
    assert.equal(jobs.usesWorker(), true);
    const id = await jobs.startJob("research_batch", { limit: 3, ai: false });
    assert.equal((await jobs.openJobs("research_batch")).length, 1);
    const claimed = await jobs.claimJob("test-worker");
    assert.equal(claimed?.id, id);
    assert.equal(await jobs.claimJob("other-worker"), null, "a job is handed out once");
    await jobs.finishJob(id, true, { code: 0 });
    assert.equal((await jobs.readJob(id))?.status, "done");
    assert.equal((await jobs.openJobs()).length, 0);
  });

  test("the studio gallery works on Postgres", async () => {
    const store = await import("../app/video-store.ts");
    const gallery = await import("../app/video-gallery.ts");
    const project = await store.createProject({ title: "Gallery check" });
    const file = `video/${project.batch}/s1-still-abc.png`;
    const shots = project.shots.map(s => ({ ...s, still: { ...s.still, state: "ready", file, prompt: "A red car" } }));
    await db.database().run("UPDATE video_projects SET shots = ? WHERE id = ?", [JSON.stringify(shots), project.id]);
    for (let n = 0; n < 2; n++) await gallery.keepGenerations(await store.studioProjects());
    const { assets, total } = await gallery.listAssets({ kind: "picture", search: "RED gallery" });
    assert.equal(total, 1);
    assert.deepEqual([assets[0].file, assets[0].exact, assets[0].project_id], [file, false, project.id]);
    assert.match(String((await store.deleteGeneration(assets[0].id)).error), /in use/);
    assert.equal((await store.removeProject(project.id)).code, 200);
    assert.equal((await gallery.listAssets()).total, 0);
  });

  test("a video step whose worker or connection stopped is freed instead of blocking the project", async () => {
    const store = await import("../app/video-store.ts");
    const project = await store.createProject({});
    const minutesAgo = (n: number) => new Date(Date.now() - n * 60_000).toISOString();
    const making = async (started: string) => {
      const shots = (await store.readProject(project.id))!.shots.map(s => ({ ...s, still: { ...s.still, state: "making", started } }));
      await db.database().run("UPDATE video_projects SET shots = ? WHERE id = ?", [JSON.stringify(shots), project.id]);
      return (await store.readProject(project.id))!;
    };
    const state = async (p: Awaited<ReturnType<typeof making>>) => (await store.releaseStopped(p)).shots[0].still.state;

    assert.equal(await state(await making(minutesAgo(0))), "making", "a step that only just started is left alone");
    // Waiting for the worker, then running with a worker that is alive: still being made.
    const id = await jobs.startJob("video_studio", { id: project.id, action: "stills", shots: [project.shots[0].id] });
    const stuck = await making(minutesAgo(5));
    assert.equal(await state(stuck), "making");
    assert.equal((await jobs.claimJob("pc-100"))?.id, id);
    assert.equal(await state(stuck), "making");
    // The worker went quiet.
    await pg.query("UPDATE lh_control.jobs SET started_at = $1 WHERE id = $2", [minutesAgo(13), id]);
    const freed = await store.releaseStopped(stuck);
    assert.equal(freed.shots[0].still.state, "failed");
    assert.match(freed.shots[0].still.error, /Try again/);
    assert.equal(store.busy(freed), false);
    assert.equal((await jobs.readJob(id))?.status, "failed");
    // The job ended, but its result never reached the project (connection lost while saving).
    assert.equal(await state(await making(minutesAgo(5))), "failed");
  });

  test("a worker that starts again ends only the jobs its stopped predecessor left open", async () => {
    const own = await jobs.startJob("video_studio", { id: 1 });
    const other = await jobs.startJob("video_studio", { id: 2 });
    const live = await jobs.startJob("video_studio", { id: 3 });
    for (const worker of ["my-pc-100", "my-pc-two-100", "my-pc-200"]) await jobs.claimJob(worker);
    assert.equal(await jobs.endOwnStopped("my-pc", pid => pid === 200), 1);
    assert.deepEqual([(await jobs.readJob(own))?.status, (await jobs.readJob(other))?.status, (await jobs.readJob(live))?.status], ["failed", "running", "running"]);
    for (const id of [other, live]) await jobs.stopJob(id, "test over");
  });

  test("a Discovery search the worker never picks up says so, and a lost one fails instead of running forever", async () => {
    const run = await import("../app/lib/discovery-run.ts");
    const status = await import("../app/lib/discovery-status.ts");
    const old = new Date(Date.now() - 30 * 60_000).toISOString();
    const job = { id: "11111111-2222-3333-4444-555555555555", status: "running" as const, industry: "architects", city: "Düsseldorf", country: "Germany", target: 50, startedAt: old };
    await run.saveJob(job);
    const id = await jobs.startJob("discovery", { job, searchCity: "Dusseldorf", xMode: null });
    await pg.query("UPDATE lh_control.jobs SET created_at = $1 WHERE id = $2", [old, id]);
    // Old searches have no queueId saved: the queue job is found by the search id.
    const waiting = await status.checkDiscovery(await run.loadJob());
    assert.equal(waiting?.status, "running");
    assert.match(String(waiting?.waiting), /worker is probably not running/);
    // The worker took it, then went quiet (PC asleep): the run fails with a plain reason.
    assert.equal((await jobs.claimJob("pc"))?.id, id);
    await pg.query("UPDATE lh_control.jobs SET started_at = $1 WHERE id = $2", [old, id]);
    const lost = await status.checkDiscovery(await run.loadJob());
    assert.equal(lost?.status, "failed");
    assert.match(String(lost?.message), /stopped in the middle/);
    assert.equal((await run.loadJob())?.status, "failed", "saved, so a new search is no longer blocked");
    assert.equal((await jobs.readJob(id))?.status, "failed");
    // Cancel from the page: a queued search is taken off the queue.
    const next = { ...job, id: "66666666-2222-3333-4444-555555555555", startedAt: new Date().toISOString() };
    const nextId = await jobs.startJob("discovery", { job: next, searchCity: "Dusseldorf", xMode: null });
    await run.saveJob({ ...next, queueId: nextId });
    assert.equal((await status.checkDiscovery(await run.loadJob()))?.status, "running");
    assert.equal((await status.cancelDiscovery((await run.loadJob())!)).message, "Search cancelled.");
    assert.equal((await jobs.readJob(nextId))?.status, "failed");
    assert.equal((await jobs.openJobs()).length, 0);
  });

  test("Ready for draft queues research behind a run that is already going, and skips leads researched by then", async () => {
    const runner = await import("../app/lib/research-runner.ts");
    assert.equal(await runner.startResearch({ limit: 1, ai: false, leads: ["imp-aaaaaaaaaaaaaaaaaaaaaaaa"] }), "started");
    assert.equal(await runner.startResearch({ limit: 1, ai: false, leads: ["imp-bbbbbbbbbbbbbbbbbbbbbbbb"] }), "busy", "without queue it still says busy");
    assert.equal(await runner.startResearch({ limit: 1, ai: false, leads: ["imp-bbbbbbbbbbbbbbbbbbbbbbbb"], queue: true, onlyNew: true }), "queued");
    assert.equal((await jobs.openJobs("research_batch")).length, 2, "the worker runs it after the first one");
    for (const job of await jobs.openJobs("research_batch")) await jobs.finishJob(job.id, true, {});
    // LEAD was researched in the first test, so the queued run has nothing left to do (no Python started).
    assert.deepEqual(await runner.runResearchBatch({ limit: 1, ai: false, leads: [LEAD], onlyNew: true }), { code: 0 });
  });
});

test("the embedded table definitions match db/*.sql (run node tools/embed-sql.mjs after editing them)", async () => {
  const { generated } = await import("../tools/embed-sql.mjs");
  const { readFileSync } = await import("node:fs");
  assert.equal(readFileSync(new URL("../app/lib/schema-sql.ts", import.meta.url), "utf8").replace(/\r\n/g, "\n"), generated());
});
