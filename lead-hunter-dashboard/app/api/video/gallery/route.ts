// The studio gallery: list past generations, put one into a shot, or delete one. All free.
import { allProjects, deleteGeneration, putInShot } from "../../../video-store";
import { keepGenerations, listAssets } from "../../../video-gallery";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../../lib/local-request";

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const params = new URL(request.url).searchParams;
  const offset = Number(params.get("offset")) || 0;
  // Videos made before the gallery existed are added the first time it is opened.
  if (!offset) await keepGenerations(await allProjects());
  return Response.json(await listAssets({ kind: params.get("kind") || "", search: (params.get("search") || "").slice(0, 200), offset }), { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 4000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
  try {
    if (body.action === "use") {
      const outcome = await putInShot(Number(body.asset), Number(body.project), String(body.shot || ""));
      return "error" in outcome ? Response.json({ error: outcome.error }, { status: outcome.code }) : Response.json({ note: outcome.note });
    }
    if (body.action === "delete") {
      const outcome = await deleteGeneration(Number(body.asset));
      return outcome.error ? Response.json({ error: outcome.error }, { status: outcome.code }) : Response.json({ note: "Deleted." });
    }
    return Response.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    console.error("Studio gallery request failed", error);
    return Response.json({ error: error instanceof Error ? error.message : "Request failed" }, { status: 500 });
  }
}
