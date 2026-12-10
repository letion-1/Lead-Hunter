import path from "node:path";
import { readFile, stat } from "node:fs/promises";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parse } from "csv-parse/sync";
import { readLeads } from "../../proposal-store";

// This endpoint deliberately only works on the local development server.
// No contact detail ever authorizes promotional outreach.
const execFileAsync = promisify(execFile);
const root = path.resolve(process.cwd(), "..");
const csvPath = path.join(root, "lead_data", "intrigue_email_contacts.csv");
const scriptPath = path.join(root, "intrigue_email_enrichment.py");
const pythonPath = path.join(root, ".venv", "Scripts", "python.exe");
let running = false;

function localOnly(request: Request): boolean {
  if (process.env.NODE_ENV !== "development") return false;
  const host = request.headers.get("host") || "";
  if (!/^(127\.0\.0\.1|localhost):3001$/.test(host)) return false;
  const origin = request.headers.get("origin");
  try { return !origin || new URL(origin).host === host; } catch { return false; }
}

export async function GET(request: Request) {
  if (!localOnly(request)) return Response.json({ error: "Local development only" }, { status: 403 });
  try {
    const raw = await readFile(csvPath, "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return "";
      throw error;
    });
    // INTRIGUE_DISCOVERY_EMAIL_V1: add newly imported, scraper-discovered contacts
    // without overwriting the separate verified website-scan CSV.
    const contacts = (raw.trim() ? parse(raw, { columns: true, bom: true, skip_empty_lines: true }) : []) as Array<Record<string, string>>;
    const importedText = await readFile(path.join(root, "lead_data", "intrigue_imported_leads.csv"), "utf8")
      .catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return ""; throw error; });
    const imported = (importedText.trim() ? parse(importedText, { columns: true, bom: true, skip_empty_lines: true }) : []) as Array<Record<string, string>>;
    const known = new Set(contacts.filter(row => row.email).map(row => row.lead_number + "|" + row.email.toLowerCase()));
    for (const row of imported) {
      if (!row.lead_number) continue;
      const found = (row.emails || row.email || "").match(/[A-Z0-9][A-Z0-9._%+\-]*@[A-Z0-9.\-]+\.[A-Z]{2,24}/gi) || [];
      for (const value of found) {
        const email = value.toLowerCase();
        const key = row.lead_number + "|" + email;
        if (known.has(key)) continue;
        known.add(key);
        contacts.push({ lead_number: row.lead_number, company: row.company || "", website: row.website || "", email,
          source_url: "", contact_type: /^(info|kontakt|contact|service|sales|office|hello|support)@/i.test(email) ? "generic" : "named_or_role",
          status: "scraper_discovered", checked_at: row.imported_at || "",
          notes: "Discovered by Google Maps scraper website-email mode; exact source page and deliverability not verified" });
      }
    }
    return Response.json({ contacts }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Contact enrichment list failed", error);
    return Response.json({ error: "Contact listing failed" }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!localOnly(request) || request.headers.get("x-intrigue-local") !== "1") {
    return Response.json({ error: "Local development only" }, { status: 403 });
  }
  let id: unknown;
  try {
    const raw = await request.text();
    if (raw.length > 1200) return Response.json({ error: "Request too large" }, { status: 413 });
    const data: unknown = JSON.parse(raw);
    id = (data && typeof data === "object" && !Array.isArray(data)) ? (data as { lead_number?: unknown }).lead_number : null;
  } catch { return Response.json({ error: "Invalid JSON" }, { status: 400 }); }
  if (typeof id !== "string" || !/^(?:\d{1,5}|imp-[a-f0-9]{24})$/.test(id)) {
    return Response.json({ error: "Invalid lead ID" }, { status: 400 });
  }
  const leads = await readLeads();
  if (!leads.some(lead => lead.lead_number === id)) return Response.json({ error: "Lead not found" }, { status: 404 });
  if (running) return Response.json({ error: "Another email scan is in progress" }, { status: 409 });
  try {
    await stat(pythonPath);
    await stat(scriptPath);
  } catch {
    return Response.json({ error: "Email enrichment worker or Python virtual environment missing" }, { status: 503 });
  }
  running = true;
  try {
    const result = await execFileAsync(pythonPath, [scriptPath, "--lead-id", id], {
      cwd: root, windowsHide: true, timeout: 70_000, maxBuffer: 12_000,
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
    return Response.json({ ok: true, details: result.stdout }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Email enrichment scan failed", error);
    return Response.json({ error: "Website contact scan failed or timed out; review terminal and try later" }, { status: 500 });
  } finally {
    running = false;
  }
}
