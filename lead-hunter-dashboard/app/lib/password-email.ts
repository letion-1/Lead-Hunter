// The "Forgot password" email. It goes only to the account's own address, from the Outlook
// mailbox connected in one of that person's workspaces, and only because they asked for it.
import { audit, startPasswordReset, tenantFor, workspacesOf } from "./control";
import { readToken, sendMail } from "./outlook";
import { loadSettings } from "./settings";
import { runAs } from "./tenant";

/** Where links in the email point. Never taken from the visitor's request when the server knows its address. */
export function siteOrigin(request: Request): string {
  const vercel = process.env.VERCEL_PROJECT_PRODUCTION_URL;
  for (const raw of [process.env.LEAD_HUNTER_PUBLIC_URL, vercel ? `https://${vercel}` : ""]) {
    try { if (raw) return new URL(raw).origin; } catch { /* try the next one */ }
  }
  return new URL(request.url).origin;
}

/** Returns whether an email went out, for the log only: the visitor always gets the same answer. */
export async function emailPasswordLink(email: string, origin: string, send: typeof sendMail = sendMail): Promise<boolean> {
  const reset = await startPasswordReset(email);
  if (!reset) return false;
  const { token, user } = reset;
  const body = [
    `Hi${user.name ? ` ${user.name}` : ""},`, "",
    "Someone asked to set a new password for your Lead Hunter account. If that was you, open this link within 30 minutes:", "",
    `${origin}/login?reset=${token}`, "",
    "The link works once. If it wasn't you, ignore this email: your password stays the same.",
  ].join("\n");
  for (const workspace of (await workspacesOf(user.id)).sort((a, b) => a.id - b.id)) {
    const sent = await runAs(tenantFor(workspace, null, workspace.role), async () => {
      try {
        await loadSettings();
        if (!readToken()) return false;
        await send(user.email, "Set a new Lead Hunter password", body, fetch, false);
        await audit(workspace.id, user.email, "password_link_sent");
        return true;
      } catch (error) {
        console.error(`Password link not sent from ${workspace.slug}:`, error instanceof Error ? error.message : error);
        return false;
      }
    });
    if (sent) return true;
  }
  console.error("Password link not sent: no workspace of this account has a working Outlook connection.");
  return false;
}
