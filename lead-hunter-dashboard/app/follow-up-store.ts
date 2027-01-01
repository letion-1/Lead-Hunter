// Follow-ups after a first email: at most two, a few days apart (FOLLOW_UP_DAYS, default
// "3,7" days after the first email). When one is due, its draft is written automatically
// (draftDueFollowUps); a person still approves and sends each one with a click, exactly
// like a first email. It goes out as a reply in the same Outlook conversation when the
// first email can be found in Sent Items. A reply, an opt-out, a bounce, the
// do-not-contact list or a pipeline stage from Interested on stops them.
//
// In test mode, test sends count as "contacted", so the whole flow can be tried safely.
import { createHash } from "node:crypto";
import { database, getProspect, getReview, now, reviewerName } from "./lib/db";
import { blockedBy } from "./lib/do-not-contact";
import { displayName, hasOptOut, OPT_OUT, signatureLines } from "./lib/outreach";
import { nicheOf, VIDEO_COPY } from "./lib/greeting";
import { readDraft, senderName, type Language } from "./proposal-store";
import { readDeal, STOPS_FOLLOW_UPS, DEAL_LABELS } from "./deal-store";
import { emailLink, onlyService, signatureWebsite } from "./lib/business-profile";
import { findSent, replyInThread } from "./lib/outlook";
import { replies, type ReplyRow } from "./reply-store";
import { dailyLimit, deliver, inFlight, sendMode, sentToday, testRecipient, type SendLogRow, type SendOutcome } from "./send-store";
import { setting } from "./lib/settings";
import { bookingLink, demoLinkIn, isDemoEvidence } from "./lib/website-email";

type Fetch = typeof fetch;
export type Step = 1 | 2;
export type FollowUp = {
  lead_number: string; step: Step; language: Language; title: string; body: string; status: "DRAFT" | "APPROVED";
  approved_hash: string; approved_by: string; approved_at: string; created_at: string; updated_at: string;
};
export type Stage = "not_contacted" | "waiting" | "due" | "finished" | "replied" | "opted_out" | "bounced" | "stopped";
export type Pipeline = {
  stage: Stage; first: SendLogRow | null; sent_steps: number; next_step: Step | null; due_at: string;
  replies: ReplyRow[]; interested: boolean;
};

export function followUpDays(): number[] {
  const days = (setting("FOLLOW_UP_DAYS") || "3,7").split(",").map(Number).filter(n => Number.isFinite(n) && n >= 1 && n <= 60);
  return days.length === 2 && days[1] > days[0] ? days : [3, 7];
}

/** The successful send of a step: live sends in live mode; test or live sends in test mode. */
async function sendOf(leadNumber: string, step: number): Promise<SendLogRow | null> {
  const modes = sendMode() === "live" ? "('live')" : "('live', 'test')";
  const row = await database().get(`SELECT * FROM send_log WHERE lead_number = ? AND step = ? AND status = 'sent' AND mode IN ${modes} ORDER BY id LIMIT 1`, [leadNumber, step]);
  return row ? { ...(row as object) } as SendLogRow : null;
}

export async function pipeline(leadNumber: string, at = new Date()): Promise<Pipeline> {
  const first = await sendOf(leadNumber, 0);
  const received = await replies(leadNumber);
  const interested = received.some(row => row.outcome === "interested");
  const base = { first, replies: received, interested, sent_steps: 0, next_step: null, due_at: "" };
  if (!first) return { ...base, stage: "not_contacted" };
  const second = await sendOf(leadNumber, 1);
  const sent_steps = await sendOf(leadNumber, 2) ? 2 : second ? 1 : 0;
  const stopped = received.filter(row => row.kind !== "auto_reply");
  const stage: Stage | null = stopped.some(row => row.kind === "bounce") ? "bounced"
    : stopped.some(row => row.kind === "opt_out") || (await blockedBy(first.to_email)) ? "opted_out"
      : stopped.length ? "replied" : null;
  if (stage) return { ...base, sent_steps, stage };
  const deal = await readDeal(leadNumber);
  if (deal && STOPS_FOLLOW_UPS.includes(deal.stage)) return { ...base, sent_steps, stage: "stopped" };
  if (sent_steps >= 2) return { ...base, sent_steps, stage: "finished" };
  const next_step = (sent_steps + 1) as Step;
  const days = followUpDays();
  let due = new Date(new Date(first.created_at).getTime() + days[next_step - 1] * 86_400_000);
  // The last follow-up keeps its gap after the first one: when follow-up 1 went out late, follow-up 2 used to be
  // due the very next day.
  if (next_step === 2 && second) {
    const gap = new Date(new Date(second.created_at).getTime() + (days[1] - days[0]) * 86_400_000);
    if (gap > due) due = gap;
  }
  return { ...base, sent_steps, next_step, due_at: due.toISOString(), stage: at >= due ? "due" : "waiting" };
}

