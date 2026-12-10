/* INTRIGUE_DISCOVERY_CONTACT_RECONCILE_V1
 * Read-only join of saved, publicly published business contacts into Discovery rows.
 * No files are modified here. No outreach is performed.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { workspaceDir } from "../../lib/db";

type CsvRow = Record<string, string>;

function companyKey(value: string): string {
  return (value || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/[^a-z0-9]+/g, "");
}

function siteDomain(value: string): string {
  if (!value?.trim()) return "";
  try {
    const url = new URL(/^https?:\/\//i.test(value) ? value : `https://${value}`);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

function validPublishedMatch(contact: CsvRow, lead: CsvRow): boolean {
  if (contact.status !== "published_unverified") return false;
  if (!contact.email || !contact.source_url || !lead.website || !lead.company) return false;
  if (companyKey(contact.company) !== companyKey(lead.company)) return false;
  const site = siteDomain(lead.website);
  if (!site || siteDomain(contact.source_url) !== site) return false;
  const parts = contact.email.trim().toLowerCase().split("@");
  if (parts.length !== 2 || !parts[0] || !parts[1]) return false;
  const emailHost = parts[1];
  return emailHost === site || emailHost.endsWith(`.${site}`);
}

/**
 * Enrich only blank emails. CSV row shape, ordering and original source fields are preserved.
 * On a missing contact file, return unmodified copies of the source rows.
 */
export async function reconcileDiscoveryRows(rows: CsvRow[]): Promise<CsvRow[]> {
  if (!rows.length) return [];
  let text = "";
  try {
    text = await readFile(path.join(workspaceDir(), "intrigue_email_contacts.csv"), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    return rows.map(row => ({ ...row }));
  }
  if (!text.trim()) return rows.map(row => ({ ...row }));
  const contacts = parse(text, { columns: true, bom: true, skip_empty_lines: true }) as CsvRow[];
  const index = new Map<string, CsvRow[]>();
  for (const contact of contacts) {
    if (contact.status !== "published_unverified") continue;
    const key = `${companyKey(contact.company)}|${siteDomain(contact.source_url)}`;
    const current = index.get(key) || [];
    current.push(contact);
    index.set(key, current);
  }
  return rows.map(row => {
    const lead = { ...row };
    if (lead.email?.trim() || !lead.website?.trim()) return lead;
    const host = siteDomain(lead.website);
    if (!host) return lead;
    const key = `${companyKey(lead.company)}|${host}`;
    const found = (index.get(key) || []).filter(contact => validPublishedMatch(contact, lead));
    if (!found.length) return lead;
    // Deterministic selection, leaving extra alternatives as a separated set for review.
    const unique = [...new Map(found.map(c => [c.email.trim().toLowerCase(), c])).values()]
      .sort((a, b) => a.email.localeCompare(b.email));
    lead.email = unique[0].email.trim();
    lead.emails = unique.map(c => c.email.trim()).join(" | ");
    lead.email_status = "published_unverified";
    lead.email_source_url = unique[0].source_url;
    return lead;
  });
}
