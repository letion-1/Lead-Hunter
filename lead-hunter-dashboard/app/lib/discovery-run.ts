// Runs one Google Maps / OpenStreetMap / keyword / X discovery job to the end.
// Started by the Discovery page: in the background of the dashboard locally, or by the
// worker when the dashboard is hosted (see jobs.ts). The job folder is on this machine's
// disk because the scraper and the Python workers write files; the job status and the
// exported leads.csv are also put in the shared store (files.ts) for the dashboard.
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { pythonExe, rootDir as root } from "./db";
import { diskPath, readStored, syncToStore, writeStored } from "./files";
import { noResultsMessage, scraperPath, searchLanguage } from "./maps-scraper";
import { workerEnv } from "./settings";

export type DiscoveryJob = {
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
  /** Hosted mode: the queue job that runs this search (lets the page tell "waiting" from "stuck"). */
  queueId?: number;
  /** Shown while running, e.g. "Waiting for the PC worker". Set by the status check, never saved. */
  waiting?: string;
};

/** A whole search (Maps, fallback and website emails) is stopped after this long. */
export const DISCOVERY_DEADLINE_MINUTES = 90;

export type MapRow = Record<string, string>;


export const jobFile = (id: string, name: string) => `discovery_jobs/${id}/${name}`;
const LATEST = "discovery_jobs/latest.json";

export async function loadJob(): Promise<DiscoveryJob | null> {
  const text = await readStored(LATEST);
  return text ? JSON.parse(text) as DiscoveryJob : null;
}

export async function saveJob(job: DiscoveryJob): Promise<void> {
  await writeStored(LATEST, JSON.stringify(job, null, 2));
}

