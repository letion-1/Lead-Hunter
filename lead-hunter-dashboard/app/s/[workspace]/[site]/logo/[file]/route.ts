// The business's own logo, kept with its demo website: /s/<workspace>/<demo>/logo/<file>.
// A copy, so it shows even when their site is http only or blocks other sites from showing it.
import { tenantFor, workspaceBySlug } from "../../../../../lib/control";
import { demoLogo } from "../../../../../lib/demo-site";
import { mediaType } from "../../../../../lib/files";
import { runAs } from "../../../../../lib/tenant";

export async function GET(_request: Request, context: { params: Promise<{ workspace: string; site: string; file: string }> }) {
  const { workspace, site, file } = await context.params;
  const missing = () => new Response("Not found", { status: 404, headers: { "X-Robots-Tag": "noindex" } });
  try {
    if (!/^[a-z0-9][a-z0-9-]{1,39}$/.test(workspace)) return missing();
    const found = await workspaceBySlug(workspace);
    if (!found) return missing();
    const data = await runAs(tenantFor(found, null, "viewer"), () => demoLogo(site, file));
    if (!data) return missing();
    return new Response(new Uint8Array(data), { headers: {
      "Content-Type": file.endsWith(".svg") ? "image/svg+xml" : mediaType(file), "Cache-Control": "public, max-age=31536000, immutable",
      // An SVG is only ever an image here: nothing in it runs, even when opened on its own.
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff",
    } });
  } catch (error) {
    console.error("Demo logo failed", error);
    return missing();
  }
}
