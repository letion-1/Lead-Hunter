// Phase 8: analytics and conversion learning.
//
// Everything here only reads the database. It counts the funnel from discovery to an
// interested reply, measures which segments (service, lead type, place, score, evidence,
// language, follow-up step) get replies, and ranks uncontacted prospects by how similar
// leads have answered. Small samples are shrunk towards the overall rate and labelled,
// so a lucky reply or two does not turn into a "lesson".
import { database } from "./lib/db";
import { setting } from "./lib/settings";

export type Mode = "live" | "test";
export type Outcome = { replied: boolean; interested: boolean; optedOut: boolean; bounced: boolean };
export type Contact = {
  lead_number: string; company: string; first_sent: string; steps: number; service: string; language: string;
  category: string; place: string; score_band: string; evidence: string; source: string;
  reply_at: string; reply_step: number | null; outcome: Outcome;
};
export type Segment = {
  dimension: Dimension; value: string; contacted: number; replied: number; interested: number;
  rate: number; smoothed: number; lift: number; low: number; high: number; enough: boolean;
};
export type Dimension = "service" | "category" | "place" | "score_band" | "evidence" | "language" | "source";
export const DIMENSIONS: { id: Dimension; label: string }[] = [
  { id: "service", label: "Service offered" }, { id: "category", label: "Type of business" }, { id: "place", label: "Place" },
  { id: "score_band", label: "Lead score" }, { id: "evidence", label: "Strongest evidence" }, { id: "language", label: "Language" },
  { id: "source", label: "Where the lead came from" },
];

/** Minimum contacted leads in a segment before it counts as a lesson. */
export const minSample = () => Math.max(3, Number(setting("ANALYTICS_MIN_SAMPLE")) || 10);
const PRIOR_STRENGTH = 8; // pseudo-leads at the overall rate added to every segment

const scoreBand = (score: number | null | undefined) => score == null ? "not scored"
  : score >= 80 ? "80-100" : score >= 60 ? "60-79" : score >= 40 ? "40-59" : "0-39";

/** "Mercedesstraße 4, 40470 Düsseldorf-Stadtbezirk 2" → "Düsseldorf". */
export function placeOf(address: string): string {
  const parts = address.split(",").map(part => part.trim()).filter(Boolean);
  const withPostcode = [...parts].reverse().find(part => /\b\d{4,5}\b/.test(part)) || parts[parts.length - 1] || "";
  const town = withPostcode.replace(/\b[A-Z]{0,2}-?\d{4,5}\b/g, "").replace(/-Stadtbezirk.*$|\s+Stadtbezirk.*$/i, "").trim();
  if (!town || /^(deutschland|germany)$/i.test(town)) return "unknown";
  return town.split(/\s*-\s*/)[0].trim();
}

/** Which send mode the numbers describe: live sends once there are any, else test sends. */
export async function activeMode(): Promise<Mode> {
  const live = (await database().get("SELECT COUNT(*) AS n FROM send_log WHERE mode = 'live' AND status = 'sent'")) as { n: number };
  return live.n > 0 ? "live" : "test";
}

type Row = Record<string, unknown>;
const str = (value: unknown) => (value == null ? "" : String(value));

