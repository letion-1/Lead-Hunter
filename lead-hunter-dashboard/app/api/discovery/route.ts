import { randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
// INTRIGUE_AI_SEARCH_ROUTER_V1
import { reconcileDiscoveryRows } from "./contact-reconcile"; // INTRIGUE_DISCOVERY_CONTACT_RECONCILE_V1
import { scraperPath, searchLanguage, TARGETS } from "../../lib/maps-scraper";

type DiscoveryJob = {
  id: string;
  status: "running" | "completed" | "failed";
  industry: string;
  city: string;
  country: string;
  target: number;
  collectEmails?: boolean;
  emailFound?: number;
  // INTRIGUE_DISCOVERY_OSM_FALLBACK_V1
  providerRequested?: "maps" | "osm" | "keyword" | "x";
  provider?: "google_maps" | "openstreetmap" | "licensed_keyword" | "x_api" | "x_brave";
  startedAt: string;
  finishedAt?: string;
  found?: number;
  exported?: number;
  message?: string;
};

type MapRow = Record<string, string>;

const root = path.resolve(process.cwd(), "..");
const base = path.join(root, "lead_data", "discovery_jobs");
const latest = path.join(base, "latest.json");

function localRequest(request: Request): boolean {
  if (process.env.NODE_ENV !== "development") return false;
  const host = request.headers.get("host") || "";
  const hostname = host.split(":")[0];
  if (!["localhost", "127.0.0.1"].includes(hostname)) return false;
  const origin = request.headers.get("origin");
  try {
    return !origin || new URL(origin).host === host;
  } catch {
    return false;
  }
}

async function loadJob(): Promise<DiscoveryJob | null> {
  try {
    return JSON.parse(await readFile(latest, "utf8")) as DiscoveryJob;
  } catch (error) {
    if (error && typeof error === "object" && "code" in error && error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function saveJob(job: DiscoveryJob): Promise<void> {
  await mkdir(base, { recursive: true });
  await writeFile(latest, JSON.stringify(job, null, 2), "utf8");
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function csvCell(value: string): string {
  return '"' + value.replaceAll('"', '""') + '"';
}

// INTRIGUE_DISCOVERY_EMAIL_V1: process native Google Maps scraper email column(s).
// Emails are website-discovered and unverified; never infer an address from a company name.
function websiteEmails(item: MapRow): string[] {
  const fields = Object.entries(item)
    .filter(([key]) => /^(?:emails?|e_mails?|contact_emails?)$/i.test(key))
    .map(([, value]) => String(value || ""));
  const matches = fields.flatMap(value => value.match(/[A-Z0-9][A-Z0-9._%+\-]*@[A-Z0-9.\-]+\.[A-Z]{2,24}/gi) || []);
  return [...new Set(matches.map(email => email.toLowerCase().replace(/[.,;:]+$/, "")))]
    .filter(email => email.length <= 254 && !/\.(?:png|jpe?g|gif|svg|webp|css|js|woff2?)$/i.test(email))
    .sort();
}

async function createExport(id: string, target: number, collectEmails: boolean): Promise<{ found: number; exported: number; emailFound: number }> {
  const folder = path.join(base, id);
  const rawPath = path.join(folder, "raw.csv");
  const content = existsSync(rawPath) ? await readFile(rawPath, "utf8") : "";
  if (!content.trim()) return { found: 0, exported: 0, emailFound: 0 };
  const rows = parse(content, { columns: true, bom: true, skip_empty_lines: true }) as MapRow[];
  const seen = new Set<string>();
  const cleaned: Record<string, string>[] = [];
  for (const item of rows) {
    const company = cleanText(item.title);
    if (!company) continue;
    const key = cleanText(item.cid) || `${company.toLowerCase()}|${cleanText(item.address).toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const emails = collectEmails ? websiteEmails(item) : [];
    cleaned.push({
      company,
      category: cleanText(item.category),
      address: cleanText(item.address),
      website: cleanText(item.website),
      phone: cleanText(item.phone),
      email: emails[0] || "",
      emails: emails.join("; "),
      email_status: emails.length ? "found" : !cleanText(item.website) ? "no_website" : collectEmails ? "not_found" : "not_scanned",
      review_rating: cleanText(item.review_rating),
      review_count: cleanText(item.review_count),
      google_maps: String(item.data_source || "").startsWith("x_") ? "" : cleanText(item.link),
      source_id: cleanText(item.cid),
      data_source: cleanText(item.data_source) || "google_maps",
      source_url: cleanText(item.source_url) || cleanText(item.link),
      // X posts that made this business a lead (empty for other sources).
      signal: cleanText(item.signal),
      status: item.data_source === "brave_keyword_licensed" || item.data_source === "x_brave" ? "needs_manual_verification" : "discovered_not_contacted",
    });
  }
  const headings = ["company", "category", "address", "website", "phone", "email", "emails", "email_status", "review_rating", "review_count", "google_maps", "source_id", "data_source", "source_url", "signal", "status"];
  // Keep the most established businesses (most reviews). Ones without a website stay in: they are web-development leads.
  const worth = (row: Record<string, string>) => (Number(row.review_count) || 0) + (row.website ? 5 : 0);
  const chosen = [...cleaned].sort((a, b) => worth(b) - worth(a)).slice(0, target);
  const csv = [headings.map(csvCell).join(","), ...chosen.map(row => headings.map(h => csvCell(row[h] || "")).join(","))].join("\r\n") + "\r\n";
  await writeFile(path.join(folder, "leads.csv"), csv, "utf8");
  return { found: cleaned.length, exported: chosen.length, emailFound: chosen.filter(row => Boolean(row.email)).length };
}

export async function GET(request: Request) {
  if (!localRequest(request)) return Response.json({ error: "Local development only" }, { status: 403 });
  try {
    const job = await loadJob();
    if (!job) return Response.json({ job: null, preview: [] }, { headers: { "Cache-Control": "no-store" } });
    const file = path.join(base, job.id, "leads.csv");
    if (job.status === "completed" && existsSync(file)) {
      const content = await readFile(file, "utf8");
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
  if (!localRequest(request) || request.headers.get("x-intrigue-local") !== "1") {
    return Response.json({ error: "Local development only" }, { status: 403 });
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
    const braveReady = Boolean(process.env.BRAVE_SEARCH_API_KEY && process.env.BRAVE_STORAGE_RIGHTS_CONFIRMED === "1");
    const xMode: "api" | "brave" | null = process.env.X_BEARER_TOKEN ? "api" : braveReady ? "brave" : null;
    if (providerRequested === "x" && !xMode) {
      return Response.json({ error: "X search needs X_BEARER_TOKEN (official X API, paid per post read) or a Brave Search key with BRAVE_STORAGE_RIGHTS_CONFIRMED=1 in lead-hunter-dashboard/.env.local." }, { status: 400 });
    }
    if (providerRequested === "keyword" && !(process.env.BRAVE_SEARCH_API_KEY && process.env.BRAVE_STORAGE_RIGHTS_CONFIRMED === "1")) {
      return Response.json({ error: "Licensed keyword provider unavailable. Configure a Brave API plan with storage rights before saving/exporting keyword results." }, { status: 400 });
    }
    // Without the scraper binary, a Maps request goes straight to the OpenStreetMap fallback.
    const binary = scraperPath();
    const valid = (value: string) => value.length >= 2 && value.length <= 70 && /^[\p{L}\p{N} .,&()\/-]+$/u.test(value);
    if (![industry, city, country].every(valid) || !(TARGETS as readonly number[]).includes(target)) {
      return Response.json({ error: "Check the city, country, industry, and target." }, { status: 400 });
    }
    const previous = await loadJob();
    if (previous?.status === "running") {
      return Response.json({ error: "A discovery run is already in progress." }, { status: 409 });
    }
    const id = randomUUID();
    const folder = path.join(base, id);
    await mkdir(folder, { recursive: true });
    const inputFile = path.join(folder, "queries.txt");
    const rawFile = path.join(folder, "raw.csv");
    const logFile = path.join(folder, "scraper.log");
    // Keep display names unchanged, but normalize the Google Maps query.
    const searchCity = city.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    await writeFile(inputFile, `${industry} in ${searchCity} ${country}\n`, "utf8");
    const job: DiscoveryJob = {
      id, status: "running", industry, city, country, target, collectEmails, providerRequested, startedAt: new Date().toISOString(),
    };
    await saveJob(job);
    // INTRIGUE_DISCOVERY_TWO_STAGE_V2: save business data before attempting website email lookups.
    // Never pass -email to the Google Maps browser: time-consuming site visits cannot discard Maps results.
    // maps_discovery.py runs the scraper in fast mode around the place (the scrolling mode stopped working).
    const mapsWorker = path.join(root, "maps_discovery.py");
    const mapsPython = path.join(root, ".venv", "Scripts", "python.exe");
    const workerArgs = (scraper: string): string[] => [mapsWorker, "--binary", scraper,
      "--industry", industry, "--city", searchCity, "--country", country,
      "--target", String(target), "--lang", searchLanguage(country), "--output", rawFile];
    let settled = false;
    let sourceUsed: "google_maps" | "openstreetmap" | "licensed_keyword" | "x_api" | "x_brave" = "google_maps";
    let fallbackFailure = "";

    // Additional enrichment reads ONLY the selected job's exported leads.csv.
    const enrich = async (): Promise<{ emailFound: number; warning?: string }> => {
      const python = path.join(root, ".venv", "Scripts", "python.exe");
      const worker = path.join(root, "intrigue_discovery_emails.py");
      if (!existsSync(python) || !existsSync(worker)) {
        return { emailFound: 0, warning: "Python email worker unavailable; businesses were saved." };
      }
      return new Promise(resolve => {
        const logFd = openSync(path.join(folder, "emails.log"), "a");
        const proc = spawn(python, [worker, path.join(folder, "leads.csv")], {
          cwd: root, windowsHide: true, stdio: ["ignore", logFd, logFd],
        });
        closeSync(logFd);
        let done = false;
        const complete = async (warning?: string) => {
          if (done) return;
          done = true;
          try {
            const output = await readFile(path.join(folder, "leads.csv"), "utf8");
            const rows = parse(output, { columns: true, bom: true, skip_empty_lines: true }) as MapRow[];
            resolve({ emailFound: rows.filter(row => Boolean(row.email)).length, warning });
          } catch (error) {
            resolve({ emailFound: 0, warning: warning || "Could not read enrichment output" });
          }
        };
        proc.once("error", error => { void complete("Email enrichment process failed: " + error.message); });
        proc.once("close", code => { void complete(code === 0 ? undefined : "Email enrichment exited with code " + code + "; see emails.log"); });
      });
    };

    const finish = async (scrapeWarning?: string) => {
      if (settled) return;
      settled = true;
      try {
        const { found, exported } = await createExport(id, target, false);
        if (found === 0) throw new Error(fallbackFailure || "Neither discovery provider returned usable business records. Check scraper.log and fallback.log.");
        const emails: { emailFound: number; warning?: string } = collectEmails ? await enrich() : { emailFound: 0 };
        await saveJob({ ...job, status: "completed", found, exported,
          emailFound: emails.emailFound, provider: sourceUsed, message: [scrapeWarning, emails.warning].filter(Boolean).join(" ") || undefined,
          finishedAt: new Date().toISOString() });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown Discovery error";
        await saveJob({ ...job, status: "failed", provider: sourceUsed, message, finishedAt: new Date().toISOString() });
      }
    };

    // INTRIGUE_DISCOVERY_OSM_FALLBACK_V1: local-only, one small OSM category lookup.
    // Public Nominatim/Overpass are NOT a production-scale business data backend.
    const launchOsm = (reason: string): void => {
      const python = path.join(root, ".venv", "Scripts", "python.exe");
      const osm = path.join(root, "intrigue_osm_discovery.py");
      if (!existsSync(python) || !existsSync(osm)) {
        fallbackFailure = "OSM fallback worker missing. Check Python .venv and intrigue_osm_discovery.py";
        void finish();
        return;
      }
      const logFd = openSync(path.join(folder, "fallback.log"), "a");
      const proc = spawn(python, [osm,
        "--industry", industry, "--city", city, "--country", country,
        "--target", String(target), "--output", rawFile], {
        cwd: root, windowsHide: true, stdio: ["ignore", logFd, logFd],
      });
      closeSync(logFd);
      let answered = false;
      proc.once("error", error => {
        if (answered) return;
        answered = true;
        fallbackFailure = "OSM discovery process failed: " + error.message;
        void finish();
      });
      proc.once("close", code => {
        if (answered) return;
        answered = true;
        if (code !== 0) {
          fallbackFailure = "OpenStreetMap category discovery failed; see fallback.log. " +
            (reason === "maps_missing" ? "The Google Maps scraper is not installed (see README)." : reason ? "Google Maps also failed." : "") + " No original leads changed.";
          void finish();
          return;
        }
        sourceUsed = "openstreetmap";
        const lead = reason === "maps_missing"
          ? "The Google Maps scraper is not installed (see README), so OpenStreetMap was used: "
          : reason ? "Google Maps failed; switched to OpenStreetMap: " : "OpenStreetMap: ";
        const message = lead + "broad-category matches, not an exact keyword match. © OpenStreetMap contributors, ODbL.";
        void finish(message);
      });
    };

    // INTRIGUE_AI_SEARCH_ROUTER_V1: keyword provider is opt-in and has separate logs. No automatic paid-provider fallback.
    const launchKeyword = (): void => {
      const script = path.join(process.cwd(), "tools", "intrigue-keyword-discovery.cjs");
      if (!existsSync(script)) {
        fallbackFailure = "Keyword adapter missing. No business data changed.";
        void finish(); return;
      }
      const logFd = openSync(path.join(folder, "keyword.log"), "a");
      const proc = spawn(process.execPath, [script,
        "--industry", industry, "--city", city, "--country", country,
        "--target", String(target), "--output", rawFile], {
        cwd: root, windowsHide: true, stdio: ["ignore", logFd, logFd],
      });
      closeSync(logFd);
      let responded = false;
      proc.once("error", error => {
        if (responded) return; responded = true;
        fallbackFailure = "Keyword adapter process failed: " + error.message;
        void finish();
      });
      proc.once("close", code => {
        if (responded) return; responded = true;
        if (code !== 0) {
          fallbackFailure = "Licensed keyword discovery failed. See this job's keyword.log.";
          void finish(); return;
        }
        sourceUsed = "licensed_keyword";
        void finish("Keyword results are unverified business website candidates. Review niche fit and source terms before import.");
      });
    };

    // Read-only X search (x_leads.py). It never posts, replies or sends messages.
    const launchX = (mode: "api" | "brave"): void => {
      const python = path.join(root, ".venv", "Scripts", "python.exe");
      const worker = path.join(root, "x_leads.py");
      if (!existsSync(python) || !existsSync(worker)) {
        fallbackFailure = "X search worker missing. Check the Python .venv and x_leads.py.";
        void finish(); return;
      }
      const logFd = openSync(path.join(folder, "x.log"), "a");
      const proc = spawn(python, [worker, "--mode", mode,
        "--industry", industry, "--city", city, "--country", country,
        "--target", String(target), "--output", rawFile], {
        cwd: root, windowsHide: true, stdio: ["ignore", logFd, logFd],
        env: { ...process.env, PYTHONIOENCODING: "utf-8" },
      });
      closeSync(logFd);
      let responded = false;
      proc.once("error", error => {
        if (responded) return; responded = true;
        fallbackFailure = "X search process failed: " + error.message;
        void finish();
      });
      proc.once("close", code => {
        if (responded) return; responded = true;
        if (code !== 0) {
          fallbackFailure = "X search found nothing or failed. See this job's x.log.";
          void finish(); return;
        }
        sourceUsed = mode === "api" ? "x_api" : "x_brave";
        void finish(mode === "api"
          ? "Businesses whose recent public posts on X mention a need (last 7 days, official X API)."
          : "Businesses found through public X posts (Brave search). Their websites were looked up separately: check them before import.");
      });
    };

    // One bounded retry if Maps returns an empty file. Never delete previous jobs.
    const launch = (attempt: number): void => {
      if (!binary || !existsSync(mapsPython) || !existsSync(mapsWorker)) { launchOsm("maps_missing"); return; }
      const fd = openSync(path.join(folder, "maps.log"), "a");
      const child = spawn(mapsPython, workerArgs(binary), {
        cwd: root, windowsHide: true, stdio: ["ignore", fd, fd],
        env: { ...process.env, PYTHONIOENCODING: "utf-8" },
      });
      closeSync(fd);
      let answered = false;
      child.once("error", error => {
        if (answered) return;
        answered = true;
        void finish("Scraper process failed: " + error.message);
      });
      child.once("close", code => {
        if (answered) return;
        answered = true;
        void (async () => {
          const raw = await readFile(rawFile, "utf8").catch(() => "");
          if (!raw.trim() && attempt < 2) {
            await writeFile(logFile, "\nINTRIGUE: Maps returned no records; retrying once.\n", { flag: "a" });
            launch(attempt + 1);
            return;
          }
          if (!raw.trim()) {
            launchOsm("maps_unavailable");
            return;
          }
          const warning = code !== 0 && raw.trim() ? "Scraper reported an error but returned partial business data; inspect scraper.log." : undefined;
          await finish(warning);
        })().catch(error => { void finish(error instanceof Error ? error.message : "Discovery callback failed"); });
      });
    };
    if (providerRequested === "osm") launchOsm("");
    else if (providerRequested === "keyword") launchKeyword();
    else if (providerRequested === "x") launchX(xMode!);
    else if (!binary) launchOsm("maps_missing");
    else launch(1);
    return Response.json({ job }, { status: 202 });
  } catch (error) {
    console.error("Discovery start failed:", error);
    return Response.json({ error: "Unable to start discovery. Check the development server terminal." }, { status: 500 });
  }
}

