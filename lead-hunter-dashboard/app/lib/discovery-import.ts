// Turning a finished discovery run into prospects: which rows are new, which already
// exist or may be duplicates, and the prospect record a new row becomes. Used by the
// Review & Import screen (a person picks rows) and by the Ask box hunt (new rows only).
import { createHash } from "node:crypto";
import { parse } from "csv-parse/sync";
import { reconcileDiscoveryRows } from "../api/discovery/contact-reconcile"; // INTRIGUE_DISCOVERY_CONTACT_RECONCILE_V1
import { database } from "./db";
import { jobFile } from "./discovery-run";
import { readStored } from "./files";
import { usableEmails } from "./email-quality";
import { companyKey, domainKey as domain, normalizeName as normalize, phoneKey } from "./identity";

export type Row = Record<string, string>;
export type ImportStatus = "NEW" | "EXISTING" | "POSSIBLE_DUPLICATE";
export type Candidate = Row & { key: string; import_status: ImportStatus; match_reason: string };

function keyOf(row: Row): string {
  const identity = [row.source_id || "", normalize(row.company), normalize(row.address || ""), phoneKey(row.phone || "")].join("|");
  return createHash("sha256").update(identity).digest("hex").slice(0, 24);
}

async function optionalCsv(rel: string): Promise<Row[]> {
  const content = await readStored(rel);
  return content?.trim() ? parse(content, { columns: true, bom: true, skip_empty_lines: true }) as Row[] : [];
}

type Known = { company: string; earlier: boolean; removed?: boolean };

/**
 * The rows of one finished discovery run, each marked NEW, EXISTING or POSSIBLE_DUPLICATE.
 *
 * A row is the same business (EXISTING) when it has the same Google Maps place id, the same
 * website, or the same name and phone number as a lead already in the database, or as a row
 * earlier in this same search (Maps sometimes lists one business twice). The same name or the
 * same phone number alone is only a possible duplicate, for a person to check: chains and
 * shared switchboards exist. Repeat searches therefore never add a known business again.
 */
export async function discoveryCandidates(jobId: string): Promise<Candidate[]> {
  const rawCandidates = await reconcileDiscoveryRows(await optionalCsv(jobFile(jobId, "leads.csv")));
  const existing = (await database().all("SELECT company, phone, website, source_id FROM prospects")) as Row[];
  const byId = new Map<string, Known>();
  const byHost = new Map<string, Known>();
  const byPhone = new Map<string, Known[]>();
  const byName = new Map<string, Known[]>();
  const removed = (await database().all("SELECT company, phone, source_id, domain FROM removed_leads")) as Row[];
  const remember = (row: Row, earlier: boolean, wasRemoved = false) => {
    const known: Known = { company: (row.company || "").trim(), earlier, removed: wasRemoved };
    const cid = String(row.source_id || "").trim();
    const host = row.domain || domain(row.website || "");
    const phone = phoneKey(row.phone || "");
    const name = companyKey(row.company || "");
    if (cid && !byId.has(cid)) byId.set(cid, known);
    if (host && !byHost.has(host)) byHost.set(host, known);
    if (phone) byPhone.set(phone, [...(byPhone.get(phone) || []), known]);
    if (name) byName.set(name, [...(byName.get(name) || []), known]);
  };
  for (const old of existing) remember(old, false);
  for (const old of removed) remember(old, false, true);
  const where = (known: Known) => known.earlier ? `${known.company} (listed twice in this search)`
    : known.removed ? `${known.company} (you deleted it before)` : known.company;

  const seenKeys = new Set<string>();
  const candidates: Candidate[] = [];
  for (const row of rawCandidates) {
    if (!row.company?.trim()) continue;
    const key = keyOf(row);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const cid = String(row.source_id || "").trim();
    const host = domain(row.website || "");
    const phone = phoneKey(row.phone || "");
    const name = companyKey(row.company);
    const namePhone = phone && name ? (byPhone.get(phone) || []).find(known => companyKey(known.company) === name) : undefined;
    const sameBusiness = (cid && byId.get(cid)) || (host && byHost.get(host)) || namePhone;
    let import_status: ImportStatus = "NEW";
    let match_reason = "Not in your list yet";
    if (sameBusiness) {
      import_status = "EXISTING";
      match_reason = sameBusiness.removed ? `You deleted this before: ${sameBusiness.company}` : `Already in your list: ${where(sameBusiness)}`;
    } else {
      const maybe = (phone && byPhone.get(phone)?.[0]) || (name && byName.get(name)?.[0]);
      if (maybe) {
        import_status = "POSSIBLE_DUPLICATE";
        match_reason = `Check: looks like ${where(maybe)} (same ${phone && byPhone.has(phone) ? "phone number" : "name"})`;
      }
    }
    if (import_status === "NEW") remember(row, true);
    candidates.push({ ...row, key, import_status, match_reason });
  }
  return candidates;
}

/** The prospect record for a new discovery row: pending, unresearched, not cleared for contact. */
export function prospectRow(item: Candidate, jobId: string): Row {
  const usable = usableEmails([item.email, item.emails].filter(Boolean).join("; "), item.website);
  return {
    lead_number: "imp-" + item.key,
    company: item.company.trim(),
    website: item.website || "",
    phone: item.phone || "",
    // Only usable addresses: software and placeholder addresses the scan picked up are dropped.
    email: usable[0] || "",
    emails: usable.join("; "),
    email_status: usable.length ? "found" : item.email ? "not_found" : item.email_status || "not_scanned",
    source_url: "",
    source_quote: item.signal || "",
    fit_hypothesis: "",
    confidence: "",
    potential_opportunity: "",
    discovery_question: "Confirm how this business handles customer enquiries and whether automation would be useful.",
    proposal_draft: "",
    ai_status: "not_analyzed",
    review_status: "MORE_RESEARCH_NEEDED",
    possible_duplicate_of: "",
    contact_permission: "NOT_ASSESSED_DO_NOT_SEND",
    source_id: item.source_id || "",
    data_source: item.data_source || "google_maps",
    discovery_source_url: item.source_url || "",
    google_maps: item.google_maps || "",
    category: item.category || "",
    address: item.address || "",
    review_rating: item.review_rating || "",
    review_count: item.review_count || "",
    discovery_job_id: jobId,
    imported_at: new Date().toISOString(),
  };
}