/** One record per contacted lead: what we sent, to whom, and what came back. */
export async function contacts(chosen?: Mode): Promise<Contact[]> {
  const mode = chosen || await activeMode();
  const db = database();
  const sends = (await db.all(`SELECT lead_number, MIN(created_at) AS first_sent, COUNT(*) AS steps,
      GROUP_CONCAT(step || '@' || created_at) AS sent_steps
    FROM send_log WHERE status = 'sent' AND mode = ? GROUP BY lead_number`, [mode])) as Row[];
  if (!sends.length) return [];
  const prospects = new Map(((await db.all("SELECT lead_number, company, category, address, data_source, discovery_job_id FROM prospects")) as Row[])
    .map(row => [str(row.lead_number), row]));
  const proposals = new Map(((await db.all("SELECT lead_number, service_id, language FROM proposals")) as Row[]).map(row => [str(row.lead_number), row]));
  const scores = new Map(((await db.all("SELECT lead_number, score FROM prospect_scores")) as Row[]).map(row => [str(row.lead_number), row.score as number]));
  const evidence = new Map<string, string>();
  for (const row of (await db.all("SELECT lead_number, service, evidence FROM opportunities ORDER BY fit DESC")) as Row[]) {
    const key = `${row.lead_number}|${row.service}`;
    if (evidence.has(key)) continue;
    try { evidence.set(key, str((JSON.parse(str(row.evidence)) as { signal?: string }[])[0]?.signal) || "none"); } catch { evidence.set(key, "none"); }
  }
  const replies = new Map<string, Row[]>();
  for (const row of (await db.all("SELECT lead_number, kind, outcome, received_at FROM replies ORDER BY received_at")) as Row[]) {
    const list = replies.get(str(row.lead_number)) || [];
    list.push(row);
    replies.set(str(row.lead_number), list);
  }
  return sends.map(send => {
    const lead = str(send.lead_number);
    const prospect = prospects.get(lead) || {};
    const proposal = proposals.get(lead) || {};
    const service = str(proposal.service_id) || "unknown";
    const own = (replies.get(lead) || []).filter(r => str(r.received_at) >= str(send.first_sent));
    const human = own.filter(r => r.kind === "reply" || r.kind === "opt_out");
    const first = human[0];
    // Which email the reply answered: the latest step sent before it arrived.
    let replyStep: number | null = null;
    if (first) {
      for (const item of str(send.sent_steps).split(",")) {
        const [step, at] = [Number(item.split("@")[0]), item.slice(item.indexOf("@") + 1)];
        if (at <= str(first.received_at) && (replyStep == null || step > replyStep)) replyStep = step;
      }
    }
    return {
      lead_number: lead, company: str(prospect.company), first_sent: str(send.first_sent), steps: Number(send.steps),
      service, language: str(proposal.language) || "unknown",
      category: str(prospect.category).trim() || "unknown", place: placeOf(str(prospect.address)),
      score_band: scoreBand(scores.get(lead)), evidence: evidence.get(`${lead}|${service}`) || "none",
      source: str(prospect.data_source) || (str(prospect.discovery_job_id) ? "discovery" : "pipeline"),
      reply_at: first ? str(first.received_at) : "", reply_step: replyStep,
      outcome: {
        replied: own.some(r => r.kind === "reply"), interested: own.some(r => r.outcome === "interested"),
        optedOut: own.some(r => r.kind === "opt_out"), bounced: own.some(r => r.kind === "bounce"),
      },
    };
  });
}

/** Wilson 90% interval for k successes out of n. */
export function wilson(k: number, n: number, z = 1.645): [number, number] {
  if (!n) return [0, 1];
  const p = k / n, denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return [Math.max(0, centre - half), Math.min(1, centre + half)];
}

/** Reply rate per value of one dimension, shrunk towards the overall rate. */
export function segments(list: Contact[], dimension: Dimension, success: "replied" | "interested" = "replied"): Segment[] {
  const overall = list.length ? list.filter(c => c.outcome[success]).length / list.length : 0;
  const groups = new Map<string, Contact[]>();
  for (const contact of list) groups.set(contact[dimension], [...(groups.get(contact[dimension]) || []), contact]);
  return [...groups].map(([value, group]) => {
    const replied = group.filter(c => c.outcome.replied).length;
    const interested = group.filter(c => c.outcome.interested).length;
    const k = success === "replied" ? replied : interested;
    const smoothed = (k + PRIOR_STRENGTH * overall) / (group.length + PRIOR_STRENGTH);
    const [low, high] = wilson(k, group.length);
    return { dimension, value, contacted: group.length, replied, interested, rate: k / group.length, smoothed,
      lift: overall > 0 ? smoothed / overall : 1, low, high, enough: group.length >= minSample() };
  }).sort((a, b) => b.smoothed - a.smoothed || b.contacted - a.contacted);
}

export type Lesson = { text: string; dimension: Dimension; value: string; lift: number; contacted: number; kind: "better" | "worse" };