export function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function csvCell(value: string): string {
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

export async function createExport(id: string, target: number, collectEmails: boolean): Promise<{ found: number; exported: number; emailFound: number }> {
  const folder = path.dirname(diskPath(jobFile(id, "raw.csv")));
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


export type DiscoveryPayload = { job: DiscoveryJob; searchCity: string; xMode: "api" | "brave" | null;
  /** Called when the run moves on (a client search shows it): "emails" with how many businesses it is looking up. */
  onPhase?: (phase: { step: "emails"; businesses: number }) => void };

/** Run the job; resolves when its status is completed or failed. */
export async function runDiscoveryJob(input: Record<string, unknown>): Promise<DiscoveryJob | null> {
  const { job, searchCity, xMode, onPhase } = input as unknown as DiscoveryPayload;
  const { id, industry, city, country, target } = job;
  const collectEmails = job.collectEmails !== false;
  const providerRequested = job.providerRequested || "maps";
  const binary = scraperPath();
  const folder = path.dirname(diskPath(jobFile(id, "raw.csv")));
  await mkdir(folder, { recursive: true });
  const inputFile = path.join(folder, "queries.txt");
  const rawFile = path.join(folder, "raw.csv");
  const logFile = path.join(folder, "scraper.log");
  await writeFile(inputFile, `${industry} in ${searchCity} ${country}
`, "utf8");
  let resolveDone: () => void = () => {};
  const done = new Promise<void>(resolve => { resolveDone = resolve; });
    // INTRIGUE_DISCOVERY_TWO_STAGE_V2: save business data before attempting website email lookups.
    // Never pass -email to the Google Maps browser: time-consuming site visits cannot discard Maps results.
    // maps_discovery.py runs the scraper in fast mode around the place (the scrolling mode stopped working).
    const mapsWorker = path.join(root, "maps_discovery.py");
    const mapsPython = pythonExe();
    const workerArgs = (scraper: string): string[] => [mapsWorker, "--binary", scraper,
      "--industry", industry, "--city", searchCity, "--country", country,
      "--target", String(target), "--lang", searchLanguage(country), "--output", rawFile];
    let settled = false;
    // This run's own result: the shared "latest" file may already belong to a newer search.
    let final: DiscoveryJob | null = null;
    let sourceUsed: "google_maps" | "openstreetmap" | "licensed_keyword" | "x_api" | "x_brave" = "google_maps";
    let fallbackFailure = "";
    // Every helper program this run starts, so a run that hangs can be stopped (see deadline below).
    const children = new Set<ReturnType<typeof spawn>>();
    const track = (child: ReturnType<typeof spawn>) => { children.add(child); child.once("close", () => children.delete(child)); return child; };
    let timedOut = false;

    // Additional enrichment reads ONLY the selected job's exported leads.csv.
    const enrich = async (): Promise<{ emailFound: number; warning?: string }> => {
      const python = pythonExe();
      const worker = path.join(root, "intrigue_discovery_emails.py");
      if (!existsSync(python) || !existsSync(worker)) {
        return { emailFound: 0, warning: "Python email worker unavailable; businesses were saved." };
      }
      return new Promise(resolve => {
        const logFd = openSync(path.join(folder, "emails.log"), "a");
        const proc = track(spawn(python, [worker, path.join(folder, "leads.csv"), searchCity], {
          cwd: root, windowsHide: true, stdio: ["ignore", logFd, logFd], env: workerEnv(),
        }));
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
        if (collectEmails) onPhase?.({ step: "emails", businesses: exported });
        const emails: { emailFound: number; warning?: string } = collectEmails ? await enrich() : { emailFound: 0 };
        await syncToStore(jobFile(id, "leads.csv"));
        final = { ...job, status: "completed", found, exported,
          emailFound: emails.emailFound, provider: sourceUsed, message: [scrapeWarning, emails.warning].filter(Boolean).join(" ") || undefined,
          finishedAt: new Date().toISOString() };
        await saveJob(final);
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown Discovery error";
        final = { ...job, status: "failed", provider: sourceUsed, message, finishedAt: new Date().toISOString() };
        await saveJob(final);
      } finally {
        resolveDone();
      }
    };

    // INTRIGUE_DISCOVERY_OSM_FALLBACK_V1: local-only, one small OSM category lookup.
    // Public Nominatim/Overpass are NOT a production-scale business data backend.
    const launchOsm = (reason: string): void => {
      if (timedOut) { void finish(); return; }
      const python = pythonExe();
      const osm = path.join(root, "intrigue_osm_discovery.py");
      if (!existsSync(python) || !existsSync(osm)) {
        fallbackFailure = "OSM fallback worker missing. Check Python .venv and intrigue_osm_discovery.py";
        void finish();
        return;
      }
      const logFd = openSync(path.join(folder, "fallback.log"), "a");
      const proc = track(spawn(python, [osm,
        "--industry", industry, "--city", city, "--country", country,
        "--target", String(target), "--output", rawFile], {
        cwd: root, windowsHide: true, stdio: ["ignore", logFd, logFd], env: workerEnv(),
      }));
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
          // When Maps simply found nothing, say that in plain words (OpenStreetMap only knows a few broad categories).
          fallbackFailure = reason === "maps_unavailable" ? noResultsMessage(industry, city, country)
            : "OpenStreetMap category discovery failed; see fallback.log. " +
            (reason === "maps_missing" ? "The Google Maps scraper is not installed (see README)." : "") + " No original leads changed.";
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
      const script = path.join(root, "lead-hunter-dashboard", "tools", "intrigue-keyword-discovery.cjs");
      if (!existsSync(script)) {
        fallbackFailure = "Keyword adapter missing. No business data changed.";
        void finish(); return;
      }
      const logFd = openSync(path.join(folder, "keyword.log"), "a");
      const proc = track(spawn(process.execPath, [script,
        "--industry", industry, "--city", city, "--country", country,
        "--target", String(target), "--output", rawFile], {
        cwd: root, windowsHide: true, stdio: ["ignore", logFd, logFd], env: workerEnv(),
      }));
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
      const python = pythonExe();
      const worker = path.join(root, "x_leads.py");
      if (!existsSync(python) || !existsSync(worker)) {
        fallbackFailure = "X search worker missing. Check the Python .venv and x_leads.py.";
        void finish(); return;
      }
      const logFd = openSync(path.join(folder, "x.log"), "a");
      const proc = track(spawn(python, [worker, "--mode", mode,
        "--industry", industry, "--city", city, "--country", country,
        "--target", String(target), "--output", rawFile], {
        cwd: root, windowsHide: true, stdio: ["ignore", logFd, logFd],
        env: workerEnv(),
      }));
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
      if (timedOut) { void finish(); return; }
      if (!binary || !existsSync(mapsPython) || !existsSync(mapsWorker)) { launchOsm("maps_missing"); return; }
      const fd = openSync(path.join(folder, "maps.log"), "a");
      const child = track(spawn(mapsPython, workerArgs(binary), {
        cwd: root, windowsHide: true, stdio: ["ignore", fd, fd],
        env: workerEnv(),
      }));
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
    // A search that hangs (a stuck browser, a website that never answers) is stopped after
    // DISCOVERY_DEADLINE_MINUTES: whatever businesses were found are still saved; with none, the run fails
    // with a plain message instead of showing "running" forever.
    const deadline = setTimeout(() => {
      timedOut = true;
      fallbackFailure = `The search was stopped after ${DISCOVERY_DEADLINE_MINUTES} minutes without finding businesses. Try again, or try a smaller target.`;
      for (const child of children) child.kill();
      // Inside the email step, killing it lets finish() save the businesses with the emails found so far.
      if (!settled) void finish(`The search was stopped after ${DISCOVERY_DEADLINE_MINUTES} minutes; these are the businesses found until then.`);
    }, DISCOVERY_DEADLINE_MINUTES * 60_000);
    deadline.unref?.();
    void done.then(() => clearTimeout(deadline));
    if (providerRequested === "osm") launchOsm("");
    else if (providerRequested === "keyword") launchKeyword();
    else if (providerRequested === "x") launchX(xMode!);
    else if (!binary) launchOsm("maps_missing");
    else launch(1);
  await done;
  return final ?? await loadJob();
}
