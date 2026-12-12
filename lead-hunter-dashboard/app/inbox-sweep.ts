// One pass over the inbox: record new replies, opt-outs and bounces from Outlook, then
// write drafts for follow-ups that have come due. Nothing is approved or sent here.
// Runs when someone opens Replies & pipeline (at most every 15 minutes, or on demand),
// and every 30 minutes on the PC worker while it is running.
import { readStored, writeStored } from "./lib/files";
import { canReadMail, readToken } from "./lib/outlook";
import { draftDueFollowUps } from "./follow-up-store";
import { checkReplies } from "./reply-store";

type Fetch = typeof fetch;
export type SweepResult = {
  at: string; checked: number; found: number; opt_outs: number; bounces: number; drafted: number; error: string;
  ok_at?: string; // the last check that read the inbox without an error
};
const FILE = "inbox/last-check.json";

export async function lastSweep(): Promise<SweepResult | null> {
  try { return JSON.parse(await readStored(FILE) || "null") as SweepResult | null; } catch { return null; }
}

export async function sweepInbox(post: Fetch = fetch): Promise<SweepResult> {
  const result: SweepResult = { at: new Date().toISOString(), checked: 0, found: 0, opt_outs: 0, bounces: 0, drafted: 0, error: "" };
  const previous = await lastSweep();
  result.ok_at = previous?.ok_at || "";
  if (readToken() && canReadMail()) {
    try {
      // Two days of overlap, so nothing that arrived while a check ran is skipped (repeats are ignored).
      const after = result.ok_at ? new Date(Date.parse(result.ok_at) - 2 * 86_400_000).toISOString() : "";
      const checked = await checkReplies(post, after);
      result.ok_at = result.at;
      result.checked = checked.checked;
      result.found = checked.found.length;
      result.opt_outs = checked.found.filter(r => r.kind === "opt_out").length;
      result.bounces = checked.found.filter(r => r.kind === "bounce").length;
    } catch (error) {
      result.error = error instanceof Error ? error.message : "Reading the inbox failed.";
    }
  } else {
    result.error = readToken() ? "Outlook was connected before reading mail was allowed. Disconnect and connect it again on Connections."
      : "Outlook is not connected, so replies cannot be read yet.";
  }
  // Replies first, so nobody who answered gets a follow-up draft.
  result.drafted = await draftDueFollowUps();
  await writeStored(FILE, JSON.stringify(result));
  return result;
}

/** Sweep only when the last one is older than `minutes`. */
export async function sweepIfStale(minutes = 15, post: Fetch = fetch): Promise<SweepResult | null> {
  const last = await lastSweep();
  if (last && Date.now() - new Date(last.at).getTime() < minutes * 60_000) return null;
  return sweepInbox(post);
}
