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
import { database, getProspect, getReview, now, reviewerName } from "./lib/db";
import { blockedBy, isEmail, normalEmail } from "./lib/do-not-contact";
import { outlookConfigured, readToken, sendMail, ThreadSetupError } from "./lib/outlook";
import { hasOptOut } from "./lib/outreach";
import { contentHash, isApprovedForOutreach, readDraft } from "./proposal-store";
import { setting } from "./lib/settings";

type Fetch = typeof fetch;
export type SendMode = "live" | "test";
export type SendLogRow = {
  id: number; lead_number: string; to_email: string; subject: string; content_hash: string;
  mode: SendMode; status: "sent" | "failed" | "blocked"; detail: string; actor: string; created_at: string;
  step: number; // 0 = first email, 1 and 2 = follow-ups
};

export function sendMode(): SendMode {
  return setting("OUTREACH_SEND_MODE") === "live" ? "live" : "test";
}
export function dailyLimit(): number {
  const value = Number(setting("OUTREACH_DAILY_LIMIT") || 20);
  return Number.isInteger(value) && value > 0 ? Math.min(value, 200) : 20;
}
export function testRecipient(): string {
  const value = normalEmail(setting("OUTREACH_TEST_RECIPIENT") || "");
  return isEmail(value) ? value : "";
}

export async function sendLog(leadNumber?: string, limit = 200): Promise<SendLogRow[]> {
  const rows = leadNumber
    ? await database().all("SELECT * FROM send_log WHERE lead_number = ? ORDER BY id DESC LIMIT ?", [leadNumber, limit])
    : await database().all("SELECT * FROM send_log ORDER BY id DESC LIMIT ?", [limit]);
  return rows.map(row => ({ ...(row as object), id: Number(row.id), step: Number(row.step) }) as SendLogRow);
}

/** When this prospect was really emailed (live mode), or "". */
export async function sentAt(leadNumber: string): Promise<string> {
  return (await liveSend(leadNumber, 0))?.created_at || "";
}

/** The successful live send of this step (0 = first email), if any. */
export async function liveSend(leadNumber: string, step: number): Promise<SendLogRow | null> {
  const row = await database().get("SELECT * FROM send_log WHERE lead_number = ? AND step = ? AND mode = 'live' AND status = 'sent' ORDER BY id LIMIT 1",
    [leadNumber, step]);
  return row ? { ...(row as object), id: Number(row.id), step: Number(row.step) } as SendLogRow : null;
}

export async function sentToday(): Promise<number> {
  // The day starts at midnight UTC, the same day the send queue plans with. (The PC worker used
  // its own clock and Vercel UTC, so the two could disagree about how many went out "today".)
  const since = new Date(); since.setUTCHours(0, 0, 0, 0);
  const row = await database().get<{ n: number }>("SELECT COUNT(*) AS n FROM send_log WHERE mode = 'live' AND status = 'sent' AND created_at >= ?",
    [since.toISOString()]);
  return Number(row?.n || 0);
}

/** Why this draft cannot be sent to this address right now, or null. */
export async function sendBlocker(leadNumber: string, to: string, mode: SendMode = sendMode()): Promise<string | null> {
  const lead = await getProspect(leadNumber);
  if (!lead) return "Unknown prospect.";
  const draft = await readDraft(leadNumber);
  if (!draft || draft.status !== "APPROVED") return "Only an approved draft can be sent. Approve it first.";
  if (!await isApprovedForOutreach(draft)) return "The approval no longer matches this text or its evidence. Review and approve it again.";
  if ((await getReview(leadNumber))?.decision !== "SHORTLIST") return "The prospect is no longer shortlisted.";
  if (!hasOptOut(draft.body)) return "The opt-out line is missing from the text. Write a new draft, or add it back and approve again.";
  if (!isEmail(to)) return "Enter a valid email address.";
  const blocked = await blockedBy(to);
  if (blocked) return `${blocked.value} is on the do-not-contact list${blocked.reason ? ` (${blocked.reason})` : ""}.`;
  if (mode === "live") {
    const sent = await sentAt(leadNumber);
    if (sent) return `This prospect was already emailed on ${new Date(sent).toLocaleString()}. Follow-ups come in a later phase.`;
    if (await sentToday() >= dailyLimit()) return `The daily limit of ${dailyLimit()} emails is reached. Try again tomorrow.`;
  }
  if ((mode === "live" || testRecipient()) && (!outlookConfigured() || !await readToken())) return "Connect Outlook on the Connections page first.";
  return null;
}