/** Plain-language lessons, only from segments big enough and clearly off the average. */
export function lessons(list: Contact[]): Lesson[] {
  const out: Lesson[] = [];
  const overall = list.length ? list.filter(c => c.outcome.replied).length / list.length : 0;
  for (const { id, label } of DIMENSIONS) {
    for (const segment of segments(list, id)) {
      if (!segment.enough || segment.contacted === list.length) continue;
      // Interval must clear the overall rate, not just the point estimate.
      if (segment.lift >= 1.3 && segment.low > overall) {
        out.push({ dimension: id, value: segment.value, lift: segment.lift, contacted: segment.contacted, kind: "better",
          text: `${label} "${segment.value}" gets replies ${segment.lift.toFixed(1)}× as often as average (${segment.replied} of ${segment.contacted}).` });
      } else if (segment.lift <= 0.7 && segment.high < overall) {
        out.push({ dimension: id, value: segment.value, lift: segment.lift, contacted: segment.contacted, kind: "worse",
          text: `${label} "${segment.value}" gets fewer replies than average (${segment.replied} of ${segment.contacted}).` });
      }
    }
  }
  return out.sort((a, b) => Math.abs(Math.log(b.lift)) - Math.abs(Math.log(a.lift)));
}

export type Funnel = { stage: string; count: number }[];

export async function funnel(list: Contact[]): Promise<Funnel> {
  const db = database();
  const count = async (sql: string) => Number(((await db.get(sql)) as { n: number }).n);
  return [
    { stage: "Found", count: await count("SELECT COUNT(*) AS n FROM prospects") },
    { stage: "Researched", count: await count("SELECT COUNT(*) AS n FROM prospect_scores") },
    { stage: "Shortlisted", count: await count("SELECT COUNT(*) AS n FROM reviews WHERE decision = 'SHORTLIST'") },
    { stage: "Email drafted", count: await count("SELECT COUNT(*) AS n FROM proposals") },
    { stage: "Approved", count: await count("SELECT COUNT(DISTINCT lead_number) AS n FROM approval_events WHERE action = 'APPROVED'") },
    { stage: "Emailed", count: list.length },
    { stage: "Replied", count: list.filter(c => c.outcome.replied).length },
    { stage: "Interested", count: list.filter(c => c.outcome.interested).length },
  ];
}

/** Which email in the sequence got the reply: first email, follow-up 1 or 2. */
export function byStep(list: Contact[]): { step: number; label: string; replies: number }[] {
  return [0, 1, 2].map(step => ({ step, label: step === 0 ? "First email" : `Follow-up ${step}`,
    replies: list.filter(c => c.reply_step === step).length }));
}

export function timing(list: Contact[]) {
  const hours = list.filter(c => c.reply_at).map(c => (Date.parse(c.reply_at) - Date.parse(c.first_sent)) / 3600_000).filter(h => h >= 0).sort((a, b) => a - b);
  const median = hours.length ? hours[Math.floor((hours.length - 1) / 2)] : null;
  const days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const weekday = days.map((day, index) => {
    const sent = list.filter(c => new Date(c.first_sent).getDay() === index);
    return { day, sent: sent.length, replied: sent.filter(c => c.outcome.replied).length };
  });
  return { median_hours_to_reply: median, weekday };
}

/** Weekly totals for the last twelve weeks with sends. */
export function weekly(list: Contact[]) {
  const weeks = new Map<string, { week: string; sent: number; replied: number; interested: number }>();
  for (const contact of list) {
    const date = new Date(contact.first_sent);
    date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
    const week = date.toISOString().slice(0, 10);
    const entry = weeks.get(week) || { week, sent: 0, replied: 0, interested: 0 };
    entry.sent++; if (contact.outcome.replied) entry.replied++; if (contact.outcome.interested) entry.interested++;
    weeks.set(week, entry);
  }
  return [...weeks.values()].sort((a, b) => a.week.localeCompare(b.week)).slice(-12);
}

export async function social() {
  const rows = (await database().all(`SELECT platform, status, COUNT(*) AS n FROM social_posts GROUP BY platform, status`)) as Row[];
  const failures = (await database().all(`SELECT p.platform, COUNT(*) AS n FROM social_events e JOIN social_posts p ON p.id = e.post_id
    WHERE e.action = 'FAILED' GROUP BY p.platform`)) as Row[];
  const platforms = [...new Set(rows.map(row => str(row.platform)))].sort();
  return platforms.map(platform => ({
    platform,
    drafts: Number(rows.find(r => r.platform === platform && r.status === "DRAFT")?.n || 0),
    approved: Number(rows.find(r => r.platform === platform && r.status === "APPROVED")?.n || 0),
    published: Number(rows.find(r => r.platform === platform && r.status === "PUBLISHED")?.n || 0),
    failed: Number(failures.find(r => r.platform === platform)?.n || 0),
  }));
}

