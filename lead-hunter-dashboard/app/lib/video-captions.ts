// The words a Video studio video shows on screen, and when. Used by the page (to show what
// will appear) and by the worker (to burn it in), so both always agree.
export type Caption = { text: string; start: number; end: number };
export const MAX_CAPTION = 400;

const LONG_LINE = 48;
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
/** A typed caption: spaces tidied, line breaks kept (each line is shown on its own). */
export const cleanCaption = (value: unknown) => String(value ?? "").split(/\r?\n/).map(oneLine).filter(Boolean).join("\n").slice(0, MAX_CAPTION).trim();

/** The lyrics quoted in a music video shot's "What happens", e.g. He raps: "On god, on god". */
export function quotedLyrics(beat: string): string {
  const found = [...beat.matchAll(/\b(?:raps?|rapping|sings?|singing|lyrics?|words)\b[^"“”.!?]{0,40}["“]([^"“”]+)(?:["”]|$)/gi)].map(m => oneLine(m[1]));
  const lines = found.flatMap(part => part.split(/(?<=[.!?])\s+/)).flatMap(line => {
    if (line.length <= LONG_LINE) return [line];
    // Break a long line at the comma nearest its middle.
    const commas = [...line.matchAll(/,\s/g)].map(m => m.index + 1);
    if (!commas.length) return [line];
    const at = commas.reduce((best, n) => Math.abs(n - line.length / 2) < Math.abs(best - line.length / 2) ? n : best);
    return [line.slice(0, at), line.slice(at).trim()];
  });
  return cleanCaption(lines.map(line => line.replace(/[.,]+$/, "")).join("\n"));
}

/** What a shot shows on screen: its own caption or, in a music video, the lyrics in its description. */
export const shotCaption = (shot: { caption: string; beat: string }, music: boolean) => cleanCaption(shot.caption) || (music ? quotedLyrics(shot.beat) : "");

/** Show a caption's lines one after the other while its shot plays, longer lines for longer. */
export function timedCaptions(text: string, start: number, end: number): Caption[] {
  const lines = cleanCaption(text).split("\n").filter(Boolean);
  const weights = lines.map(line => line.length + 6);
  const total = weights.reduce((sum, n) => sum + n, 0);
  let at = start;
  return lines.map((line, n) => {
    const from = at;
    at = n === lines.length - 1 ? end : at + (end - start) * weights[n] / total;
    return { text: line, start: from, end: at };
  });
}
