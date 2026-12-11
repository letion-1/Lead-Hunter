// The sales pipeline for prospects that were emailed: Contacted, Replied, Interested,
// Call booked, Won, Lost.
//
// The first three follow the emails and replies on their own. A person can set any stage
// by hand (for example after a phone call); that choice wins until they set it back to
// "automatic". From Interested on, follow-ups stop: the conversation is with a person now.
import { database, now, reviewerName } from "./lib/db";

export const DEAL_STAGES = ["contacted", "replied", "interested", "call_booked", "won", "lost"] as const;
export type DealStage = (typeof DEAL_STAGES)[number];
export const DEAL_LABELS: Record<DealStage, string> = {
  contacted: "Contacted", replied: "Replied", interested: "Interested", call_booked: "Call booked", won: "Won", lost: "Lost",
};
export const isDealStage = (value: unknown): value is DealStage =>
  typeof value === "string" && (DEAL_STAGES as readonly string[]).includes(value);

/** Stages that end the follow-up sequence. */
export const STOPS_FOLLOW_UPS: DealStage[] = ["interested", "call_booked", "won", "lost"];

export type Deal = { lead_number: string; stage: DealStage; note: string; actor: string; updated_at: string };

export async function readDeal(leadNumber: string): Promise<Deal | null> {
  const row = await database().get("SELECT * FROM deals WHERE lead_number = ?", [leadNumber]);
  return row ? { ...(row as object) } as Deal : null;
}

export async function allDeals(): Promise<Map<string, Deal>> {
  const rows = await database().all("SELECT * FROM deals");
  return new Map(rows.map(row => [String(row.lead_number), { ...(row as object) } as Deal]));
}

/** Set a stage by hand, or pass "" to let it follow the emails and replies again. */
export async function setDeal(leadNumber: string, stage: DealStage | "", note = ""): Promise<void> {
  if (!stage) {
    await database().run("DELETE FROM deals WHERE lead_number = ?", [leadNumber]);
    return;
  }
  await database().run(`INSERT INTO deals (lead_number, stage, note, actor, updated_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(lead_number) DO UPDATE SET stage = excluded.stage, note = excluded.note, actor = excluded.actor, updated_at = excluded.updated_at`,
  [leadNumber, stage, note.slice(0, 500), reviewerName(), now()]);
}

type ReplyLike = { kind: string; outcome: string };

/** The stage the emails and replies point to, before any manual choice. */
export function derivedStage(replies: ReplyLike[], optedOutOrBounced: boolean): DealStage {
  const real = replies.filter(r => r.kind === "reply");
  if (real.some(r => r.outcome === "interested")) return "interested";
  if (real.some(r => r.outcome === "not_interested") || optedOutOrBounced) return "lost";
  return real.length ? "replied" : "contacted";
}

export function effectiveStage(deal: Deal | null | undefined, replies: ReplyLike[], optedOutOrBounced: boolean): DealStage {
  return deal?.stage || derivedStage(replies, optedOutOrBounced);
}
