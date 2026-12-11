// Turning a finished discovery run into prospects: which rows are new, which already
// exist or may be duplicates, and the prospect record a new row becomes. Used by the
// Review & Import screen (a person picks rows) and by the Ask box hunt (new rows only).
import { createHash } from "node:crypto";
import { parse } from "csv-parse/sync";
import { reconcileDiscoveryRows } from "../api/discovery/contact-reconcile"; // INTRIGUE_DISCOVERY_CONTACT_RECONCILE_V1
import { database } from "./db";
import { jobFile } from "./discovery-run";
import { readStored } from "./files";
import { domainKey as domain, normalizeName as normalize, phoneKey } from "./identity";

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

/** The rows of one finished discovery run, each marked NEW, EXISTING or POSSIBLE_DUPLICATE. */
export async function discoveryCandidates(jobId: string): Promise<Candidate[]> {
  const rawCandidates = await reconcileDiscoveryRows(await optionalCsv(jobFile(jobId, "leads.csv")));
  const existing = (await database().all("SELECT company, phone, website, source_id FROM prospects")) as Row[];
  const seenKeys = new Set<string>();
  const candidates: Candidate[] = [];
  for (const row of rawCandidates) {
    if (!row.company?.trim()) continue;
    const key = keyOf(row);
    if (seenKeys.has(key)) continue;
    seenKeys.add(key);
    const name = normalize(row.company);
    const phone = phoneKey(row.phone);
    const host = domain(row.website || "");
    const cid = String(row.source_id || "").trim();
    let import_status: ImportStatus = "NEW";
    let match_reason = "No match in existing lead data";
    // Match stable Maps IDs first, then company identity, then review likely collisions.
    for (const old of existing) {
      const oldName = normalize(old.company || "");
      const oldPhone = phoneKey(old.phone || "");
      const oldHost = domain(old.website || "");
      const sameCid = Boolean(cid && old.source_id && cid === String(old.source_id).trim());
      const sameName = Boolean(name && oldName === name);
      const samePhone = Boolean(phone && oldPhone === phone);
      const sameHost = Boolean(host && oldHost === host);
      if (sameCid || (sameName && (samePhone || sameHost))) {
        import_status = "EXISTING";
        match_reason = `Matches existing lead: ${old.company}`;
        break;
      }
      if ((sameName || samePhone || sameHost) && import_status === "NEW") {
        import_status = "POSSIBLE_DUPLICATE";
        match_reason = `Review possible match: ${old.company}`;
      }
    }
    candidates.push({ ...row, key, import_status, match_reason });
  }
  return candidates;
}

/** The prospect record for a new discovery row: pending, unresearched, not cleared for contact. */
export function prospectRow(item: Candidate, jobId: string): Row {
  return {
    lead_number: "imp-" + item.key,
    company: item.company.trim(),
    website: item.website || "",
    phone: item.phone || "",
    email: item.email || "",
    emails: item.emails || "",
    email_status: item.email_status || "not_scanned",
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
