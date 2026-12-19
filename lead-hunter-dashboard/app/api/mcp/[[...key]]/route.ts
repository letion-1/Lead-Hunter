// Lead Hunter Video studio as an MCP connector for Claude and Codex (see
// app/lib/studio-connector.ts). The key comes from Settings > Video studio > Connector key:
//   Codex:  url = https://<your site>/api/mcp, with "Authorization: Bearer <key>"
//   Claude: Settings > Connectors > Add custom connector, url = https://<your site>/api/mcp/<key>
import { enterByKey, handle } from "../../../lib/studio-connector";

export const maxDuration = 300;
const MAX_BODY = 80 * 1024 * 1024;

function keyOf(request: Request, path: string[] | undefined): string {
  const bearer = /^Bearer\s+(.+)$/i.exec(request.headers.get("authorization") || "");
  return (bearer?.[1] || path?.[0] || "").trim();
}

const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(request: Request, context: { params: Promise<{ key?: string[] }> }) {
  const { key } = await context.params;
  if (!(await enterByKey(keyOf(request, key))))
    return json({ jsonrpc: "2.0", id: null, error: { code: -32001, message: "Wrong or missing connector key. Set it in Lead Hunter Settings > Video studio." } }, 401);
  if (Number(request.headers.get("content-length") || 0) > MAX_BODY) return json({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Request too large" } }, 413);
  let body: unknown;
  try { body = await request.json(); } catch { return json({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }, 400); }
  if (Array.isArray(body)) {
    const replies = (await Promise.all(body.map(m => handle(m)))).filter(Boolean);
    return replies.length ? json(replies) : new Response(null, { status: 202 });
  }
  const answer = await handle((body || {}) as Parameters<typeof handle>[0]);
  return answer ? json(answer) : new Response(null, { status: 202 });
}

// No server-sent event stream: this server only answers requests.
export function GET() {
  return new Response("Use POST (MCP streamable HTTP).", { status: 405, headers: { Allow: "POST" } });
}
export function DELETE() {
  return new Response(null, { status: 405, headers: { Allow: "POST" } });
}
