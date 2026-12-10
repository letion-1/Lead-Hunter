// Connect or disconnect a social platform. The person signs in on the platform's own page.
import { adminOnly, isAdmin, isLocalWrite, localOnly, readJsonObject } from "../../../lib/local-request";
import { isPlatform } from "../../../lib/social-copy";
import { disconnect, pollDevice, startSignIn } from "../../../lib/social-publish";

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  if (!isAdmin()) return adminOnly();
  const body = await readJsonObject(request, 4000);
  if (!body || !isPlatform(body.platform)) return Response.json({ error: "Invalid platform" }, { status: 400 });
  try {
    if (body.action === "start") return Response.json(await startSignIn(body.platform, new URL(request.url).origin));
    if (body.action === "poll" && body.platform === "youtube" && typeof body.device_code === "string" && body.device_code.length < 2000) {
      return Response.json({ result: await pollDevice(body.device_code) });
    }
    if (body.action === "disconnect") { (await disconnect(body.platform)); return Response.json({ ok: true }); }
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Sign-in failed" }, { status: 502 });
  }
}
