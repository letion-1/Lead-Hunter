// The tables written to Google Sheets: one row per prospect, the send log, and the
// do-not-contact list. Built from the database each time; the sheet is a copy.
import { allProposals, getDb, listProspects } from "./lib/db";
import { listDoNotContact } from "./lib/do-not-contact";
import type { Table } from "./lib/sheets";
import { isApprovedForOutreach, type Proposal } from "./proposal-store";
import { sendLog } from "./send-store";

export function sheetTables(): Table[] {
  const scores = new Map((getDb().prepare("SELECT lead_number, score, top_service FROM prospect_scores").all() as
    { lead_number: string; score: number; top_service: string }[]).map(row => [row.lead_number, row]));
  const drafts = allProposals() as Record<string, Proposal>;
  const lastSend = new Map<string, string>();
  for (const row of sendLog(undefined, 100000).reverse()) {
    if (row.mode === "live" && row.status === "sent" && !lastSend.has(row.lead_number)) lastSend.set(row.lead_number, row.created_at);
  }
  const prospects = listProspects().map(lead => {
    const draft = drafts[lead.lead_number];
    const score = scores.get(lead.lead_number);
    return [lead.lead_number, lead.company || "", lead.website || "", lead.email || "", lead.phone || "", lead.address || "",
      lead.category || "", lead.human_decision || "PENDING", score ? score.score : "", score?.top_service || "",
      draft ? (isApprovedForOutreach(draft) ? "approved" : "draft") : "", draft?.title || "", lastSend.get(lead.lead_number) || ""];
  });
  prospects.sort((a, b) => Number(b[8] || -1) - Number(a[8] || -1));
  return [
    { tab: "Prospects", rows: [["Lead", "Company", "Website", "Email", "Phone", "Address", "Category", "Review decision",
      "Score", "Best service", "Draft", "Email subject", "Emailed at"], ...prospects] },
    { tab: "Send log", rows: [["When", "Lead", "To", "Subject", "Mode", "Status", "Detail", "By"],
      ...sendLog(undefined, 100000).map(r => [r.created_at, r.lead_number, r.to_email, r.subject, r.mode, r.status, r.detail, r.actor])] },
    { tab: "Do not contact", rows: [["Address or domain", "Kind", "Reason", "Lead", "Added by", "Added at"],
      ...listDoNotContact().map(r => [r.value, r.kind, r.reason, r.lead_number, r.added_by, r.added_at])] },
  ];
}
