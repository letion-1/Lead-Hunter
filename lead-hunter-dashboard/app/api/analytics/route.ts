// Analytics and conversion learning. Read-only.
import { isLocalRequest, localOnly } from "../../lib/local-request";
import { report } from "../../analytics";

export async function GET(request: Request) {
  if (!isLocalRequest(request)) return localOnly();
  const mode = new URL(request.url).searchParams.get("mode");
  return Response.json(report(mode === "live" || mode === "test" ? mode : undefined), { headers: { "Cache-Control": "no-store" } });
}
