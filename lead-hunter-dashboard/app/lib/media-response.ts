// Sends a picture, video or sound to the page. Safari on iPhone only plays a video when the
// server answers its requests for parts of the file ("byte ranges"), so every media route uses this.
export function mediaResponse(request: Request, data: Buffer, headers: Record<string, string>): Response {
  const all = { ...headers, "Accept-Ranges": "bytes" };
  const range = /^bytes=(\d*)-(\d*)$/.exec(request.headers.get("range") || "");
  if (range && (range[1] || range[2])) {
    const start = range[1] ? Number(range[1]) : Math.max(0, data.length - Number(range[2]));
    const end = range[1] && range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1;
    if (start > end || start >= data.length) return new Response(null, { status: 416, headers: { "Content-Range": `bytes */${data.length}` } });
    return new Response(new Uint8Array(data.subarray(start, end + 1)), { status: 206, headers: { ...all, "Content-Range": `bytes ${start}-${end}/${data.length}` } });
  }
  return new Response(new Uint8Array(data), { headers: all });
}
