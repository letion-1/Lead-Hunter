// Serving a file with HTTP byte ranges, which Safari needs to play a video.

/** Local mode: the bytes, with byte ranges (Safari only plays videos served that way). */
export function rangeResponse(data: Buffer, type: string, range: string | null): Response {
  const headers: Record<string, string> = { "Content-Type": type, "Accept-Ranges": "bytes", "Cache-Control": "public, max-age=3600", "X-Robots-Tag": "noindex", "X-Content-Type-Options": "nosniff" };
  const match = range && /^bytes=(\d*)-(\d*)$/.exec(range.trim());
  if (!match || (!match[1] && !match[2])) return new Response(new Uint8Array(data), { headers: { ...headers, "Content-Length": String(data.length) } });
  let start = match[1] ? Number(match[1]) : Math.max(0, data.length - Number(match[2]));
  let end = match[1] && match[2] ? Math.min(Number(match[2]), data.length - 1) : data.length - 1;
  if (start >= data.length || start > end) return new Response(null, { status: 416, headers: { ...headers, "Content-Range": `bytes */${data.length}` } });
  start = Math.max(0, start); end = Math.max(start, end);
  return new Response(new Uint8Array(data.subarray(start, end + 1)), { status: 206,
    headers: { ...headers, "Content-Range": `bytes ${start}-${end}/${data.length}`, "Content-Length": String(end - start + 1) } });
}