export type Suggestion = { lead_number: string; company: string; chance: number; base: number; reasons: string[]; service: string };

/**
 * Uncontacted prospects ranked by how similar leads have answered. Each dimension's
 * shrunk lift is applied in part (square root), so no one segment dominates, and only
 * segments with enough data move a lead at all. With too little data this returns the
 * ranking score order unchanged.
 */
export async function suggestions(list: Contact[], limit = 15): Promise<Suggestion[]> {
  const db = database();
  const overall = list.length ? list.filter(c => c.outcome.replied).length / list.length : 0;
  const tables = new Map<Dimension, Map<string, Segment>>();
  for (const { id } of DIMENSIONS) tables.set(id, new Map(segments(list, id).filter(s => s.enough).map(s => [s.value, s])));
  const contacted = new Set((await db.all("SELECT DISTINCT lead_number FROM send_log WHERE status = 'sent'")).map(r => str((r as Row).lead_number)));
  const blocked = new Set((await db.all("SELECT value FROM do_not_contact")).map(r => str((r as Row).value).toLowerCase()));
  const rows = (await db.all(`SELECT p.lead_number, p.company, p.category, p.address, p.email, p.domain, p.data_source, p.discovery_job_id,
      s.score, s.top_service, r.decision
    FROM prospect_scores s JOIN prospects p ON p.lead_number = s.lead_number LEFT JOIN reviews r ON r.lead_number = s.lead_number
    WHERE COALESCE(r.decision, 'PENDING') <> 'REJECTED'`)) as Row[];
  const evidence = new Map<string, string>();
  for (const row of (await db.all("SELECT lead_number, service, evidence FROM opportunities ORDER BY fit DESC")) as Row[]) {
    const key = `${row.lead_number}|${row.service}`;
    if (!evidence.has(key)) { try { evidence.set(key, str((JSON.parse(str(row.evidence)) as { signal?: string }[])[0]?.signal) || "none"); } catch { evidence.set(key, "none"); } }
  }
  const out: Suggestion[] = [];
  for (const row of rows) {
    const lead = str(row.lead_number);
    if (contacted.has(lead) || blocked.has(str(row.email).toLowerCase()) || (row.domain && blocked.has(str(row.domain).toLowerCase()))) continue;
    const service = str(row.top_service) || "unknown";
    const values: Record<Dimension, string> = {
      service, category: str(row.category).trim() || "unknown", place: placeOf(str(row.address)), score_band: scoreBand(row.score as number),
      evidence: evidence.get(`${lead}|${service}`) || "none", language: "de", source: str(row.data_source) || (row.discovery_job_id ? "discovery" : "pipeline"),
    };
    let factor = 1;
    const reasons: string[] = [];
    for (const { id, label } of DIMENSIONS) {
      if (id === "language") continue; // not known before the email is written
      const segment = tables.get(id)?.get(values[id]);
      if (!segment || overall === 0) continue;
      factor *= Math.sqrt(segment.lift);
      if (segment.lift >= 1.2) reasons.push(`${label}: ${values[id]} replies more often`);
      if (segment.lift <= 0.8) reasons.push(`${label}: ${values[id]} replies less often`);
    }
    const base = Number(row.score) || 0;
    out.push({ lead_number: lead, company: str(row.company), service, base, reasons,
      chance: overall > 0 ? Math.min(0.95, overall * factor) : 0 });
  }
  return out.sort((a, b) => b.chance - a.chance || b.base - a.base).slice(0, limit);
}

export async function report(chosen?: Mode) {
  const mode = chosen || await activeMode();
  const list = await contacts(mode);
  const replied = list.filter(c => c.outcome.replied).length;
  return {
    mode, min_sample: minSample(), learning: list.length >= minSample(),
    totals: { contacted: list.length, replied, interested: list.filter(c => c.outcome.interested).length,
      opted_out: list.filter(c => c.outcome.optedOut).length, bounced: list.filter(c => c.outcome.bounced).length,
      reply_rate: list.length ? replied / list.length : 0 },
    funnel: await funnel(list),
    segments: Object.fromEntries(DIMENSIONS.map(({ id }) => [id, segments(list, id)])),
    lessons: lessons(list), by_step: byStep(list), timing: timing(list), weekly: weekly(list),
    suggestions: await suggestions(list), social: (await social()),
  };
}
