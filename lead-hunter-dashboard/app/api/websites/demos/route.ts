// Websites service, Phase 2: make, preview, approve, unpublish and delete demo websites.
// Nothing here sends an email or contacts the business.
import { currentTenant } from "../../../lib/tenant";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../../lib/local-request";
import { agencyName, approveDemo, buildDemo, contentHash, deleteDemo, demoFor, demoStatuses, liveContent, unpublishDemo } from "../../../lib/demo-site";
import { renderDemo } from "../../../lib/demo-render";
import { setting } from "../../../lib/settings";
import { bookingLink } from "../../../lib/website-email";

export const maxDuration = 60;
const LEAD = /^[A-Za-z0-9-]{1,40}$/;
const noStore = { "Cache-Control": "no-store" };

/** ?preview=<lead>: the draft as the owner would see it, for the signed-in person only. Without it: which leads have a demo. */
export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const lead = new URL(request.url).searchParams.get("preview");
  if (lead === null) {
    try { return Response.json({ demos: await demoStatuses() }, { headers: noStore }); }
    catch (error) { console.error("Demo list failed", error); return Response.json({ error: "Could not load the demo websites." }, { status: 500 }); }
  }
  if (!LEAD.test(lead)) return Response.json({ error: "Choose a business." }, { status: 400 });
  const demo = await demoFor(lead);
  if (!demo) return new Response("No demo yet.", { status: 404 });
  return new Response(renderDemo(await liveContent(demo.content, demo.slug, undefined, { lead: demo.lead_number }), { language: demo.language, agency: await agencyName(), preview: demo.status !== "APPROVED",
    owner: { action: "#", booking: bookingLink(setting("BOOKING_URL")), disabled: true } }), {
    headers: { "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex", ...noStore } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 2000);
  const lead = String(body?.lead ?? "");
  if (!body || !LEAD.test(lead)) return Response.json({ error: "Choose a business." }, { status: 400 });
  try {
    const summary = async () => {
      const demo = await demoFor(lead);
      return demo ? { slug: demo.slug, status: demo.status, source: demo.source, hash: contentHash(demo.content), views: demo.views,
        workspace: currentTenant()?.slug || "default", headline: demo.content.headline } : null;
    };
    if (body.action === "build") { await buildDemo(lead, String(body.note ?? ""), fetch, { newPhoto: body.newPhoto === true }); return Response.json({ demo: await summary() }, { headers: noStore }); }
    if (body.action === "approve") { await approveDemo(lead, String(body.hash ?? "")); return Response.json({ demo: await summary() }, { headers: noStore }); }
    if (body.action === "unpublish") { await unpublishDemo(lead); return Response.json({ demo: await summary() }, { headers: noStore }); }
    if (body.action === "delete") { await deleteDemo(lead); return Response.json({ demo: null }, { headers: noStore }); }
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return Response.json({ error: (error instanceof Error ? error.message : "Something went wrong.").slice(0, 300) }, { status: 409 });
  }
}
