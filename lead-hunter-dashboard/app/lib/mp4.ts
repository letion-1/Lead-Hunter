// Length and picture size of an MP4 or MOV, read from its own header. The online dashboard
// has no ffmpeg, and a price must not depend on what the browser says about a file.

export type VideoInfo = { seconds: number; width: number; height: number };

/** The boxes between two positions: their type and where their content starts and ends. */
function* boxes(data: Buffer, from: number, to: number): Generator<{ type: string; start: number; end: number }> {
  let at = from;
  while (at + 8 <= to) {
    let size = data.readUInt32BE(at);
    let head = 8;
    if (size === 1) {
      if (at + 16 > to) return;
      size = Number(data.readBigUInt64BE(at + 8));
      head = 16;
    } else if (size === 0) size = to - at;
    if (size < head || at + size > to) return;
    yield { type: data.toString("latin1", at + 4, at + 8), start: at + head, end: at + size };
    at += size;
  }
}
const find = (data: Buffer, type: string, from: number, to: number) => [...boxes(data, from, to)].filter(b => b.type === type);

/** Null when this is not an MP4 or MOV with a picture. */
export function videoInfo(data: Buffer): VideoInfo | null {
  if (data.length < 16 || data.toString("latin1", 4, 8) !== "ftyp") return null;
  const moov = find(data, "moov", 0, data.length)[0];
  const mvhd = moov && find(data, "mvhd", moov.start, moov.end)[0];
  if (!moov || !mvhd || mvhd.end - mvhd.start < 32) return null;
  const long = data[mvhd.start] === 1;
  const scale = data.readUInt32BE(mvhd.start + (long ? 20 : 12));
  const length = long ? Number(data.readBigUInt64BE(mvhd.start + 24)) : data.readUInt32BE(mvhd.start + 16);
  let width = 0, height = 0;
  for (const trak of find(data, "trak", moov.start, moov.end)) {
    const tkhd = find(data, "tkhd", trak.start, trak.end)[0];
    if (!tkhd || tkhd.end - tkhd.start < 80) continue;
    // Width and height are the last two numbers, 16.16 fixed point. Sound tracks have 0 x 0.
    const w = Math.round(data.readUInt32BE(tkhd.end - 8) / 65536), h = Math.round(data.readUInt32BE(tkhd.end - 4) / 65536);
    // Phones save upright videos lying down, with a quarter turn in the matrix just before.
    const turned = data.readInt32BE(tkhd.end - 44) === 0 && data.readInt32BE(tkhd.end - 40) !== 0;
    if (w * h > width * height) { width = turned ? h : w; height = turned ? w : h; }
  }
  const seconds = scale > 0 ? length / scale : 0;
  return seconds > 0 && width > 0 && height > 0 ? { seconds, width, height } : null;
}
