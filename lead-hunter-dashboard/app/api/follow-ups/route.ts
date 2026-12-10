// Follow-ups and replies for one prospect, the pipeline for all contacted prospects,
// and "Check replies". Every follow-up is approved and sent by a person, one at a time.
import { database, getProspect } from "../../lib/db";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { canReadMail, readToken } from "../../lib/outlook";
import {
  approveFollowUp, createFollowUp, followUpDays, followUpHash, followUpSendBlocker, followUps, pipeline, revokeFollowUp,
  saveFollowUp, sendFollowUp, type Step,
} from "../../follow-up-store";
import { checkReplies, logReply, OUTCOMES, REPLY_KINDS, setOutcome, type ReplyKind, type ReplyOutcome } from "../../reply-store";

const LEAD_ID = /^(?:[0-9]{1,5}|imp-[a-f0-9]{24})$/;
const HASH = /^[a-f0-9]{64}$/;
const isStep = (value: unknown): value is Step => value === 1 || value === 2;

async function detail(lead: string) {
  const state = await pipeline(lead);
  return {
    pipeline: state, days: followUpDays(),
    followUps: await Promise.all((await followUps(lead)).map(async f => ({ ...f, content_hash: followUpHash(f), send_blocker: await followUpSendBlocker(lead, f.step) }))),
    outlook: { connected: Boolean(readToken()), canReadMail: canReadMail() },
  };
}

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const lead = new URL(request.url).searchParams.get("lead");
  if (lead) {
    if (!LEAD_ID.test(lead) || !(await getProspect(lead))) return Response.json({ error: "Prospect not found" }, { status: 404 });
    return Response.json(await detail(lead), { headers: { "Cache-Control": "no-store" } });
  }
  // Every prospect that has had a first email, with its stage.
  const leads = ((await database().all("SELECT DISTINCT s.lead_number, p.company FROM send_log s JOIN prospects p ON p.lead_number = s.lead_number WHERE s.step = 0 AND s.status = 'sent'")) as { lead_number: string; company: string }[]);
  const rows = (await Promise.all(leads.map(async row => {
    const state = await pipeline(row.lead_number);
    return { lead_number: row.lead_number, company: row.company, stage: state.stage, due_at: state.due_at,
      next_step: state.next_step, interested: state.interested, replies: state.replies.length };
  }))).filter(row => row.stage !== "not_contacted");
  return Response.json({ rows, outlook: { connected: Boolean(readToken()), canReadMail: canReadMail() } },
    { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 12000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
  try {
    if (body.action === "check_replies") {
      const result = await checkReplies();
      return Response.json({ checked: result.checked, found: result.found.length,
        opt_outs: result.found.filter(r => r.kind === "opt_out").length, bounces: result.found.filter(r => r.kind === "bounce").length });
    }
    if (body.action === "set_outcome") {
      if (typeof body.id !== "number" || !OUTCOMES.includes(body.outcome as ReplyOutcome)) return Response.json({ error: "Invalid request" }, { status: 400 });
      await setOutcome(body.id, body.outcome as ReplyOutcome);
      return Response.json({ ok: true });
    }
    const lead = body.lead_number;
    if (typeof lead !== "string" || !LEAD_ID.test(lead) || !(await getProspect(lead))) return Response.json({ error: "Invalid lead" }, { status: 400 });
    if (body.action === "log_reply") {
      if (!REPLY_KINDS.includes(body.kind as ReplyKind) || !OUTCOMES.includes((body.outcome ?? "") as ReplyOutcome)) {
        return Response.json({ error: "Invalid reply" }, { status: 400 });
      }
      const address = typeof body.address === "string" ? body.address.slice(0, 254) : "";
      const note = typeof body.note === "string" ? body.note.slice(0, 1000) : "";
      await logReply(lead, body.kind as ReplyKind, (body.outcome ?? "") as ReplyOutcome, note, address);
      return Response.json(await detail(lead));
    }
    if (!isStep(body.step)) return Response.json({ error: "Invalid step" }, { status: 400 });
    const step = body.step;
    let outcome;
    switch (body.action) {
      case "create": outcome = await createFollowUp(lead, step); break;
      case "save":
        if (typeof body.title !== "string" || typeof body.body !== "string") return Response.json({ error: "Invalid draft" }, { status: 400 });
        outcome = await saveFollowUp(lead, step, body.title, body.body); break;
      case "approve":
        if (body.confirm !== true || typeof body.content_hash !== "string" || !HASH.test(body.content_hash)) {
          return Response.json({ error: "Confirm the exact text you approve." }, { status: 400 });
        }
        outcome = await approveFollowUp(lead, step, body.content_hash); break;
      case "revoke": outcome = await revokeFollowUp(lead, step); break;
      case "send": {
        if (body.confirm !== true || typeof body.content_hash !== "string" || !HASH.test(body.content_hash)) {
          return Response.json({ error: "Confirm the exact text you are sending." }, { status: 400 });
        }
        const sent = await sendFollowUp(lead, step, body.content_hash);
        if ("error" in sent) return Response.json({ error: sent.error, ...detail(lead) }, { status: sent.code });
        return Response.json({ entry: sent.entry, ...detail(lead) });
      }
      default: return Response.json({ error: "Unknown action" }, { status: 400 });
    }
    if ("error" in outcome) return Response.json({ error: outcome.error }, { status: outcome.code });
    return Response.json(await detail(lead));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Request failed";
    console.error("Follow-up request failed", error);
    return Response.json({ error: message }, { status: 502 });
  }
}
