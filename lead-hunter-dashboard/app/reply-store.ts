// Replies, opt-outs and bounces from prospects that were emailed.
//
// "Check replies" reads the Outlook inbox since the first email went out and matches
// each message to a prospect by sender address (or company domain). Bounces are matched
// by the failed address in the notice. An opt-out reply puts the address on the
// do-not-contact list at once. Any reply, opt-out or bounce stops follow-ups.
// Nothing is ever answered or sent from here.
import { database, now, reviewerName } from "./lib/db";
import { addDoNotContact, domainOf, normalEmail } from "./lib/do-not-contact";
import { inboxSince, type InboxMessage } from "./lib/outlook";
import { OPT_OUT as OUR_OPT_OUT } from "./lib/outreach";

type Fetch = typeof fetch;
export type ReplyKind = "reply" | "opt_out" | "bounce" | "auto_reply";
export type ReplyOutcome = "" | "interested" | "not_interested" | "other";
export type ReplyRow = {
  id: number; lead_number: string; kind: ReplyKind; outcome: ReplyOutcome; from_email: string; subject: string;
  snippet: string; received_at: string; source: "outlook" | "manual"; message_id: string | null; actor: string; created_at: string;
};

export const REPLY_KINDS: ReplyKind[] = ["reply", "opt_out", "bounce", "auto_reply"];
export const OUTCOMES: ReplyOutcome[] = ["", "interested", "not_interested", "other"];

