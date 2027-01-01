// "Send selected": several approved first emails sent in one go.
//
// The person ticks drafts, checks the list of recipients and confirms once. Each email is
// then queued and sent one at a time, about a minute apart, so Outlook doesn't see a burst.
// What doesn't fit under today's daily limit waits until tomorrow morning. Every email
// still goes through sendApproved(): approval, exact text, do-not-contact, never emailed
// before, the daily limit, and the send_log entry. Nothing is approved here.
import { database, now, reviewerName } from "./lib/db";
import { isEmail, normalEmail } from "./lib/do-not-contact";
import { dailyLimit, sendApproved, sentToday } from "./send-store";

type Fetch = typeof fetch;
export type QueueRow = {
  id: number; lead_number: string; to_email: string; content_hash: string;
  status: "queued" | "sending" | "sent" | "failed" | "blocked" | "cancelled";
  not_before: string; detail: string; actor: string; created_at: string; updated_at: string;
};
export type QueueItem = { lead_number: string; to: string; content_hash: string };

/** Seconds between two emails of one batch. */
export const SPACING_SECONDS = 75;
/** Hour (UTC) the next day's emails start. */
const MORNING_UTC = 7;

const iso = (ms: number) => new Date(ms).toISOString();
function nextMorning(from: number, days = 1): number {
  const d = new Date(from);
  d.setUTCDate(d.getUTCDate() + days);
  d.setUTCHours(MORNING_UTC, 0, 0, 0);
  return d.getTime();
}

/** Already waiting in the queue: not queued twice. */
async function waiting(): Promise<QueueRow[]> {
  return (await database().all("SELECT * FROM send_queue WHERE status IN ('queued', 'sending') ORDER BY not_before, id")) as QueueRow[];
}

/**
 * Queue these approved emails. Today's free slots are spaced SPACING_SECONDS apart from
 * now; the rest go to the following mornings, at most dailyLimit() a day.
 */
export async function queueSends(items: QueueItem[], at = Date.now()): Promise<{ queued: number; today: number; later: number; skipped: string[] }> {
  const open = await waiting();
  const known = new Set(open.map(row => row.lead_number));
  const limit = dailyLimit();
  // Slots already taken today (sent plus waiting for today) and on later days.
  const endOfToday = nextMorning(at, 1) - MORNING_UTC * 3600_000;
  let todayUsed = (await sentToday()) + open.filter(row => Date.parse(row.not_before) < endOfToday).length;
  // Only emails still planned for today push new ones back. (Emails already moved to a later
  // morning used to push every new batch to tomorrow too: "0 today" with room left today.)
  let cursor = Math.max(at, ...open.filter(row => Date.parse(row.not_before) < endOfToday).map(row => Date.parse(row.not_before) + SPACING_SECONDS * 1000));
  const perDay = new Map<number, number>();
  for (const row of open) {
    const t = Date.parse(row.not_before);
    if (t >= endOfToday) { const day = Math.floor(t / 86400_000); perDay.set(day, (perDay.get(day) || 0) + 1); }
  }
  let today = 0, later = 0;
  const skipped: string[] = [];
  const stamp = now();
  for (const item of items) {
    const to = normalEmail(item.to);
    if (known.has(item.lead_number) || !isEmail(to) || !/^[a-f0-9]{64}$/.test(item.content_hash)) { skipped.push(item.lead_number); continue; }
    known.add(item.lead_number);
    let when: number;
    if (todayUsed < limit && cursor < endOfToday) {
      when = cursor; todayUsed++; today++;
    } else {
      // The first later day with room, starting at its morning.
      let days = 1;
      for (;;) {
        const morning = nextMorning(at, days);
        const day = Math.floor(morning / 86400_000);
        const used = perDay.get(day) || 0;
        if (used < limit) { when = morning + used * SPACING_SECONDS * 1000; perDay.set(day, used + 1); break; }
        days++;
      }
      later++;
    }
    cursor = Math.max(cursor, when) + SPACING_SECONDS * 1000;
    await database().run(`INSERT INTO send_queue (lead_number, to_email, content_hash, status, not_before, actor, created_at, updated_at)
      VALUES (?, ?, ?, 'queued', ?, ?, ?, ?)`, [item.lead_number, to, item.content_hash, iso(when), reviewerName(), stamp, stamp]);
  }
  return { queued: today + later, today, later, skipped };
}

/**
 * Send the next email that is due, if any (one per call). Called by the worker every few
 * seconds and by the Outreach page while it is open, so the queue moves either way.
 */