export function followUpHash(f: Pick<FollowUp, "step" | "language" | "title" | "body">): string {
  return createHash("sha256").update(JSON.stringify(["follow-up-v1", f.step, f.language, f.title, f.body])).digest("hex");
}
export function isApproved(f: FollowUp | null): boolean {
  return Boolean(f && f.status === "APPROVED" && f.approved_hash && f.approved_hash === followUpHash(f));
}

export async function readFollowUp(leadNumber: string, step: number): Promise<FollowUp | null> {
  const row = await database().get("SELECT * FROM follow_ups WHERE lead_number = ? AND step = ?", [leadNumber, step]);
  return row ? { ...(row as object) } as FollowUp : null;
}
export async function followUps(leadNumber: string): Promise<FollowUp[]> {
  return (await database().all("SELECT * FROM follow_ups WHERE lead_number = ? ORDER BY step", [leadNumber]))
    .map(row => ({ ...(row as object) }) as FollowUp);
}

async function write(f: FollowUp): Promise<void> {
  await database().run(`INSERT INTO follow_ups (lead_number, step, language, title, body, status, approved_hash, approved_by, approved_at, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(lead_number, step) DO UPDATE SET language = excluded.language, title = excluded.title, body = excluded.body,
      status = excluded.status, approved_hash = excluded.approved_hash, approved_by = excluded.approved_by,
      approved_at = excluded.approved_at, updated_at = excluded.updated_at`, [f.lead_number, f.step, f.language, f.title, f.body, f.status, f.approved_hash, f.approved_by, f.approved_at, f.created_at, f.updated_at]);
}

/** The question the first email asked, so the follow-up can repeat it. */
export function firstQuestion(body: string): string {
  return body.split("\n").map(line => line.trim()).find(line => line.endsWith("?") && line.split(/\s+/).length >= 4) || "";
}

/**
 * `switchTo` is set when the first email pitched a service other than the one emails are now
 * locked to ("Only pitch"): the follow-up then offers that service instead of repeating the old question.
 */
export function composeFollowUp(company: string, step: Step, language: Language, firstSubject: string, firstBody: string,
  sender: string, pageUrl = "", website = "", switchTo?: { question: string; offer: string }): Pick<FollowUp, "title" | "body"> {
  const name = displayName(company) || (language === "de" ? "Ihr Unternehmen" : "your business");
  const question = switchTo ? "" : firstQuestion(firstBody);
  const pivot = switchTo ? ["", language === "de" ? `Eine andere Idee, die besser passen könnte: ${switchTo.offer}` : `A different idea that may fit better: ${switchTo.offer}`,
    "", switchTo.question] : [];
  const signature = signatureLines(sender, undefined, website);
  // Greet the way the first email did ("Hi Jonathan," / "Hi Brandung team,").
  const opening = firstBody.split("\n")[0].trim();
  const hello = /^(hi|hallo|hello|guten tag)\b/i.test(opening) && opening.endsWith(",") ? opening : language === "de" ? "Guten Tag," : "Hello,";
  const title = /^(re|aw):/i.test(firstSubject) ? firstSubject : `${language === "de" ? "AW" : "Re"}: ${firstSubject}`;
  const body = language === "de"
    ? step === 1
      ? [hello, "", "ich wollte kurz an meine E-Mail von letzter Woche erinnern.",
        ...(question ? ["", `Meine Frage war: ${question}`] : []), ...pivot, "",
        ...(pageUrl ? [`Falls Sie sich vorab ein Bild machen möchten: Beispiele unserer Arbeit finden Sie hier: ${pageUrl}`, ""] : []),
        "Eine kurze Antwort genügt, auch wenn es gerade kein Thema ist.", "", "Viele Grüße", ...signature, "", OPT_OUT.de]
      : [hello, "", `ich melde mich ein letztes Mal zu meiner Nachricht. Falls ${name} sich das später einmal ansehen möchte, antworten Sie einfach auf diese E-Mail.`,
        "", ...(pageUrl ? [`Unsere Beispiele bleiben hier für Sie abrufbar: ${pageUrl}`, ""] : []), "Viele Grüße", ...signature, "", OPT_OUT.de]
    : step === 1
      ? [hello, "", "I wanted to follow up briefly on my email from last week.",
        ...(question ? ["", `My question was: ${question}`] : []), ...pivot, "",
        ...(pageUrl ? [`In case it helps to see what this looks like, here are examples of our work: ${pageUrl}`, ""] : []),
        "A short reply is enough, even if it isn't a priority right now.", "", "Best regards", ...signature, "", OPT_OUT.en]
      : [hello, "", `This is my last note on this. If ${name} would like to look at it later, just reply to this email.`,
        "", ...(pageUrl ? [`Our examples stay available here: ${pageUrl}`, ""] : []), "Best regards", ...signature, "", OPT_OUT.en];
  return { title: title.slice(0, 200), body: body.join("\n") };
}

