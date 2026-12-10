// Server-rendered pages read data directly, so they resolve the workspace themselves.
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { resolveTenant } from "./local-request";
import { loadSettings } from "./settings";
import { beginRequest, enterTenant } from "./tenant";

/** Make the visitor's workspace current, or send them to sign in. */
export async function requirePageTenant(): Promise<void> {
  // Synchronously first, so the calling page's async context holds the slot.
  beginRequest();
  const [cookieStore, headerStore] = await Promise.all([cookies(), headers()]);
  const request = new Request("http://internal/", { headers: {
    cookie: cookieStore.toString(), host: headerStore.get("host") || "" } });
  const tenant = await resolveTenant(request);
  if (!tenant) redirect(process.env.LEAD_HUNTER_MODE === "hosted" ? "/login" : "/login?local=1");
  enterTenant(tenant);
  await loadSettings();
}
