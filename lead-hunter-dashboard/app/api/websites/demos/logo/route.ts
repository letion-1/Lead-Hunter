// Your own copy of a business's logo for its demo, for when their site's logo could not be found.
import { isLocalWrite, localOnly } from "../../../../lib/local-request";
import { setDemoLogo } from "../../../../lib/demo-site";

const LEAD = /^[A-Za-z0-9-]{1,40}$/;
const TYPES = ["image/png", "image/jpeg", "image/webp", "image/svg+xml", "image/gif"];

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  try {
    const form = await request.formData();
    const lead = String(form.get("lead") || "");
    const file = form.get("file");
    if (!LEAD.test(lead)) return Response.json({ error: "Choose a business." }, { status: 400 });
    if (!(file instanceof File) || !file.size) return Response.json({ error: "Choose the logo file." }, { status: 400 });
    if (file.size > 3 * 1024 * 1024) return Response.json({ error: "The logo is larger than 3 MB. Use a smaller copy." }, { status: 400 });
    const type = file.type === "image/jpg" ? "image/jpeg" : file.type;
    if (!TYPES.includes(type)) return Response.json({ error: "Use a PNG, SVG, JPG or WebP file." }, { status: 400 });
    const brand = await setDemoLogo(lead, Buffer.from(await file.arrayBuffer()), type);
    return Response.json({ brand }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    return Response.json({ error: (error instanceof Error ? error.message : "Something went wrong.").slice(0, 300) }, { status: 409 });
  }
}
