import { parse } from "csv-parse/sync";
import { getProspect, listProspects } from "../../lib/db";
import { CONTACTS_FILE } from "../../lib/contact-enrichment-run";
import { readStored } from "../../lib/files";
import { runJob } from "../../lib/jobs";
import { isLocalRequest, isLocalWrite } from "../../lib/local-request";

// No contact detail ever authorizes promotional outreach.
export const maxDuration = 90;
let running = false;

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return Response.json({ error: "Local development only" }, { status: 403 });
  try {
    const raw = await readStored(CONTACTS_FILE) || "";
    // INTRIGUE_DISCOVERY_EMAIL_V1: add newly imported, scraper-discovered contacts
    // without overwriting the separate verified website-scan CSV.
    const contacts = (raw.trim() ? parse(raw, { columns: true, bom: true, skip_empty_lines: true }) : []) as Array<Record<string, string>>;
    const imported = (await listProspects()).filter(row => row.origin === "imported");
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
  if (!(await isLocalWrite(request))) {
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
  if (!(await getProspect(id))) return Response.json({ error: "Lead not found" }, { status: 404 });
  if (running) return Response.json({ error: "Another email scan is in progress" }, { status: 409 });
  running = true;
  try {
    const outcome = await runJob("contact_enrichment", { lead: id }, 80_000);
    if (!outcome.done) return Response.json({ ok: true, queued: true, details: "The scan is waiting for the worker. Refresh in a minute." }, { status: 202 });
    const details = (outcome.result as { details?: string } | null)?.details || "";
    return Response.json({ ok: true, details }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Email enrichment scan failed", error);
    return Response.json({ error: "Website contact scan failed or timed out; review terminal and try later" }, { status: 500 });
  } finally {
    running = false;
  }
}
