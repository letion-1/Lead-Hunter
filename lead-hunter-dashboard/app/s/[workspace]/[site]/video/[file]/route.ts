// The hero video of a demo website and its still: /s/<workspace>/<demo>/video/<id>.mp4 or .jpg.
// Served only when that demo really uses the video. Hosted, the browser is sent straight to
// storage (a short-lived signed link), so the video's bytes never pass through the dashboard.
import { tenantFor, workspaceBySlug } from "../../../../../lib/control";
import { demoVideoFile } from "../../../../../lib/demo-site";
import { mediaType, readMedia, signedMediaUrl } from "../../../../../lib/files";
import { rangeResponse } from "../../../../../lib/range";
import { runAs } from "../../../../../lib/tenant";

const missing = () => new Response("Not found", { status: 404, headers: { "X-Robots-Tag": "noindex" } });

export async function GET(request: Request, context: { params: Promise<{ workspace: string; site: string; file: string }> }) {
  const { workspace, site, file } = await context.params;
  try {
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(workspace)) return missing();
    const found = await workspaceBySlug(workspace);
    if (!found) return missing();
    return await runAs(tenantFor(found, null, "viewer"), async () => {
      const rel = await demoVideoFile(site, file);
      if (!rel) return missing();
      const signed = await signedMediaUrl(rel, 6 * 3600);
      if (signed) return new Response(null, { status: 302, headers: { Location: signed, "Cache-Control": "private, max-age=1800", "X-Robots-Tag": "noindex" } });
      const data = await readMedia(rel);
      return data ? rangeResponse(data, mediaType(rel), request.headers.get("range")) : missing();
    });
  } catch (error) {
    console.error("Demo video failed", error);
    return missing();
  }
}
