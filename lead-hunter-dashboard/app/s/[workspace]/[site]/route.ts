// The public link of an approved demo website: /s/<workspace>/<demo>. No sign-in: this is
// the page a business owner opens from an email. Drafts and changed demos are not shown.
import { tenantFor, workspaceBySlug } from "../../../lib/control";
import { agencyName, demoBySlug, contentHash, liveContent, publicDemo } from "../../../lib/demo-site";
import { renderDemo } from "../../../lib/demo-render";
import { loadSettings, setting } from "../../../lib/settings";
import { bookingLink } from "../../../lib/website-email";
import { publicOrigin, saveDemoRequest } from "../../../website-outreach";
import { runAs } from "../../../lib/tenant";

const NOT_FOUND = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Not found</title></head>
<body style="font:16px/1.6 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;color:#333"><p>This page is not available.</p></body></html>`;
const html = (body: string, status = 200) => new Response(body, { status, headers: {
  "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store",
  "Referrer-Policy": "strict-origin-when-cross-origin", "X-Content-Type-Options": "nosniff",
} });

const RESULTS = new Set(["sent", "invalid", "busy"]);

/** Runs `fn` inside the workspace named in the link, or answers "not found". */
async function inWorkspace(context: { params: Promise<{ workspace: string; site: string }> },
  fn: (site: string, workspace: string) => Promise<Response>): Promise<Response> {
  const { workspace, site } = await context.params;
  try {
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(workspace)) return html(NOT_FOUND, 404);
    const found = await workspaceBySlug(workspace);
    if (!found) return html(NOT_FOUND, 404);
    return await runAs(tenantFor(found, null, "viewer"), async () => {
      await loadSettings();
      return fn(site, workspace);
    });
  } catch (error) {
    console.error("Demo site failed", error);
    return html(NOT_FOUND, 404);
  }
}

export async function GET(request: Request, context: { params: Promise<{ workspace: string; site: string }> }) {
  return inWorkspace(context, async (site, workspace) => {
    const result = new URL(request.url).searchParams.get("r") || "";
    const demo = await publicDemo(site, !RESULTS.has(result));
    if (!demo) return html(NOT_FOUND, 404);
    return html(renderDemo(await liveContent(demo.content, demo.slug, undefined, { lead: demo.lead_number }), { language: demo.language, agency: await agencyName(), owner: {
      action: `/s/${workspace}/${demo.slug}`, booking: bookingLink(setting("BOOKING_URL")),
      result: RESULTS.has(result) ? result as "sent" | "invalid" | "busy" : undefined,
    } }));
  });
}

/** "Make this website mine": the owner's answer from the form on the published demo. */
export async function POST(request: Request, context: { params: Promise<{ workspace: string; site: string }> }) {
  return inWorkspace(context, async (site, workspace) => {
    const demo = await demoBySlug(site);
    if (!demo || demo.status !== "APPROVED" || demo.approved_hash !== contentHash(demo.content)) return html(NOT_FOUND, 404);
    const type = request.headers.get("content-type") || "";
    const length = Number(request.headers.get("content-length") || 0);
    if (!/application\/x-www-form-urlencoded|multipart\/form-data/.test(type) || length > 20000) return html(NOT_FOUND, 400);
    let form: Record<string, unknown> = {};
    try { form = Object.fromEntries((await request.formData()).entries()); } catch { return html(NOT_FOUND, 400); }
    const visitor = (request.headers.get("x-forwarded-for") || "").split(",")[0].trim() || request.headers.get("x-real-ip") || "unknown";
    const outcome = await saveDemoRequest(demo, form, visitor, { origin: publicOrigin(request) });
    const result = outcome.ok ? "sent" : outcome.error;
    // Back to the page (a normal link), so a reload does not send the form twice.
    return new Response(null, { status: 303, headers: { Location: `/s/${workspace}/${demo.slug}?r=${result}#mine`, "Cache-Control": "no-store" } });
  });
}
