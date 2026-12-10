// "My business": read, analyze the website with the AI, save. Owners and admins edit it.
import { analyzeWebsite, readProfile, saveProfile } from "../../lib/business-profile";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { setting } from "../../lib/settings";
import { hasRole } from "../../lib/tenant";

export const maxDuration = 120;

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  return Response.json({ profile: await readProfile(), aiConfigured: Boolean(setting("OPENROUTER_API_KEY")), canEdit: hasRole("admin") },
    { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  if (!hasRole("admin")) return Response.json({ error: "Only owners and admins can change the business profile." }, { status: 403 });
  const body = await readJsonObject(request, 20_000);
  if (!body) return Response.json({ error: "Invalid request" }, { status: 400 });
  try {
    if (body.action === "analyze") {
      if (typeof body.website !== "string" || !body.website.trim()) return Response.json({ error: "Enter your website address." }, { status: 400 });
      // A draft for the person to check: it is saved only when they click Save.
      return Response.json({ profile: await analyzeWebsite(body.website.trim()) });
    }
    if (body.action === "save") return Response.json({ profile: await saveProfile(body.profile) });
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Something went wrong." }, { status: 400 });
  }
}