const BOUNCE_FROM = /^(mailer-daemon|postmaster|microsoftexchange[^@]*|mail-daemon|bounce[^@]*)@/i;
const BOUNCE_SUBJECT = /undeliverable|unzustellbar|delivery status notification|mail delivery failed|returned mail|nicht zustellbar|delivery has failed/i;
const AUTO_SUBJECT = /automatic reply|auto(matische)?[- ]?(antwort|reply)|abwesenheit|out of (the )?office|autoreply|urlaub/i;
const OPT_OUT = /\b(abmelden|abmeldung|unsubscribe|remove me|opt[- ]?out|keine (weiteren )?(e-?mails|nachrichten|werbung)|nicht mehr (kontaktieren|anschreiben|schreiben)|do not (contact|email)|don't (contact|email)|stop emailing)\b/i;

/** What kind of message this is, judged from sender, subject and the first lines. */
export function classify(message: Pick<InboxMessage, "from" | "subject" | "preview">): ReplyKind {
  if (BOUNCE_FROM.test(message.from) || BOUNCE_SUBJECT.test(message.subject)) return "bounce";
  if (AUTO_SUBJECT.test(message.subject)) return "auto_reply";
  return OPT_OUT.test(`${message.subject} ${ownWords(message.preview)}`) ? "opt_out" : "reply";
}

/** The reply without quoted text, and without our own opt-out line in case it is quoted inline. */
export function ownWords(preview: string): string {
  let text = preview.replace(/\s+/g, " ");
  text = text.split(/\s(?:-{3,}\s?original|_{5,}|von:\s|from:\s|gesendet:\s|sent:\s|am .{5,60} schrieb|on .{5,60} wrote)/i)[0];
  for (const line of Object.values(OUR_OPT_OUT)) text = text.split(line.replace(/\s+/g, " ")).join(" ");
  return text.replace(/^>.*$/gm, "");
}

export async function replies(leadNumber?: string): Promise<ReplyRow[]> {
  const rows = leadNumber
    ? await database().all("SELECT * FROM replies WHERE lead_number = ? ORDER BY received_at DESC", [leadNumber])
    : await database().all("SELECT * FROM replies ORDER BY received_at DESC");
  return rows.map(row => ({ ...(row as object), id: Number(row.id) }) as ReplyRow);
}

/** Addresses we really emailed (live first emails and follow-ups), with their prospect. */
async function contacted(): Promise<{ lead_number: string; to_email: string; first: string }[]> {
  return database().all(`SELECT lead_number, to_email, MIN(created_at) AS first FROM send_log
    WHERE mode = 'live' AND status = 'sent' GROUP BY lead_number, to_email`);
}

// Free-mail domains are shared by many people, so only an exact address counts there.
const SHARED_DOMAINS = new Set(["gmail.com", "googlemail.com", "gmx.de", "gmx.net", "web.de", "t-online.de", "outlook.com",
  "outlook.de", "hotmail.com", "hotmail.de", "yahoo.com", "yahoo.de", "icloud.com", "me.com", "aol.com", "freenet.de", "live.com", "live.de"]);

export function matchLead(message: Pick<InboxMessage, "from" | "subject" | "preview">, kind: ReplyKind,
  sent: { lead_number: string; to_email: string }[]): { lead_number: string; to_email: string } | null {
  if (kind === "bounce") {
    const text = `${message.subject} ${message.preview}`.toLowerCase();
    return sent.find(row => text.includes(row.to_email)) || null;
  }
  const from = normalEmail(message.from);
  const exact = sent.find(row => row.to_email === from);
  if (exact) return exact;
  const domain = domainOf(from);
  if (!domain || SHARED_DOMAINS.has(domain)) return null;
  return sent.find(row => domainOf(row.to_email) === domain) || null;
}

async function insert(row: Omit<ReplyRow, "id" | "created_at">): Promise<ReplyRow | null> {
  // A message the person deleted stays deleted.
  if (row.message_id && await database().get("SELECT 1 AS one FROM dismissed_replies WHERE message_id = ?", [row.message_id])) return null;
  const created_at = now();
  const result = await database().get<{ id: number }>(`INSERT INTO replies (lead_number, kind, outcome, from_email, subject, snippet, received_at, source, message_id, actor, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(message_id) DO NOTHING RETURNING id`,
  [row.lead_number, row.kind, row.outcome, row.from_email, row.subject.slice(0, 300), row.snippet.slice(0, 4000),
    row.received_at, row.source, row.message_id, row.actor, created_at]);
  if (!result) return null;
  return { ...row, id: Number(result.id), created_at };
}

/** Opt-outs and bounces block the address for good. */
async function act(row: ReplyRow, address: string): Promise<void> {
  if (row.kind === "opt_out") await addDoNotContact(address, "Replied to opt out", row.lead_number, row.actor || "reply check");
  if (row.kind === "bounce") await addDoNotContact(address, "Email bounced", row.lead_number, row.actor || "reply check");
}

export type CheckResult = { checked: number; found: ReplyRow[] };

/** Read the inbox since the first live email and record new replies. */
export async function checkReplies(post: Fetch = fetch, after = ""): Promise<CheckResult> {
  const sent = await contacted();
  if (!sent.length) return { checked: 0, found: [] };
  // From the first email on, or (once the inbox has been checked) from a little before the last good check.
  // Always reading from the very first email hit the 500-message limit as the inbox grew, so a reply could be missed.
  const first = sent.map(row => row.first).sort()[0];
  const since = after && after > first ? after : first;
  const messages = await inboxSince(since, 500, post);
  const found: ReplyRow[] = [];
  for (const message of messages) {
    const kind = classify(message);
    const lead = matchLead(message, kind, sent);
    if (!lead) continue;
    const row = await insert({ lead_number: lead.lead_number, kind, outcome: "", from_email: message.from, subject: message.subject,
      snippet: message.preview, received_at: message.received, source: "outlook", message_id: message.id, actor: "" });
    if (!row) continue;
    await act(row, kind === "bounce" ? lead.to_email : message.from);
    found.push(row);
  }
  return { checked: messages.length, found };
}

/** Log a reply that came in another way (phone, a different inbox). */
export async function logReply(leadNumber: string, kind: ReplyKind, outcome: ReplyOutcome, note: string, address: string): Promise<ReplyRow> {
  const row = await insert({ lead_number: leadNumber, kind, outcome, from_email: normalEmail(address), subject: "", snippet: note,
    received_at: now(), source: "manual", message_id: null, actor: reviewerName() }) as ReplyRow;
  if (address) await act(row, address);
  return row;
}

export async function setOutcome(id: number, outcome: ReplyOutcome): Promise<boolean> {
  return (await database().run("UPDATE replies SET outcome = ? WHERE id = ?", [outcome, id])).changes > 0;
}

/**
 * Delete replies from the list. An Outlook message is remembered so the next inbox check
 * does not add it again. The do-not-contact list is not touched: an opt-out stays blocked.
 */
export async function deleteReplies(ids: number[], actor: string): Promise<number> {
  let deleted = 0;
  for (const id of new Set(ids)) {
    const row = await database().get<{ message_id: string | null }>("SELECT message_id FROM replies WHERE id = ?", [id]);
    if (!row) continue;
    if (row.message_id) await database().run(`INSERT INTO dismissed_replies (message_id, actor, removed_at) VALUES (?, ?, ?)
      ON CONFLICT (message_id) DO NOTHING`, [row.message_id, actor, now()]);
    deleted += (await database().run("DELETE FROM replies WHERE id = ?", [id])).changes;
  }
  return deleted;
}