export async function logAttempt(row: Omit<SendLogRow, "id" | "created_at" | "step"> & { step?: number }): Promise<SendLogRow> {
  const created_at = now();
  const step = row.step || 0;
  const result = await database().get<{ id: number }>(`INSERT INTO send_log (lead_number, to_email, subject, content_hash, mode, status, detail, actor, created_at, step)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`, [row.lead_number, row.to_email, row.subject, row.content_hash, row.mode,
    row.status, row.detail.slice(0, 500), row.actor, created_at, step]);
  return { ...row, step, id: Number(result?.id), created_at };
}
const log = logAttempt;

/**
 * Deliver an already-checked email: in test mode only log it (or send it to the test
 * recipient); in live mode send it from Outlook. Logs the outcome either way.
 */
export async function deliver(base: Omit<SendLogRow, "id" | "created_at" | "status" | "detail" | "step"> & { step: number },
  body: string, post: Fetch, thread?: (to: string, subject: string, body: string, post: Fetch) => Promise<void>): Promise<SendOutcome> {
  if (base.mode === "test" && !testRecipient()) {
    return { code: 200, entry: await log({ ...base, status: "sent", detail: "Test mode: nothing was sent." }) };
  }
  const recipient = base.mode === "live" ? base.to_email : testRecipient();
  const subject = base.mode === "live" ? base.subject : `[TEST for ${base.to_email}] ${base.subject}`;
  try {
    // A follow-up goes as a reply in the same conversation when possible; if Outlook
    // refuses that, it goes as a new email with the same "Re:" subject instead.
    let threaded = false;
    if (thread) {
      try { await thread(recipient, subject, body, post); threaded = true; } catch (error) {
        // Only fall back when nothing was sent; any other failure is reported as is.
        if (!(error instanceof ThreadSetupError)) throw error;
      }
    }
    if (!threaded) await sendMail(recipient, subject, body, post);
    const how = threaded ? " as a reply in the same conversation" : "";
    return { code: 200, entry: await log({ ...base, status: "sent",
      detail: base.mode === "live" ? `Sent from Outlook${how}.` : `Test mode: sent to your test address ${recipient} only${how}.` }) };
  } catch (error) {
    const detail = error instanceof Error ? error.message : "Sending failed.";
    return { code: 502, error: detail, entry: await log({ ...base, status: "failed", detail }) };
  }
}

export const inFlight = new Set<string>();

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
    const draft = await readDraft(leadNumber);
    const base = { lead_number: leadNumber, to_email: address, subject: draft?.title || "", content_hash: draft ? contentHash(draft) : "",
      mode, actor: reviewerName(), step: 0 };
    const blocker = await sendBlocker(leadNumber, address, mode)
      || (base.content_hash !== expectedHash ? "The draft changed since you opened it. Reload and review it again." : null);
    if (blocker || !draft) {
      return { code: 409, error: blocker || "No draft.", entry: await log({ ...base, status: "blocked", detail: blocker || "No draft." }) };
    }
    // Remember the address on the prospect, so the sheet and later follow-ups use it.
    await database().run("UPDATE prospects SET email = ? WHERE lead_number = ? AND (email IS NULL OR email = '')", [address, leadNumber]);
    return await deliver(base, draft.body, post);
  } finally {
    inFlight.delete(leadNumber);
  }
}
