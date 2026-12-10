import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { spawn } from "node:child_process";
import { parse } from "csv-parse/sync";

type Lead = Record<string, string>;
const root = path.resolve(process.cwd(), "..");
const data = path.join(root, "lead_data");
const resultFolder = path.join(data, "research_results");
const python = path.join(root, ".venv", "Scripts", "python.exe");
const worker = path.join(root, "lead_research_one.py");

function allowedRequest(request: Request) {
  if (process.env.NODE_ENV !== "development") return false;
  const host = request.headers.get("host") || "";
  if (!/^(127\.0\.0\.1|localhost):3001$/.test(host)) return false;
  const origin = request.headers.get("origin");
  try { return !origin || new URL(origin).host === host; } catch { return false; }
}

async function readLeads(): Promise<Lead[]> {
  const result: Lead[] = [];
  for (const name of ["intrigue_review_queue.csv", "intrigue_imported_leads.csv"]) {
    try {
      const input = await readFile(path.join(data, name), "utf8");
      if (input.trim()) {
        result.push(...parse(input, { columns: true, bom: true, skip_empty_lines: true }) as Lead[]);
      }
    } catch (err) {
      if (!(err && typeof err === "object" && "code" in err && err.code === "ENOENT")) throw err;
    }
  }
  return result;
}

async function readResearch(id: string): Promise<Record<string, unknown> | null> {
  const filename = createHash("sha256").update(id).digest("hex").slice(0, 24) + ".json";
  try { return JSON.parse(await readFile(path.join(resultFolder, filename), "utf8")); }
  catch (err) {
    if (err && typeof err === "object" && "code" in err && err.code === "ENOENT") return null;
    throw err;
  }
}

export async function GET(request: Request) {
  if (!allowedRequest(request)) return Response.json({ error: "Local development only" }, { status: 403 });
  try {
    const leads = await readLeads();
    const results: Record<string, unknown> = {};
    for (const lead of leads) {
      const found = await readResearch(lead.lead_number);
      if (found) results[lead.lead_number] = found;
    }
    return Response.json({ leads, results, aiConfigured: Boolean(process.env.OPENROUTER_API_KEY) },
      { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Research listing failed", error);
    return Response.json({ error: "Could not load research data" }, { status: 500 });
  }
}

let running = false;

function runWorker(leadNumber: string, ai: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const args = [worker, "--lead-number", leadNumber];
    if (ai) args.push("--ai");
    const child = spawn(python, args, { cwd: root, windowsHide: true, shell: false });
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
}

export async function POST(request: Request) {
  if (!allowedRequest(request)) return Response.json({ error: "Local development only" }, { status: 403 });
  if (running) return Response.json({ error: "Another research run is in progress" }, { status: 409 });
  try {
    const raw = await request.text();
    if (raw.length > 1024) return Response.json({ error: "Request too large" }, { status: 413 });
    const body: unknown = JSON.parse(raw);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return Response.json({ error: "Invalid request" }, { status: 400 });
    }
    const input = body as { lead_number?: unknown; ai?: unknown };
    if (typeof input.lead_number !== "string" || typeof input.ai !== "boolean") {
      return Response.json({ error: "Choose a lead and a research mode" }, { status: 400 });
    }
    const leads = await readLeads();
    if (!leads.some(lead => lead.lead_number === input.lead_number)) {
      return Response.json({ error: "Lead not found" }, { status: 404 });
    }
    if (input.ai && !process.env.OPENROUTER_API_KEY) {
      return Response.json({ error: "AI key is not configured in the Next.js server terminal" }, { status: 409 });
    }
    running = true;
    try {
      await runWorker(input.lead_number, input.ai);
      const result = await readResearch(input.lead_number);
      return Response.json({ ok: true, result }, { headers: { "Cache-Control": "no-store" } });
    } finally { running = false; }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Research failed";
    console.error("Single-lead research failed:", message);
    return Response.json({ error: message.slice(0, 240) }, { status: 500 });
  }
}
