// Supabase data traffic: list pages must not download the whole database again on every look,
// and what they keep in memory must never be out of date.
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";

const folder = mkdtempSync(path.join(tmpdir(), "lead-hunter-traffic-"));
process.env.DATABASE_URL = "postgres://pglite.invalid/test";
process.env.LEAD_HUNTER_WORK_DIR = folder;
process.env.SUPABASE_URL = "https://files.invalid";
process.env.SUPABASE_SERVICE_ROLE_KEY = "test";

const sql = await import("../app/lib/sql.ts");
const db = await import("../app/lib/db.ts");
const cache = await import("../app/lib/row-cache.ts");
const files = await import("../app/lib/files.ts");
const need = await import("../app/lib/website-need.ts");
const jobs = await import("../app/lib/jobs.ts");
const queue = await import("../app/send-queue.ts");

const pg = new PGlite();
let bytes = 0;
const run = async (text: string, params: unknown[] = []) => {
  const result = params.length ? await pg.query(text, params) : (await pg.exec(text)).at(-1);
  const rows = (result?.rows || []) as Record<string, unknown>[];
  for (const row of rows) bytes += JSON.stringify(row).length;
  return { rows, rowCount: result?.affectedRows ?? rows.length };
};
sql.setPostgresPool({ query: run, connect: async () => ({ query: run, release: () => undefined }) });
const cost = async <T,>(work: () => Promise<T>): Promise<[T, number]> => { bytes = 0; const value = await work(); return [value, bytes]; };

const id = (n: number) => `imp-${String(n).padStart(24, "0")}`;
// With a zero character, which some websites contain and Postgres refuses in JSON.
const TEXT = "\u0000" + "Worte auf der Seite. ".repeat(1000);
const research = (site: string, extra = {}) => JSON.stringify({ evidence_status: "read", website: site, signals: [{ id: "not_mobile_friendly", present: true }],
  pages: [{ url: site, excerpt: TEXT }], ...extra });

before(async () => {
  await pg.waitReady;
  await db.insertImportedProspects(Array.from({ length: 20 }, (_, n) => ({ lead_number: id(n), company: `Firma ${n}`, website: `https://f${n}.de/` })));
  for (let n = 0; n < 20; n++) await db.database().run("INSERT INTO research_results (lead_number, data, updated_at) VALUES (?, ?, 'x')", [id(n), research(`https://f${n}.de/`)]);
});
after(async () => { sql.setPostgresPool(null); await pg.close(); rmSync(folder, { recursive: true, force: true }); });

describe("data traffic", () => {
  test("the Websites list never downloads page texts, and a second look is small", async () => {
    const [list, first] = await cost(() => need.websiteLeads());
    assert.equal(list.length, 20);
    assert.ok(list.every(lead => lead.need.problems.some(p => p.id === "not_mobile")));
    assert.ok(first < TEXT.length * 2, `${first} bytes`);
    const [again, second] = await cost(() => need.websiteLeads());
    assert.deepEqual(again, list);
    assert.ok(second < first / 3, `${second} of ${first} bytes`);
  });

  test("changes made anywhere show at once: updates, same-time rewrites, new and deleted rows", async () => {
    await db.listProspects();
    await pg.query(`UPDATE ws_default.prospects SET email = 'new@f1.de' WHERE lead_number = $1`, [id(1)]);
    assert.equal((await db.listProspects()).find(l => l.lead_number === id(1))?.email, "new@f1.de");
    // Python's rescore keeps updated_at, so the time alone would miss it.
    await pg.query(`UPDATE ws_default.research_results SET data = $1 WHERE lead_number = $2`, [research("https://f2.de/", { signals: [] }), id(2)]);
    assert.deepEqual((await need.websiteLeads()).find(l => l.lead_number === id(2))?.need.problems, []);
    await db.saveReview(id(3), "REJECTED", "no", "tester");
    assert.equal((await db.listProspects()).find(l => l.lead_number === id(3))?.human_decision, "REJECTED");
    await db.deleteProspects([id(4)], "tester");
    await db.insertImportedProspects([{ lead_number: id(50), company: "Neu" }]);
    const ids = (await db.listProspects()).map(l => l.lead_number);
    assert.ok(!ids.includes(id(4)) && ids.includes(id(50)));
    for (const lead of await db.listProspects()) assert.deepEqual(lead, await db.getProspect(lead.lead_number), "the list shows exactly what a single read shows");
  });

  test("a rolled back change is not kept", async () => {
    await assert.rejects(db.tx(async t => {
      await t.run("UPDATE prospects SET company = 'Falsch' WHERE lead_number = ?", [id(5)]);
      assert.equal((await db.listProspects()).find(l => l.lead_number === id(5))?.company, "Falsch");
      throw new Error("stop");
    }));
    assert.equal((await db.listProspects()).find(l => l.lead_number === id(5))?.company, "Firma 5");
  });

  test("readOnce reads each thing once and sees its own writes to files", async () => {
    await files.writeStored("x/a.json", "one");
    await cache.readOnce(async () => {
      assert.equal(await files.readStored("x/a.json"), "one");
      assert.equal((await cost(() => files.readStored("x/a.json")))[1], 0);
      await files.writeStored("x/a.json", "two");
      assert.equal(await files.readStored("x/a.json"), "two");
    });
    assert.equal(await files.readStored("x/a.json"), "two");
  });

  test("the worker's idle questions stay tiny", async () => {
    const [job, size] = await cost(() => jobs.claimJob("pc-1"));
    assert.equal(job, null);
    assert.ok(size < 20);
    const hour = 3600_000, at = Date.now();
    assert.equal(await queue.queueWaits(at), "no");
    const add = (when: number) => db.database().run(`INSERT INTO send_queue (lead_number, to_email, content_hash, status, not_before, actor, created_at, updated_at)
      VALUES (?, 'a@b.de', 'h', 'queued', ?, '', '', '')`, [id(6), new Date(when).toISOString()]);
    await add(at + hour);
    assert.equal(await queue.queueWaits(at), "later");
    await add(at - hour);
    assert.equal(await queue.queueWaits(at), "due");
  });

  test("a video keeps the same link while most of its time is left", async () => {
    const real = globalThis.fetch;
    let asked = 0;
    globalThis.fetch = (async () => Response.json({ signedURL: `/object/sign/x?token=${++asked}` })) as typeof fetch;
    try {
      const first = await files.signedMediaUrl("video/a.mp4", 3600);
      assert.equal(await files.signedMediaUrl("video/a.mp4", 3600), first);
      assert.notEqual(await files.signedMediaUrl("video/b.mp4", 3600), first);
      assert.equal(asked, 2);
    } finally { globalThis.fetch = real; }
  });
});
