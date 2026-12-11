// Sending one approved draft, and the state the Send panel needs. See send-store.ts
// for every check made before an email leaves.
import { getProspect } from "../../lib/db";
import { usableEmails } from "../../lib/email-quality";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { outlookConfigured, readToken } from "../../lib/outlook";
import { dailyLimit, sendApproved, sendBlocker, sendLog, sendMode, sentAt, sentToday, testRecipient } from "../../send-store";

const LEAD_ID = /^(?:[0-9]{1,5}|imp-[a-f0-9]{24})$/;

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const lead = new URL(request.url).searchParams.get("lead") || "";
  if (!LEAD_ID.test(lead)) return Response.json({ error: "Invalid lead" }, { status: 400 });
  const prospect = await getProspect(lead);
  if (!prospect) return Response.json({ error: "Prospect not found" }, { status: 404 });
  // Suggest the best usable address (not a website-software address the scan picked up).
  const suggested = usableEmails([prospect.email, prospect.emails].filter(Boolean).join("; "), prospect.website)[0] || "";
  const to = new URL(request.url).searchParams.get("to") ?? suggested;
  return Response.json({
    mode: sendMode(), testRecipient: testRecipient(), dailyLimit: dailyLimit(), sentToday: (await sentToday()),
    outlook: { configured: outlookConfigured(), account: readToken()?.account || "" },
    email: suggested, sentAt: (await sentAt(lead)), blocker: (await sendBlocker(lead, to)), log: (await sendLog(lead, 20)),
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 2000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
  const { lead_number: lead, to, content_hash: hash } = body;
  if (typeof lead !== "string" || !LEAD_ID.test(lead)) return Response.json({ error: "Invalid lead" }, { status: 400 });
  // Each send needs the person's explicit confirmation of this one email.
  if (body.confirm !== true || typeof to !== "string" || typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)) {
    return Response.json({ error: "Confirm the recipient and the exact text you are sending." }, { status: 400 });
  }
  try {
    const outcome = await sendApproved(lead, to, hash);
    if ("error" in outcome) return Response.json({ error: outcome.error, entry: outcome.entry }, { status: outcome.code });
    return Response.json({ entry: outcome.entry });
  } catch (error) {
    console.error("Send failed", error);
    return Response.json({ error: "Could not send the email" }, { status: 500 });
  }
}
