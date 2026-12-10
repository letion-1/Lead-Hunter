// The platform's sign-in page sends the browser back here with a code.
import { isLocalRequest, localOnly } from "../../../../lib/local-request";
import { isPlatform } from "../../../../lib/social-copy";
import { finishSignIn } from "../../../../lib/social-publish";

export async function GET(request: Request, context: { params: Promise<{ platform: string }> }) {
  if (!(await isLocalRequest(request))) return localOnly();
  const { platform } = await context.params;
  const url = new URL(request.url);
  const back = (message: string) => Response.redirect(`${url.origin}/social?connected=${encodeURIComponent(message)}`, 303);
  if (!isPlatform(platform)) return back("Unknown platform.");
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  if (!code || !state) return back(url.searchParams.get("error_description") || url.searchParams.get("error") || "Sign-in was cancelled.");
  try {
    await finishSignIn(platform, code.slice(0, 2000), state.slice(0, 200));
    return back("ok");
  } catch (error) {
    return back(error instanceof Error ? error.message : "Sign-in failed.");
  }
}
