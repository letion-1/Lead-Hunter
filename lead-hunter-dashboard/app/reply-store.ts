// Replies, opt-outs and bounces from prospects that were emailed.
//
// "Check replies" reads the Outlook inbox since the first email went out and matches
// each message to a prospect by sender address (or company domain). Bounces are matched
// by the failed address in the notice. An opt-out reply puts the address on the
// do-not-contact list at once. Any reply, opt-out or bounce stops follow-ups.
// Nothing is ever answered or sent from here.
import { getDb, now, reviewerName } from "./lib/db";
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

export function replies(leadNumber?: string): ReplyRow[] {
  const rows = leadNumber
    ? getDb().prepare("SELECT * FROM replies WHERE lead_number = ? ORDER BY received_at DESC").all(leadNumber)
    : getDb().prepare("SELECT * FROM replies ORDER BY received_at DESC").all();
  return rows.map(row => ({ ...(row as object) }) as ReplyRow);
}

/** Addresses we really emailed (live first emails and follow-ups), with their prospect. */
function contacted(): { lead_number: string; to_email: string; first: string }[] {
  return getDb().prepare(`SELECT lead_number, to_email, MIN(created_at) AS first FROM send_log
    WHERE mode = 'live' AND status = 'sent' GROUP BY lead_number, to_email`).all() as { lead_number: string; to_email: string; first: string }[];
}

// Free-mail domains are shared by many people, so only an exact address counts there.
const SHARED_DOMAINS = new Set(["gmail.com", "googlemail.com", "gmx.de", "gmx.net", "web.de", "t-online.de", "outlook.com",
  "outlook.de", "hotmail.com", "hotmail.de", "yahoo.com", "yahoo.de", "icloud.com", "me.com", "aol.com", "freenet.de", "live.com", "live.de"]);

export function matchLead(message: Pick<InboxMessage, "from" | "subject" | "preview">, kind: ReplyKind,
  sent = contacted()): { lead_number: string; to_email: string } | null {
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

function insert(row: Omit<ReplyRow, "id" | "created_at">): ReplyRow | null {
  const created_at = now();
  const result = getDb().prepare(`INSERT INTO replies (lead_number, kind, outcome, from_email, subject, snippet, received_at, source, message_id, actor, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(message_id) DO NOTHING`)
    .run(row.lead_number, row.kind, row.outcome, row.from_email, row.subject.slice(0, 300), row.snippet.slice(0, 1000),
      row.received_at, row.source, row.message_id, row.actor, created_at);
  if (!Number(result.changes)) return null;
  return { ...row, id: Number(result.lastInsertRowid), created_at };
}

/** Opt-outs and bounces block the address for good. */
function act(row: ReplyRow, address: string): void {
  if (row.kind === "opt_out") addDoNotContact(address, "Replied to opt out", row.lead_number, row.actor || "reply check");
  if (row.kind === "bounce") addDoNotContact(address, "Email bounced", row.lead_number, row.actor || "reply check");
}

export type CheckResult = { checked: number; found: ReplyRow[] };

/** Read the inbox since the first live email and record new replies. */
export async function checkReplies(post: Fetch = fetch): Promise<CheckResult> {
  const sent = contacted();
  if (!sent.length) return { checked: 0, found: [] };
  const since = sent.map(row => row.first).sort()[0];
  const messages = await inboxSince(since, 500, post);
  const found: ReplyRow[] = [];
  for (const message of messages) {
    const kind = classify(message);
    const lead = matchLead(message, kind, sent);
    if (!lead) continue;
    const row = insert({ lead_number: lead.lead_number, kind, outcome: "", from_email: message.from, subject: message.subject,
      snippet: message.preview, received_at: message.received, source: "outlook", message_id: message.id, actor: "" });
    if (!row) continue;
    act(row, kind === "bounce" ? lead.to_email : message.from);
    found.push(row);
  }
  return { checked: messages.length, found };
}

/** Log a reply that came in another way (phone, a different inbox). */
export function logReply(leadNumber: string, kind: ReplyKind, outcome: ReplyOutcome, note: string, address: string): ReplyRow {
  const row = insert({ lead_number: leadNumber, kind, outcome, from_email: normalEmail(address), subject: "", snippet: note,
    received_at: now(), source: "manual", message_id: null, actor: reviewerName() }) as ReplyRow;
  if (address) act(row, address);
  return row;
}

export function setOutcome(id: number, outcome: ReplyOutcome): boolean {
  return Number(getDb().prepare("UPDATE replies SET outcome = ? WHERE id = ?").run(outcome, id).changes) > 0;
}