/** A follow-up to a website email: the demo link again, and the booking link. Never another service. */
export function composeWebsiteFollowUp(company: string, step: Step, language: Language, firstSubject: string, firstBody: string,
  sender: string, demo: string, booking = "", website = ""): Pick<FollowUp, "title" | "body"> {
  const name = displayName(company) || (language === "de" ? "Ihr Unternehmen" : "your business");
  const signature = signatureLines(sender, undefined, website);
  const opening = firstBody.split("\n")[0].trim();
  const hello = /^(hi|hallo|hello|guten tag)\b/i.test(opening) && opening.endsWith(",") ? opening : language === "de" ? "Guten Tag," : "Hello,";
  const title = /^(re|aw):/i.test(firstSubject) ? firstSubject : `${language === "de" ? "AW" : "Re"}: ${firstSubject}`;
  const book = booking ? [language === "de" ? `Oder wählen Sie hier einen Termin für ein kurzes Gespräch: ${booking}` : `Or pick a time for a short call here: ${booking}`, ""] : [];
  const body = language === "de"
    ? step === 1
      ? [hello, "", `ich wollte kurz nachfragen, ob Sie sich den Website-Entwurf für ${name} schon ansehen konnten:`, demo, "",
        "Wenn Ihnen etwas fehlt oder anders sein soll, schreiben Sie es einfach über den Button „Diese Website übernehmen“ auf der Seite oder antworten Sie auf diese E-Mail.", "",
        ...book, "Viele Grüße", ...signature, "", OPT_OUT.de]
      : [hello, "", `ich melde mich ein letztes Mal zu dem Website-Entwurf für ${name}. Er bleibt noch eine Weile hier abrufbar:`, demo, "",
        "Falls es später einmal passt, antworten Sie einfach auf diese E-Mail.", "", "Viele Grüße", ...signature, "", OPT_OUT.de]
    : step === 1
      ? [hello, "", `I wanted to check whether you had a chance to look at the website draft for ${name}:`, demo, "",
        "If anything is missing or you'd like it different, just say so with the \"Make this website mine\" button on the page, or reply to this email.", "",
        ...book, "Best regards", ...signature, "", OPT_OUT.en]
      : [hello, "", `This is my last note about the website draft for ${name}. It stays available here for a while:`, demo, "",
        "If the timing is better later, just reply to this email.", "", "Best regards", ...signature, "", OPT_OUT.en];
  return { title: title.slice(0, 200), body: body.join("\n") };
}

/**
 * Write the draft for every follow-up that is due and has none yet, so they wait in the
 * queue for approval. Never approves or sends anything. Returns how many were written.
 */
