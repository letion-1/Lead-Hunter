// The do-not-contact list: list, add an address or domain, remove one.
import { reviewerName } from "../../lib/db";
import { addDoNotContact, listDoNotContact, removeDoNotContact } from "../../lib/do-not-contact";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  return Response.json({ entries: (await listDoNotContact()) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 2000);
  if (!body || typeof body.value !== "string") return Response.json({ error: "Invalid request" }, { status: 400 });
  if (body.action === "add") {
    const reason = typeof body.reason === "string" ? body.reason.trim() : "";
    const lead = typeof body.lead_number === "string" ? body.lead_number.slice(0, 40) : "";
    const entry = await addDoNotContact(body.value, reason, lead, reviewerName());
    if (!entry) return Response.json({ error: "Enter an email address or a domain such as example.de." }, { status: 400 });
    return Response.json({ entry, entries: (await listDoNotContact()) });
  }
  if (body.action === "remove") {
    await removeDoNotContact(body.value);
    return Response.json({ entries: (await listDoNotContact()) });
  }
  return Response.json({ error: "Unknown action" }, { status: 400 });
}
