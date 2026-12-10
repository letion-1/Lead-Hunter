// For load balancers and uptime checks. Says nothing about any workspace's data.
import { controlDb } from "../../lib/control";

export async function GET() {
  try {
    controlDb().prepare("SELECT 1").get();
    return Response.json({ ok: true, mode: process.env.LEAD_HUNTER_MODE === "hosted" ? "hosted" : "local" }, { headers: { "Cache-Control": "no-store" } });
  } catch {
    return Response.json({ ok: false }, { status: 503 });
  }
}