export async function draftDueFollowUps(at = new Date()): Promise<number> {
  // Only businesses that can be due: first email old enough, no answer yet, and the next follow-up neither
  // written nor sent. The worker asks every 30 minutes, and checking everyone ever emailed adds up.
  // pipeline() below still decides.
  const modes = sendMode() === "live" ? "('live')" : "('live', 'test')";
  const sent = (step: number) => `EXISTS (SELECT 1 FROM send_log s WHERE s.lead_number = f.lead_number AND s.step = ${step} AND s.status = 'sent' AND s.mode IN ${modes})`;
  const written = (step: number) => `EXISTS (SELECT 1 FROM follow_ups u WHERE u.lead_number = f.lead_number AND u.step = ${step})`;
  const leads = await database().all<{ lead_number: string }>(`SELECT DISTINCT f.lead_number FROM send_log f
    WHERE f.step = 0 AND f.status = 'sent' AND f.mode IN ${modes} AND f.created_at <= ?
      AND NOT EXISTS (SELECT 1 FROM replies r WHERE r.lead_number = f.lead_number AND r.kind <> 'auto_reply')
      AND NOT ${sent(2)} AND NOT (${sent(1)} AND ${written(2)}) AND (${sent(1)} OR NOT ${written(1)})`,
  [new Date(at.getTime() - followUpDays()[0] * 86_400_000).toISOString()]);
  let count = 0;
  for (const { lead_number } of leads) {
    const state = await pipeline(lead_number, at);
    if (state.stage !== "due" || !state.next_step) continue;
    if (await readFollowUp(lead_number, state.next_step)) continue;
    if ((await createFollowUp(lead_number, state.next_step)).code === 200) count++;
  }
  return count;
}

/** The first email, quoted under a follow-up the way mail programs do. */
export function quoteFirst(first: SendLogRow, firstBody: string, language: Language): string {
  if (!firstBody.trim()) return "";
  const date = new Date(first.created_at).toLocaleDateString(language === "de" ? "de-DE" : "en-GB");
  const head = language === "de" ? `Am ${date} schrieb ich:` : `On ${date} I wrote:`;
  return `\n\n${head}\n${firstBody.split("\n").map(line => `> ${line}`).join("\n")}`;
}

type Outcome = { code: 200; followUp: FollowUp } | { code: number; error: string };
const fail = (code: number, error: string): Outcome => ({ code, error });

async function draftBlocker(leadNumber: string, step: Step): Promise<string | null> {
  const state = await pipeline(leadNumber);
  if (state.stage === "not_contacted") return "Send the first email before writing a follow-up.";
  if (["replied", "opted_out", "bounced"].includes(state.stage)) return "This prospect replied, opted out or bounced, so follow-ups have stopped.";
  if (state.stage === "stopped") {
    const deal = await readDeal(leadNumber);
    return `This prospect is at "${deal ? DEAL_LABELS[deal.stage] : "a later stage"}" in your pipeline, so follow-ups have stopped.`;
  }
  if (state.stage === "finished" || state.next_step !== step) return `Follow-up ${step} is not the next one.`;
  return null;
}

/** Write (or, if not yet approved, rewrite) the next follow-up draft. */
export async function createFollowUp(leadNumber: string, step: Step): Promise<Outcome> {
  const blocker = await draftBlocker(leadNumber, step);
  if (blocker) return fail(409, blocker);
  const prior = await readFollowUp(leadNumber, step);
  if (prior?.status === "APPROVED") return fail(409, "This follow-up is approved. Withdraw the approval to rewrite it.");
  const lead = await getProspect(leadNumber);
  const first = (await pipeline(leadNumber)).first as SendLogRow;
  const proposal = await readDraft(leadNumber);
  const language: Language = proposal?.language || "de";
  // Emails locked to one service (AI films): a first email that pitched something else is not repeated.
  // Website emails (Websites service) are their own track: they link the demo again, never AI films.
  const demo = proposal && isDemoEvidence(proposal.evidence_hash) ? demoLinkIn(proposal.body) : "";
  const only = await onlyService();
  const switchTo = !demo && only === "ai_video_marketing" && proposal && proposal.service_id !== only && lead
    ? VIDEO_COPY[nicheOf(lead)][language] : undefined;
  const text = demo
    ? composeWebsiteFollowUp(lead?.company || "", step, language, first.subject, proposal?.body || "", senderName(), demo,
      bookingLink(setting("BOOKING_URL")), await signatureWebsite())
    : composeFollowUp(lead?.company || "", step, language, first.subject, proposal?.body || "", senderName(),
      await emailLink(), await signatureWebsite(), switchTo);
  const stamp = now();
  const next: FollowUp = { lead_number: leadNumber, step, language, ...text, status: "DRAFT", approved_hash: "", approved_by: "",
    approved_at: "", created_at: prior?.created_at || stamp, updated_at: stamp };
  await write(next);
  return { code: 200, followUp: next };
}

