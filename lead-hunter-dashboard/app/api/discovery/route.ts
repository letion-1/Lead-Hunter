import { randomUUID } from "node:crypto";
import { parse } from "csv-parse/sync";
// INTRIGUE_AI_SEARCH_ROUTER_V1
import { reconcileDiscoveryRows } from "./contact-reconcile"; // INTRIGUE_DISCOVERY_CONTACT_RECONCILE_V1
import { TARGETS } from "../../lib/maps-scraper";
import { cleanText, csvCell, jobFile, loadJob, saveJob, type DiscoveryJob, type MapRow } from "../../lib/discovery-run";
import { readStored } from "../../lib/files";
import { openJobs, startJob, usesWorker } from "../../lib/jobs";
import { cancelDiscovery, checkDiscovery } from "../../lib/discovery-status";
import { setting } from "../../lib/settings";
import { isLocalRequest, isLocalWrite, localOnly } from "../../lib/local-request";

const localRequest = (request: Request) => isLocalRequest(request);

export async function GET(request: Request) {
  if (!(await localRequest(request))) return localOnly();
  try {
    const job = await checkDiscovery(await loadJob());
    if (!job) return Response.json({ job: null, preview: [] }, { headers: { "Cache-Control": "no-store" } });
    const content = job.status === "completed" ? await readStored(jobFile(job.id, "leads.csv")) : null;
    if (content !== null) {
      const rawRows = parse(content, { columns: true, bom: true, skip_empty_lines: true }) as MapRow[];
      const mergedRows = await reconcileDiscoveryRows(rawRows);
      const headings = rawRows.length ? Object.keys(rawRows[0]) : [];
      const mergedCsv = headings.length
        ? [headings.map(csvCell).join(","), ...mergedRows.map(row => headings.map(h => csvCell(row[h] || "")).join(","))].join("\r\n") + "\r\n"
        : content;
      if (new URL(request.url).searchParams.get("download") === "1") {
        return new Response(mergedCsv, {
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="intrigue_discovery_leads.csv"',
            "Cache-Control": "no-store",
          },
        });
      }
      return Response.json({ job, preview: mergedRows.slice(0, 10) }, { headers: { "Cache-Control": "no-store" } });
    }
    return Response.json({ job, preview: [] }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Discovery read failed:", error);
    return Response.json({ error: "Could not read discovery status" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) {
    return localOnly();
  }
  try {
    const body = await request.text();
    if (body.length > 1000) return Response.json({ error: "Invalid request" }, { status: 400 });
    const input = JSON.parse(body) as Record<string, unknown>;
    const industry = cleanText(input.industry);
    const city = cleanText(input.city);
    const country = cleanText(input.country);
    const target = Number(input.target);
    const collectEmails = input.collectEmails !== false;
    const providerRequested: "osm" | "maps" | "keyword" | "x" = input.provider === "keyword" ? "keyword"
      : input.provider === "osm" ? "osm" : input.provider === "x" ? "x" : "maps";
    // X: the paid official API when a bearer token is set, otherwise Brave search of public x.com posts.
    const braveReady = Boolean(setting("BRAVE_SEARCH_API_KEY") && setting("BRAVE_STORAGE_RIGHTS_CONFIRMED") === "1");
    const xMode: "api" | "brave" | null = setting("X_BEARER_TOKEN") ? "api" : braveReady ? "brave" : null;
    if (providerRequested === "x" && !xMode) {
      return Response.json({ error: "X search needs X_BEARER_TOKEN (official X API, paid per post read) or a Brave Search key with BRAVE_STORAGE_RIGHTS_CONFIRMED=1 in lead-hunter-dashboard/.env.local." }, { status: 400 });
    }
    if (providerRequested === "keyword" && !(setting("BRAVE_SEARCH_API_KEY") && setting("BRAVE_STORAGE_RIGHTS_CONFIRMED") === "1")) {
      return Response.json({ error: "Licensed keyword provider unavailable. Configure a Brave API plan with storage rights before saving/exporting keyword results." }, { status: 400 });
    }
    const valid = (value: string) => value.length >= 2 && value.length <= 70 && /^[\p{L}\p{M}\p{N} .,&()\/-]+$/u.test(value);
    if (![industry, city, country].every(valid) || !(TARGETS as readonly number[]).includes(target)) {
      return Response.json({ error: "Check the city, country, industry, and target." }, { status: 400 });
    }
    const previous = await checkDiscovery(await loadJob());
    if (previous?.status === "running" && Date.now() - Date.parse(previous.startedAt) < 3 * 3600_000) {
      return Response.json({ error: "A discovery run is already in progress." }, { status: 409 });
    }
    const id = randomUUID();
    // Keep display names unchanged, but normalize the Google Maps query.
    const searchCity = city.normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC");
    const job: DiscoveryJob = {
      id, status: "running", industry, city, country, target, collectEmails, providerRequested, startedAt: new Date().toISOString(),
    };
    await saveJob(job);
    const queued = await startJob("discovery", { job, searchCity, xMode });
    // Remember the queue job, so the page can tell "waiting for the worker" from "stuck".
    if (queued > 0) await saveJob({ ...job, queueId: queued });
    return Response.json({ job, queued: queued > 0, waiting_jobs: usesWorker() ? (await openJobs()).length : 0 }, { status: 202 });
  } catch (error) {
    console.error("Discovery start failed:", error);
    return Response.json({ error: "Unable to start discovery. Check the development server terminal." }, { status: 500 });
  }
}

/** Cancel the running search, so it no longer blocks a new one. */
export async function DELETE(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  try {
    const job = await loadJob();
    if (!job || job.status !== "running") return Response.json({ job });
    return Response.json({ job: await cancelDiscovery(job) });
  } catch (error) {
    console.error("Discovery cancel failed:", error);
    return Response.json({ error: "Could not cancel the search." }, { status: 500 });
  }
}
