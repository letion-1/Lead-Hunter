// "Send selected" on Outreach: queue several approved emails after one confirmation,
// see what is waiting, cancel it, and move the queue on while the page is open.
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../../lib/local-request";
import { cancelQueued, queueSends, queueState, sendNextQueued, SPACING_SECONDS, type QueueItem } from "../../../send-queue";
import { dailyLimit, sendMode, sentToday } from "../../../send-store";

export const maxDuration = 60;
const LEAD_ID = /^(?:[0-9]{1,5}|imp-[a-f0-9]{24})$/;

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  return Response.json({ ...(await queueState()), mode: sendMode(), dailyLimit: dailyLimit(), sentToday: await sentToday(), spacing: SPACING_SECONDS },
    { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 120000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
  try {
    if (body.action === "queue") {
      // One explicit confirmation covers exactly the listed emails, each pinned to the text the person saw.
      const items = Array.isArray(body.items) ? body.items as QueueItem[] : [];
      if (body.confirm !== true || !items.length || items.length > 500 || items.some(item => !item || typeof item !== "object" ||
        typeof item.lead_number !== "string" || !LEAD_ID.test(item.lead_number) || typeof item.to !== "string" ||
        typeof item.content_hash !== "string" || !/^[a-f0-9]{64}$/.test(item.content_hash))) {
        return Response.json({ error: "Confirm the emails and recipients you are sending." }, { status: 400 });
      }
      const result = await queueSends(items);
      // The first one goes straight away.
      await sendNextQueued();
      return Response.json({ ok: true, ...result });
    }
    if (body.action === "process") return Response.json({ ok: true, row: await sendNextQueued() });
    if (body.action === "cancel") {
      const ids = Array.isArray(body.ids) ? body.ids.map(Number).filter(Number.isInteger) : undefined;
      return Response.json({ ok: true, cancelled: await cancelQueued(ids) });
    }
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    console.error("Bulk send failed", error);
    return Response.json({ error: "Could not queue the emails" }, { status: 500 });
  }
}
