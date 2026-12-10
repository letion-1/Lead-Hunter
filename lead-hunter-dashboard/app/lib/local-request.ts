// Lead Hunter has no authentication yet, so every API route only serves the local
// development server, and only same-origin requests from localhost.
// Writes additionally require the x-intrigue-local header, which a cross-site form
// cannot set without a CORS preflight.

export function isLocalRequest(request: Request): boolean {
  if (process.env.NODE_ENV !== "development") return false;
  const host = request.headers.get("host") || "";
  const hostname = host.replace(/:\d+$/, "");
  if (!["localhost", "127.0.0.1", "[::1]"].includes(hostname)) return false;
  const origin = request.headers.get("origin");
  try {
    return !origin || new URL(origin).host === host;
  } catch {
    return false;
  }
}

export function isLocalWrite(request: Request): boolean {
  return isLocalRequest(request) && request.headers.get("x-intrigue-local") === "1";
}

export const localOnly = () => Response.json({ error: "Local development only" }, { status: 403 });

/** Parse a small JSON object body, or return null. */
export async function readJsonObject(request: Request, maxLength: number): Promise<Record<string, unknown> | null> {
  const raw = await request.text();
  if (raw.length > maxLength) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed as Record<string, unknown> : null;
  } catch {
    return null;
  }
}
