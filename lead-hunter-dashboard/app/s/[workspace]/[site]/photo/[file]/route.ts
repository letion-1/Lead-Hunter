// The AI hero photo of a demo website: /s/<workspace>/<demo>/photo/<file>. Served only when
// that demo really uses the file. File names carry a content hash, so they can be cached.
import { tenantFor, workspaceBySlug } from "../../../../../lib/control";
import { demoPhoto } from "../../../../../lib/demo-site";
import { mediaType } from "../../../../../lib/files";
import { runAs } from "../../../../../lib/tenant";

export async function GET(_request: Request, context: { params: Promise<{ workspace: string; site: string; file: string }> }) {
  const { workspace, site, file } = await context.params;
  const missing = () => new Response("Not found", { status: 404, headers: { "X-Robots-Tag": "noindex" } });
  try {
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(workspace)) return missing();
    const found = await workspaceBySlug(workspace);
    if (!found) return missing();
    const data = await runAs(tenantFor(found, null, "viewer"), () => demoPhoto(site, file));
    if (!data) return missing();
    return new Response(new Uint8Array(data), { headers: {
      "Content-Type": mediaType(file), "Cache-Control": "public, max-age=31536000, immutable", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) {
    console.error("Demo photo failed", error);
    return missing();
  }
}
