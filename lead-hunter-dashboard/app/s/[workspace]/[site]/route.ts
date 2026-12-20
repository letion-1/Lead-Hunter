// The public link of an approved demo website: /s/<workspace>/<demo>. No sign-in: this is
// the page a business owner opens from an email. Drafts and changed demos are not shown.
import { tenantFor, workspaceBySlug } from "../../../lib/control";
import { agencyName, publicDemo } from "../../../lib/demo-site";
import { renderDemo } from "../../../lib/demo-render";
import { loadSettings } from "../../../lib/settings";
import { runAs } from "../../../lib/tenant";

const NOT_FOUND = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Not found</title></head>
<body style="font:16px/1.6 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;color:#333"><p>This page is not available.</p></body></html>`;
const html = (body: string, status = 200) => new Response(body, { status, headers: {
  "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store",
  "Referrer-Policy": "strict-origin-when-cross-origin", "X-Content-Type-Options": "nosniff",
} });

export async function GET(_request: Request, context: { params: Promise<{ workspace: string; site: string }> }) {
  const { workspace, site } = await context.params;
  try {
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(workspace)) return html(NOT_FOUND, 404);
    const found = await workspaceBySlug(workspace);
    if (!found) return html(NOT_FOUND, 404);
    return await runAs(tenantFor(found, null, "viewer"), async () => {
      await loadSettings();
      const demo = await publicDemo(site);
      if (!demo) return html(NOT_FOUND, 404);
      return html(renderDemo(demo.content, { language: demo.language, agency: await agencyName() }));
    });
  } catch (error) {
    console.error("Demo site failed", error);
    return html(NOT_FOUND, 404);
  }
}
