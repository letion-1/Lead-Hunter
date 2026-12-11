// Microsoft's sign-in page sends the browser back here with a code (browser sign-in).
import { isAdmin, isLocalRequest, localOnly } from "../../../../lib/local-request";
import { finishBrowserSignIn } from "../../../../lib/outlook";

// A company's Microsoft 365 admin approving Lead Hunter for their whole company lands here
// too (see adminConsentUrl). They may have no Lead Hunter account, so this answer needs no
// session and shows nothing from any workspace.
function adminConsentPage(url: URL): Response {
  const ok = url.searchParams.get("admin_consent")?.toLowerCase() === "true";
  const text = ok
    ? "Done. Your company has approved Lead Hunter. Your team can now go to Lead Hunter > Connections and click Connect Outlook."
    : `Lead Hunter was not approved: ${(url.searchParams.get("error_description") || url.searchParams.get("error") || "the approval was cancelled.").split("\r\n")[0].slice(0, 300)}`;
  const safe = text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
  return new Response(`<!doctype html><meta charset="utf-8"><title>Lead Hunter</title><body style="font-family:system-ui;max-width:36rem;margin:4rem auto;padding:0 1rem;line-height:1.5"><h1>Lead Hunter</h1><p>${safe}</p></body>`,
    { status: ok ? 200 : 400, headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
}

export async function GET(request: Request) {
  const url = new URL(request.url);
  if (url.searchParams.get("state") === "admin_consent" || url.searchParams.has("admin_consent")) return adminConsentPage(url);
  if (!(await isLocalRequest(request))) return localOnly();
  const back = (key: "outlook" | "outlook_error", message: string) =>
    Response.redirect(`${url.origin}/connections?${key}=${encodeURIComponent(message.slice(0, 300))}`, 303);
  // Connecting accounts is for owners and admins, as on the Connections page.
  if (!isAdmin()) return back("outlook_error", "Only owners and admins can connect Outlook.");
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  if (!code || !state) {
    return back("outlook_error", (url.searchParams.get("error_description") || url.searchParams.get("error") || "The sign-in was cancelled.").split("\r\n")[0]);
  }
  try {
    return back("outlook", await finishBrowserSignIn(code.slice(0, 4000), state.slice(0, 200)) || "your account");
  } catch (error) {
    return back("outlook_error", error instanceof Error ? error.message : "Sign-in failed.");
  }
}
