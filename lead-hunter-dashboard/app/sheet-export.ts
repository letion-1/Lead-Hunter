// The tables written to Google Sheets: one row per prospect, the send log, and the
// do-not-contact list. Built from the database each time; the sheet is a copy.
import { allProposals, database, listProspects } from "./lib/db";
import { listDoNotContact } from "./lib/do-not-contact";
import type { Table } from "./lib/sheets";
import { isApprovedForOutreach, type Proposal } from "./proposal-store";
import { sendLog } from "./send-store";
import { pipeline, type Stage } from "./follow-up-store";
import { replies } from "./reply-store";

export async function sheetTables(): Promise<Table[]> {
  const scores = new Map(((await database().all("SELECT lead_number, score, top_service FROM prospect_scores")) as
    { lead_number: string; score: number; top_service: string }[]).map(row => [row.lead_number, row]));
  const drafts = (await allProposals()) as Record<string, Proposal>;
  const lastSend = new Map<string, string>();
  const log = await sendLog(undefined, 100000);
  for (const row of [...log].reverse()) {
    if (row.mode === "live" && row.status === "sent" && row.step === 0 && !lastSend.has(row.lead_number)) lastSend.set(row.lead_number, row.created_at);
  }
  const prospects = await Promise.all((await listProspects()).map(async lead => {
    const draft = drafts[lead.lead_number];
    const score = scores.get(lead.lead_number);
    const state = lastSend.has(lead.lead_number) ? (await pipeline(lead.lead_number)) : null;
    return [lead.lead_number, lead.company || "", lead.website || "", lead.email || "", lead.phone || "", lead.address || "",
      lead.category || "", lead.human_decision || "PENDING", score ? score.score : "", score?.top_service || "",
      draft ? ((await isApprovedForOutreach(draft)) ? "approved" : "draft") : "", draft?.title || "", lastSend.get(lead.lead_number) || "",
      state ? STAGES[state.stage] : "", state?.sent_steps || "", state?.interested ? "yes" : "", state?.due_at || ""];
  }));
  prospects.sort((a, b) => Number(b[8] || -1) - Number(a[8] || -1));
  return [
    { tab: "Prospects", rows: [["Lead", "Company", "Website", "Email", "Phone", "Address", "Category", "Review decision",
      "Score", "Best service", "Draft", "Email subject", "Emailed at", "Stage", "Follow-ups sent", "Interested", "Next follow-up due"], ...prospects] },
    { tab: "Send log", rows: [["When", "Lead", "Email", "To", "Subject", "Mode", "Status", "Detail", "By"],
      ...log.map(r => [r.created_at, r.lead_number, r.step ? `Follow-up ${r.step}` : "First email", r.to_email, r.subject,
        r.mode, r.status, r.detail, r.actor])] },
    { tab: "Replies", rows: [["Received", "Lead", "Kind", "Outcome", "From", "Subject", "Text", "Source"],
      ...(await replies()).map(r => [r.received_at, r.lead_number, r.kind, r.outcome, r.from_email, r.subject, r.snippet, r.source])] },
    { tab: "Do not contact", rows: [["Address or domain", "Kind", "Reason", "Lead", "Added by", "Added at"],
      ...(await listDoNotContact()).map(r => [r.value, r.kind, r.reason, r.lead_number, r.added_by, r.added_at])] },
  ];
}

const STAGES: Record<Stage, string> = {
  not_contacted: "", waiting: "Waiting", due: "Follow-up due", finished: "Follow-ups done",
  replied: "Replied", opted_out: "Opted out", bounced: "Bounced", stopped: "In pipeline",
};
