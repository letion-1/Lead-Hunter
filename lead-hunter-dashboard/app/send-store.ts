// Sending approved first emails. The only path from a draft to an inbox.
//
// A send happens only when a person clicks Send on one approved draft, and only when,
// at that moment:
//   - the draft is approved and its text is exactly what was approved (and what they saw),
//   - the prospect is still shortlisted and its evidence still holds,
//   - the address is valid and not on the do-not-contact list (address or domain),
//   - the opt-out line is still in the text,
//   - this prospect has never been emailed before, and the daily limit is not reached.
// Every attempt, including test sends and refusals, is written to send_log.
//
// OUTREACH_SEND_MODE=live is required for real sends. In the default test mode nothing
// leaves Lead Hunter, unless OUTREACH_TEST_RECIPIENT is set: then the email goes only
// to that address (your own), with [TEST] in the subject.
import { getDb, getProspect, getReview, now, reviewerName } from "./lib/db";
import { blockedBy, isEmail, normalEmail } from "./lib/do-not-contact";
import { outlookConfigured, readToken, sendMail } from "./lib/outlook";
import { hasOptOut } from "./lib/outreach";
import { contentHash, isApprovedForOutreach, readDraft } from "./proposal-store";

type Fetch = typeof fetch;
export type SendMode = "live" | "test";
export type SendLogRow = {
  id: number; lead_number: string; to_email: string; subject: string; content_hash: string;
  mode: SendMode; status: "sent" | "failed" | "blocked"; detail: string; actor: string; created_at: string;
};

export function sendMode(): SendMode {
  return process.env.OUTREACH_SEND_MODE === "live" ? "live" : "test";
}
export function dailyLimit(): number {
  const value = Number(process.env.OUTREACH_DAILY_LIMIT || 20);
  return Number.isInteger(value) && value > 0 ? Math.min(value, 200) : 20;
}
export function testRecipient(): string {
  const value = normalEmail(process.env.OUTREACH_TEST_RECIPIENT || "");
  return isEmail(value) ? value : "";
}

export function sendLog(leadNumber?: string, limit = 200): SendLogRow[] {
  const rows = leadNumber
    ? getDb().prepare("SELECT * FROM send_log WHERE lead_number = ? ORDER BY id DESC LIMIT ?").all(leadNumber, limit)
    : getDb().prepare("SELECT * FROM send_log ORDER BY id DESC LIMIT ?").all(limit);
  return rows.map(row => ({ ...(row as object) }) as SendLogRow);
}

/** When this prospect was really emailed (live mode), or "". */
export function sentAt(leadNumber: string): string {
  const row = getDb().prepare("SELECT created_at FROM send_log WHERE lead_number = ? AND mode = 'live' AND status = 'sent' ORDER BY id LIMIT 1")
    .get(leadNumber) as { created_at: string } | undefined;
  return row?.created_at || "";
}

export function sentToday(): number {
  const since = new Date(); since.setHours(0, 0, 0, 0);
  const row = getDb().prepare("SELECT COUNT(*) AS n FROM send_log WHERE mode = 'live' AND status = 'sent' AND created_at >= ?")
    .get(since.toISOString()) as { n: number };
  return Number(row.n);
}

/** Why this draft cannot be sent to this address right now, or null. */
export function sendBlocker(leadNumber: string, to: string, mode: SendMode = sendMode()): string | null {
  const lead = getProspect(leadNumber);
  if (!lead) return "Unknown prospect.";
  const draft = readDraft(leadNumber);
  if (!draft || draft.status !== "APPROVED") return "Only an approved draft can be sent. Approve it first.";
  if (!isApprovedForOutreach(draft)) return "The approval no longer matches this text or its evidence. Review and approve it again.";
  if (getReview(leadNumber)?.decision !== "SHORTLIST") return "The prospect is no longer shortlisted.";
  if (!hasOptOut(draft.body)) return "The opt-out line is missing from the text. Write a new draft, or add it back and approve again.";
  if (!isEmail(to)) return "Enter a valid email address.";
  const blocked = blockedBy(to);
  if (blocked) return `${blocked.value} is on the do-not-contact list${blocked.reason ? ` (${blocked.reason})` : ""}.`;
  if (mode === "live") {
    const sent = sentAt(leadNumber);
    if (sent) return `This prospect was already emailed on ${new Date(sent).toLocaleString()}. Follow-ups come in a later phase.`;
    if (sentToday() >= dailyLimit()) return `The daily limit of ${dailyLimit()} emails is reached. Try again tomorrow.`;
  }
  if ((mode === "live" || testRecipient()) && (!outlookConfigured() || !readToken())) return "Connect Outlook on the Connections page first.";
  return null;
}

function log(row: Omit<SendLogRow, "id" | "created_at">): SendLogRow {
  const created_at = now();
  const result = getDb().prepare(`INSERT INTO send_log (lead_number, to_email, subject, content_hash, mode, status, detail, actor, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(row.lead_number, row.to_email, row.subject, row.content_hash, row.mode,
    row.status, row.detail.slice(0, 500), row.actor, created_at);
  return { ...row, id: Number(result.lastInsertRowid), created_at };
}

const inFlight = new Set<string>();

export type SendOutcome = { code: 200; entry: SendLogRow } | { code: number; error: string; entry?: SendLogRow };

/**
 * Send one approved draft. expectedHash is the content hash the person saw when they
 * clicked Send; any difference refuses the send.
 */
export async function sendApproved(leadNumber: string, to: string, expectedHash: string, post: Fetch = fetch): Promise<SendOutcome> {
  if (inFlight.has(leadNumber)) return { code: 409, error: "This email is already being sent." };
  inFlight.add(leadNumber);
  try {
    const mode = sendMode();
    const address = normalEmail(to);
    const draft = readDraft(leadNumber);
    const base = { lead_number: leadNumber, to_email: address, subject: draft?.title || "", content_hash: draft ? contentHash(draft) : "",
      mode, actor: reviewerName() };
    const blocker = sendBlocker(leadNumber, address, mode)
      || (base.content_hash !== expectedHash ? "The draft changed since you opened it. Reload and review it again." : null);
    if (blocker || !draft) {
      return { code: 409, error: blocker || "No draft.", entry: log({ ...base, status: "blocked", detail: blocker || "No draft." }) };
    }
    // Remember the address on the prospect, so the sheet and later follow-ups use it.
    getDb().prepare("UPDATE prospects SET email = ? WHERE lead_number = ? AND (email IS NULL OR email = '')").run(address, leadNumber);
    if (mode === "test" && !testRecipient()) {
      return { code: 200, entry: log({ ...base, status: "sent", detail: "Test mode: nothing was sent." }) };
    }
    const recipient = mode === "live" ? address : testRecipient();
    const subject = mode === "live" ? draft.title : `[TEST for ${address}] ${draft.title}`;
    try {
      await sendMail(recipient, subject, draft.body, post);
      return { code: 200, entry: log({ ...base, status: "sent",
        detail: mode === "live" ? "Sent from Outlook." : `Test mode: sent to your test address ${recipient} only.` }) };
    } catch (error) {
      const detail = error instanceof Error ? error.message : "Sending failed.";
      return { code: 502, error: detail, entry: log({ ...base, status: "failed", detail }) };
    }
  } finally {
    inFlight.delete(leadNumber);
  }
}
