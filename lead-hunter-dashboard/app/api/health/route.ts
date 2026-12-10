// For load balancers and uptime checks. Says nothing about any workspace's data.
import { controlDb } from "../../lib/control";

export async function GET() {
  try {
    await (await controlDb()).get("SELECT 1");
    return Response.json({ ok: true, mode: process.env.LEAD_HUNTER_MODE === "hosted" ? "hosted" : "local" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
