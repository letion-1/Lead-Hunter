// Replies & pipeline: every emailed prospect with its pipeline stage and follow-up state,
// every reply next to the email it answers, and the inbox check.
import { database, reviewerName } from "../../lib/db";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { canReadMail, readToken } from "../../lib/outlook";
import { allDeals, effectiveStage, isDealStage, setDeal } from "../../deal-store";
import { followUpDays, pipeline, readFollowUp } from "../../follow-up-store";
import { deleteReplies, replies } from "../../reply-store";
import { sendMode } from "../../send-store";
import { lastSweep, sweepIfStale, sweepInbox } from "../../inbox-sweep";

export const maxDuration = 120;
const LEAD_ID = /^(?:[0-9]{1,5}|imp-[a-f0-9]{24})$/;

type Sent = { lead_number: string; step: number; subject: string; created_at: string; to_email: string; mode: string };

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const db = database();
  const prospects = await db.all<{ lead_number: string; company: string; phone: string; website: string }>(
    `SELECT DISTINCT p.lead_number, p.company, p.phone, p.website FROM send_log s JOIN prospects p ON p.lead_number = s.lead_number
     WHERE s.step = 0 AND s.status = 'sent'`);
  const deals = await allDeals();
  const sends = await db.all<Sent>("SELECT lead_number, step, subject, created_at, to_email, mode FROM send_log WHERE status = 'sent' ORDER BY created_at");
  const firstBodies = new Map((await db.all<{ lead_number: string; body: string }>("SELECT lead_number, body FROM proposals"))
    .map(row => [row.lead_number, row.body]));
  const followBodies = new Map((await db.all<{ lead_number: string; step: number; body: string }>("SELECT lead_number, step, body FROM follow_ups"))
    .map(row => [`${row.lead_number}:${Number(row.step)}`, row.body]));

  const rows = [];
  for (const p of prospects) {
    const state = await pipeline(p.lead_number);
    if (state.stage === "not_contacted") continue;
    const deal = deals.get(p.lead_number);
    const draft = state.next_step ? await readFollowUp(p.lead_number, state.next_step) : null;
    const mine = sends.filter(s => s.lead_number === p.lead_number);
    rows.push({
      lead_number: p.lead_number, company: p.company, phone: p.phone, website: p.website,
      email: state.first?.to_email || "", first_sent_at: state.first?.created_at || "", test: state.first?.mode === "test",
      last_sent_at: mine.at(-1)?.created_at || "", emails_sent: new Set(mine.map(s => s.step)).size,
      stage: effectiveStage(deal, state.replies, ["opted_out", "bounced"].includes(state.stage)), manual: Boolean(deal), note: deal?.note || "",
      follow_stage: state.stage, next_step: state.next_step, due_at: state.due_at,
      draft: draft ? draft.status : "", replies: state.replies.filter(r => r.kind !== "auto_reply").length,
      last_reply_at: state.replies[0]?.received_at || "",
    });
  }

  const companies = new Map(prospects.map(p => [p.lead_number, p.company]));
  const inbox = (await replies()).filter(r => companies.has(r.lead_number)).slice(0, 200).map(r => {
    // The email this answers: our latest one sent before the reply arrived.
    const before = sends.filter(s => s.lead_number === r.lead_number && s.created_at <= r.received_at);
    const sent = before.at(-1) || sends.find(s => s.lead_number === r.lead_number);
    const body = sent ? (Number(sent.step) === 0 ? firstBodies.get(r.lead_number) : followBodies.get(`${r.lead_number}:${Number(sent.step)}`)) : "";
    return { ...r, company: companies.get(r.lead_number) || "",
      original: sent ? { subject: sent.subject, sent_at: sent.created_at, step: Number(sent.step), body: body || "" } : null };
  });

  return Response.json({
    rows, replies: inbox, last_check: await lastSweep(), days: followUpDays(), mode: sendMode(),
    outlook: { connected: Boolean(readToken()), canReadMail: canReadMail(), account: readToken()?.account || "" },
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 20000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
  try {
    if (body.action === "check") return Response.json({ result: await sweepInbox() });
    if (body.action === "auto") return Response.json({ result: await sweepIfStale(15) });
    if (body.action === "delete_replies") {
      const ids = Array.isArray(body.ids) ? body.ids.map(Number) : [];
      if (!ids.length || ids.length > 500 || ids.some(id => !Number.isInteger(id) || id < 1)) {
        return Response.json({ error: "Pick between 1 and 500 replies." }, { status: 400 });
      }
      return Response.json({ ok: true, deleted: await deleteReplies(ids, reviewerName()) });
    }
    if (body.action === "set_stage") {
      const lead = body.lead_number;
      if (typeof lead !== "string" || !LEAD_ID.test(lead)) return Response.json({ error: "Invalid lead" }, { status: 400 });
      if (body.stage !== "" && !isDealStage(body.stage)) return Response.json({ error: "Invalid stage" }, { status: 400 });
      const note = typeof body.note === "string" ? body.note : "";
      await setDeal(lead, body.stage as Parameters<typeof setDeal>[1], note);
      return Response.json({ ok: true });
    }
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    console.error("Pipeline request failed", error);
    return Response.json({ error: error instanceof Error ? error.message : "Request failed" }, { status: 502 });
  }
}