export async function sendNextQueued(post: Fetch = fetch, at = Date.now()): Promise<QueueRow | null> {
  // A send cut off midway (closed tab, stopped worker) is tried again; sendApproved never emails a prospect twice.
  await database().run("UPDATE send_queue SET status = 'queued', updated_at = ? WHERE status = 'sending' AND updated_at < ?", [now(), iso(at - 10 * 60_000)]);
  let due = await database().get<QueueRow>("SELECT * FROM send_queue WHERE status = 'queued' AND not_before <= ? ORDER BY not_before, id LIMIT 1", [iso(at)]);
  // Emails that wait for a later morning only because of the daily limit go out today after
  // all when there is room again (for example after "Emails per day" was raised), still spaced.
  if (!due && await sentToday() < dailyLimit()) {
    const endOfToday = nextMorning(at) - MORNING_UTC * 3600_000;
    const last = await database().get<{ at: string }>("SELECT MAX(updated_at) AS at FROM send_queue WHERE status IN ('sent', 'sending')");
    const plannedToday = await database().get<{ n: number }>("SELECT COUNT(*) AS n FROM send_queue WHERE status = 'queued' AND not_before > ? AND not_before < ?", [iso(at), iso(endOfToday)]);
    if (!Number(plannedToday?.n) && (!last?.at || at - Date.parse(last.at) >= SPACING_SECONDS * 1000)) {
      due = await database().get<QueueRow>("SELECT * FROM send_queue WHERE status = 'queued' AND not_before >= ? ORDER BY not_before, id LIMIT 1", [iso(endOfToday)]);
    }
  }
  if (!due) return null;
  // Claim it, so two callers never send the same email.
  const claimed = await database().run("UPDATE send_queue SET status = 'sending', updated_at = ? WHERE id = ? AND status = 'queued'", [now(), due.id]);
  if (!claimed.changes) return null;
  // Over today's limit (for example after single sends): wait for tomorrow instead of failing.
  if (await sentToday() >= dailyLimit()) {
    // Behind the emails already waiting for that morning, still spaced out (they all used to get the same time
    // and then went out back to back).
    const morning = nextMorning(at);
    const ahead = await database().get<{ n: number }>("SELECT COUNT(*) AS n FROM send_queue WHERE status = 'queued' AND id <> ? AND not_before >= ? AND not_before < ?",
      [due.id, iso(morning), iso(morning + 86400_000)]);
    await database().run("UPDATE send_queue SET status = 'queued', not_before = ?, detail = ?, updated_at = ? WHERE id = ?",
      [iso(morning + Number(ahead?.n || 0) * SPACING_SECONDS * 1000), "Daily limit reached: moved to tomorrow morning.", now(), due.id]);
    return { ...due, status: "queued" };
  }
  const outcome = await sendApproved(due.lead_number, due.to_email, due.content_hash, post);
  const status: QueueRow["status"] = "error" in outcome ? (outcome.code === 409 ? "blocked" : "failed") : "sent";
  const detail = "error" in outcome ? outcome.error : outcome.entry.detail;
  await database().run("UPDATE send_queue SET status = ?, detail = ?, updated_at = ? WHERE id = ?", [status, detail.slice(0, 500), now(), due.id]);
  return { ...due, status, detail };
}

/** Is anything waiting, and is any of it due? A tiny question the worker asks before it loads the settings. */
export async function queueWaits(at = Date.now()): Promise<"no" | "later" | "due"> {
  const row = await database().get<{ next: string | null }>("SELECT MIN(not_before) AS next FROM send_queue WHERE status IN ('queued', 'sending')");
  return !row?.next ? "no" : row.next <= iso(at) ? "due" : "later";
}

/** Send everything that is due now (the worker's loop), at most `max`. */
export async function sendDue(post: Fetch = fetch, max = 5): Promise<number> {
  let sent = 0;
  for (let i = 0; i < max; i++) {
    const row = await sendNextQueued(post);
    if (!row || row.status === "queued") break;
    sent++;
  }
  return sent;
}

/** What is waiting, plus today's recent results, for the Outreach page. */
export async function queueState(): Promise<{ waiting: QueueRow[]; recent: QueueRow[] }> {
  const since = iso(Date.now() - 24 * 3600_000);
  return {
    waiting: await waiting(),
    recent: (await database().all("SELECT * FROM send_queue WHERE status NOT IN ('queued', 'sending') AND updated_at >= ? ORDER BY updated_at DESC LIMIT 200", [since])) as QueueRow[],
  };
}

/** Take emails off the queue before they go out. */
export async function cancelQueued(ids?: number[]): Promise<number> {
  if (ids && !ids.length) return 0;
  const result = ids
    ? await database().run(`UPDATE send_queue SET status = 'cancelled', updated_at = ? WHERE status = 'queued' AND id IN (${ids.map(() => "?").join(",")})`, [now(), ...ids])
    : await database().run("UPDATE send_queue SET status = 'cancelled', updated_at = ? WHERE status = 'queued'", [now()]);
  return result.changes;
}
