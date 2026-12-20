// The public link of an approved proposal or invoice: /p/<workspace>/<token>. No sign-in:
// the customer opens it from your email. Drafts, changed and voided documents are not shown.
// A proposal has an "Accept" form; accepting moves the deal to Won and drafts the invoice.
import { tenantFor, workspaceBySlug } from "../../../lib/control";
import { agencyName } from "../../../lib/demo-site";
import { loadSettings } from "../../../lib/settings";
import { runAs } from "../../../lib/tenant";
import { acceptProposal, brandLogo, issuerNow, publicDoc } from "../../../client-docs";
import { renderClientDoc } from "../../../lib/client-doc-render";
import { publicOrigin } from "../../../website-outreach";

const NOT_FOUND = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex"><title>Not found</title></head>
<body style="font:16px/1.6 system-ui,sans-serif;display:grid;place-items:center;min-height:100vh;margin:0;color:#333"><p>This page is not available.</p></body></html>`;
const html = (body: string, status = 200) => new Response(body, { status, headers: {
  "Content-Type": "text/html; charset=utf-8", "X-Robots-Tag": "noindex, nofollow", "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer", "X-Content-Type-Options": "nosniff", "X-Frame-Options": "SAMEORIGIN",
} });

type Context = { params: Promise<{ workspace: string; token: string }> };

async function inWorkspace(context: Context, fn: (token: string, workspace: string) => Promise<Response>): Promise<Response> {
  const { workspace, token } = await context.params;
  try {
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(workspace)) return html(NOT_FOUND, 404);
    const found = await workspaceBySlug(workspace);
    if (!found) return html(NOT_FOUND, 404);
    return await runAs(tenantFor(found, null, "viewer"), async () => {
      await loadSettings();
      return fn(token, workspace);
    });
  } catch (error) {
    console.error("Client document failed", error);
    return html(NOT_FOUND, 404);
  }
}

export async function GET(request: Request, context: Context) {
  return inWorkspace(context, async (token, workspace) => {
    const doc = await publicDoc(token);
    if (!doc) return html(NOT_FOUND, 404);
    const result = new URL(request.url).searchParams.get("r");
    const agency = await agencyName();
    return html(renderClientDoc(doc, { logo: await brandLogo(agency), agency, issuer: issuerNow(),
      accept: { action: `/p/${workspace}/${token}`, result: result === "invalid" ? "invalid" : "" } }));
  });
}

/** The owner accepts the proposal. */
export async function POST(request: Request, context: Context) {
  return inWorkspace(context, async (token, workspace) => {
    const doc = await publicDoc(token);
    if (!doc || doc.kind !== "proposal") return html(NOT_FOUND, 404);
    const type = request.headers.get("content-type") || "";
    if (!/application\/x-www-form-urlencoded|multipart\/form-data/.test(type) || Number(request.headers.get("content-length") || 0) > 4000) return html(NOT_FOUND, 400);
    let form: FormData;
    try { form = await request.formData(); } catch { return html(NOT_FOUND, 400); }
    const name = String(form.get("name") || "").trim();
    const back = (r: string) => new Response(null, { status: 303, headers: { Location: `/p/${workspace}/${token}${r ? `?r=${r}` : ""}#accept`, "Cache-Control": "no-store" } });
    if (!name || form.get("agree") !== "1") return back("invalid");
    await acceptProposal(doc, name, { origin: publicOrigin(request) });
    return back("");
  });
}
