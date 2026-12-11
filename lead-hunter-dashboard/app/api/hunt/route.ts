// The Ask box: plan a client search from a plain question, start it, follow it, stop it.
// Planning only reads the business profile and asks the AI. Starting queues searches and
// website research. Nothing here sends an email or contacts anyone.
import { readProfile } from "../../lib/business-profile";
import { isActive, planHunt, readHunt, startHunt, stopHunt } from "../../lib/hunt";
import { lastWorkerSeen, usesWorker } from "../../lib/jobs";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { setting } from "../../lib/settings";

export const maxDuration = 60;
const noStore = { "Cache-Control": "no-store" };

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  try {
    const [hunt, profile] = await Promise.all([readHunt(), readProfile()]);
    return Response.json({ hunt, active: isActive(hunt), aiConfigured: Boolean(setting("OPENROUTER_API_KEY")),
      profileReady: Boolean(profile.summary || profile.focus_service), worker: usesWorker(), workerSeen: usesWorker() ? await lastWorkerSeen() : "" },
    { headers: noStore });
  } catch (error) {
    console.error("Hunt status failed", error);
    return Response.json({ error: "Could not read the client search." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 8000);
  if (!body) return Response.json({ error: "Invalid request" }, { status: 400 });
  try {
    if (body.action === "plan") {
      const question = String(body.question ?? "").replace(/\s+/g, " ").trim();
      if (question.length < 3 || question.length > 400) return Response.json({ error: "Type your question (up to 400 characters)." }, { status: 400 });
      return Response.json({ plan: await planHunt(question) }, { headers: noStore });
    }
    if (body.action === "start") return Response.json({ hunt: await startHunt(body.plan) }, { status: 202, headers: noStore });
    if (body.action === "stop") return Response.json({ hunt: await stopHunt() }, { headers: noStore });
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Something went wrong.";
    return Response.json({ error: message.slice(0, 300) }, { status: 409 });
  }
}