export async function saveFollowUp(leadNumber: string, step: Step, title: string, body: string): Promise<Outcome> {
  const prior = await readFollowUp(leadNumber, step);
  if (!prior) return fail(404, "No follow-up draft yet.");
  if ((await pipeline(leadNumber)).sent_steps >= step) return fail(409, "This follow-up was already sent.");
  const next: FollowUp = { ...prior, title: title.trim().slice(0, 200), body: body.trim().slice(0, 8000), updated_at: now() };
  // Any change withdraws the approval.
  if (followUpHash(next) !== prior.approved_hash) Object.assign(next, { status: "DRAFT", approved_hash: "", approved_by: "", approved_at: "" });
  await write(next);
  return { code: 200, followUp: next };
}

export async function approveFollowUp(leadNumber: string, step: Step, expectedHash: string): Promise<Outcome> {
  const prior = await readFollowUp(leadNumber, step);
  if (!prior) return fail(404, "No follow-up draft yet.");
  const blocker = await draftBlocker(leadNumber, step);
  if (blocker) return fail(409, blocker);
  if (followUpHash(prior) !== expectedHash) return fail(409, "The follow-up changed since you opened it. Reload and review it again.");
  if (!hasOptOut(prior.body)) return fail(409, "Add the opt-out line back before approving.");
  const next: FollowUp = { ...prior, status: "APPROVED", approved_hash: expectedHash, approved_by: reviewerName(), approved_at: now(), updated_at: now() };
  await write(next);
  return { code: 200, followUp: next };
}

export async function revokeFollowUp(leadNumber: string, step: Step): Promise<Outcome> {
  const prior = await readFollowUp(leadNumber, step);
  if (!prior) return fail(404, "No follow-up draft yet.");
  const next: FollowUp = { ...prior, status: "DRAFT", approved_hash: "", approved_by: "", approved_at: "", updated_at: now() };
  await write(next);
  return { code: 200, followUp: next };
}

/** Why this follow-up cannot be sent right now, or null. */
export async function followUpSendBlocker(leadNumber: string, step: Step): Promise<string | null> {
  const state = await pipeline(leadNumber);
  const blocker = await draftBlocker(leadNumber, step);
  if (blocker) return blocker;
  if (state.stage !== "due") return `Follow-up ${step} is due on ${new Date(state.due_at).toLocaleDateString()}.`;
  const f = await readFollowUp(leadNumber, step);
  if (!isApproved(f)) return "Approve the follow-up before sending.";
  if (!hasOptOut((f as FollowUp).body)) return "The opt-out line is missing.";
  if ((await getReview(leadNumber))?.decision === "REJECTED") return "The prospect was rejected.";
  const to = (state.first as SendLogRow).to_email;
  const blocked = await blockedBy(to);
  if (blocked) return `${blocked.value} is on the do-not-contact list.`;
  if (sendMode() === "live" && (await sentToday()) >= dailyLimit()) return `The daily limit of ${dailyLimit()} emails is reached.`;
  return null;
}

export async function sendFollowUp(leadNumber: string, step: Step, expectedHash: string, post: Fetch = fetch): Promise<SendOutcome> {
  const key = `${leadNumber}:follow-up`;
  if (inFlight.has(key)) return { code: 409, error: "This follow-up is already being sent." };
  inFlight.add(key);
  try {
    const f = await readFollowUp(leadNumber, step);
    const blocker = (await followUpSendBlocker(leadNumber, step))
      || (f && followUpHash(f) !== expectedHash ? "The follow-up changed since you opened it. Reload and review it again." : null);
    if (blocker || !f) return { code: 409, error: blocker || "No follow-up draft." };
    const first = (await pipeline(leadNumber)).first as SendLogRow;
    const mode = sendMode();
    const body = f.body + quoteFirst(first, (await readDraft(leadNumber))?.body || "", f.language);
    // Reply inside the first email's conversation when it can be found in Sent Items.
    // (A first email sent in test mode went to the test address, with [TEST ...] in front.)
    const recipient = mode === "live" ? first.to_email : testRecipient();
    const firstSubject = first.mode === "test" ? `[TEST for ${first.to_email}] ${first.subject}` : first.subject;
    const sent = recipient && (mode === "live" || first.mode === "test") ? await findSent(recipient, firstSubject, post) : null;
    const thread = sent ? (to: string, subject: string, text: string, fetcher: Fetch) => replyInThread(sent.id, to, subject, text, fetcher) : undefined;
    return await deliver({ lead_number: leadNumber, to_email: first.to_email, subject: f.title, content_hash: expectedHash,
      mode, actor: reviewerName(), step }, body, post, thread);
  } finally {
    inFlight.delete(key);
  }
}
