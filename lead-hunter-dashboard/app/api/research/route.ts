import path from "node:path";
import { spawn } from "node:child_process";
import { allOpportunities, allResearchData, getProspect, getResearchData, listProspects, pythonExe, rootDir as root } from "../../lib/db";
import { isLocalRequest, isLocalWrite, localOnly } from "../../lib/local-request";
import { setting, workerEnv } from "../../lib/settings";

const python = pythonExe();
const worker = path.join(root, "lead_research_one.py");

export async function GET(request: Request) {
  if (!isLocalRequest(request)) return localOnly();
  try {
    return Response.json({ leads: listProspects(), results: allResearchData(), opportunities: allOpportunities(), aiConfigured: Boolean(setting("OPENROUTER_API_KEY")) },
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
    const child = spawn(python, args, { cwd: root, windowsHide: true, shell: false, env: workerEnv() });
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
  if (!isLocalWrite(request)) return localOnly();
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
    if (!getProspect(input.lead_number)) {
      return Response.json({ error: "Lead not found" }, { status: 404 });
    }
    if (input.ai && !setting("OPENROUTER_API_KEY")) {
      return Response.json({ error: "AI key is not configured in the Next.js server terminal" }, { status: 409 });
    }
    running = true;
    try {
      await runWorker(input.lead_number, input.ai);
      const result = getResearchData(input.lead_number);
      return Response.json({ ok: true, result }, { headers: { "Cache-Control": "no-store" } });
    } finally { running = false; }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Research failed";
    console.error("Single-lead research failed:", message);
    return Response.json({ error: message.slice(0, 240) }, { status: 500 });
  }
}
