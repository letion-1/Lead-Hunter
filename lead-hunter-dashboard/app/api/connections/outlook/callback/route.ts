// Microsoft's sign-in page sends the browser back here with a code (browser sign-in).
import { isAdmin, isLocalRequest, localOnly } from "../../../../lib/local-request";
import { finishBrowserSignIn } from "../../../../lib/outlook";

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const url = new URL(request.url);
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
