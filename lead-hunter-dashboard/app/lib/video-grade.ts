// Colour grading for the Editing studio: a look is a handful of numbers. The same function
// colours the live preview on the page and builds the table ffmpeg uses on the worker, so
// what you see is what you get (film grain is the one thing the preview leaves out).
type Rgb = [number, number, number];
export type Grade = {
  /** All from -1 to 1, 0 = unchanged: darker/brighter, flatter/punchier, black and white/colourful, cool/warm. */
  light: number; contrast: number; saturation: number; warmth: number;
  /** A colour laid into the dark and the bright parts: red, green, blue from -1 to 1. */
  shadows: Rgb; highlights: Rgb;
  /** 0 to 1: faded blacks, darker corners, film grain. */
  fade: number; vignette: number; grain: number;
  /** How much of the look is applied, 0 to 1. */
  strength: number;
};
export type Mood = { id: string; name: string; hint: string; grade: Grade };
export type Look = { name: string; why: string; grade: Grade };

export const NEUTRAL: Grade = { light: 0, contrast: 0, saturation: 0, warmth: 0, shadows: [0, 0, 0], highlights: [0, 0, 0], fade: 0, vignette: 0, grain: 0, strength: 1 };
const mood = (id: string, name: string, hint: string, grade: Partial<Grade>): Mood => ({ id, name, hint, grade: { ...NEUTRAL, ...grade } });
export const MOODS: Mood[] = [
  mood("golden", "Golden hour", "Warm, soft evening sun", { light: 0.08, contrast: 0.1, saturation: 0.12, warmth: 0.55, highlights: [0.3, 0.12, -0.2], fade: 0.1 }),
  mood("cinema", "Cinema", "Teal shadows, warm skin", { contrast: 0.3, saturation: 0.05, warmth: 0.1, shadows: [-0.35, 0.05, 0.35], highlights: [0.3, 0.08, -0.25], vignette: 0.35 }),
  mood("night", "Cold night", "Blue, dark and moody", { light: -0.18, contrast: 0.25, saturation: -0.15, warmth: -0.5, shadows: [-0.15, 0, 0.35], vignette: 0.45 }),
  mood("neon", "Neon club", "Purple shadows, loud colors", { contrast: 0.25, saturation: 0.45, shadows: [0.3, -0.25, 0.5], highlights: [0.1, -0.05, 0.15], vignette: 0.25 }),
  mood("vintage", "Old film", "Faded, warm, with grain", { contrast: -0.12, saturation: -0.3, warmth: 0.3, shadows: [0.1, 0.05, 0], highlights: [0.15, 0.1, -0.15], fade: 0.65, grain: 0.5, vignette: 0.3 }),
  mood("street", "Gritty street", "Hard contrast, little color", { light: -0.05, contrast: 0.55, saturation: -0.45, warmth: -0.08, grain: 0.35, vignette: 0.35 }),
  mood("clean", "Bright and clean", "Fresh, for ads and products", { light: 0.22, contrast: 0.12, saturation: 0.15, warmth: 0.03 }),
  mood("mono", "Black and white", "Classic, strong contrast", { contrast: 0.35, saturation: -1, grain: 0.25, vignette: 0.25 }),
];

const clamp = (n: number, low = 0, high = 1) => n < low ? low : n > high ? high : n;
const num = (value: unknown, low: number, high: number, fallback = 0) => { const n = Number(value); return Number.isFinite(n) ? Math.round(clamp(n, low, high) * 1000) / 1000 : fallback; };
/** Only known numbers, within their limits: looks come from the page and from the AI. */
export function cleanGrade(value: unknown): Grade {
  const g = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const rgb = (v: unknown): Rgb => { const a = Array.isArray(v) ? v : []; return [num(a[0], -1, 1), num(a[1], -1, 1), num(a[2], -1, 1)]; };
  return { light: num(g.light, -1, 1), contrast: num(g.contrast, -1, 1), saturation: num(g.saturation, -1, 1), warmth: num(g.warmth, -1, 1),
    shadows: rgb(g.shadows), highlights: rgb(g.highlights), fade: num(g.fade, 0, 1), vignette: num(g.vignette, 0, 1), grain: num(g.grain, 0, 1), strength: num(g.strength ?? 1, 0, 1, 1) };
}

/** Light, contrast and faded blacks: the same for red, green and blue. */
function tone(g: Grade, v: number): number {
  let out = Math.pow(v, Math.pow(2, -g.light));
  // An S curve for more contrast keeps black black and white white; less contrast pulls towards the middle.
  out = g.contrast >= 0 ? out + g.contrast * 0.8 * (out * out * (3 - 2 * out) - out) : 0.5 + (out - 0.5) * (1 + g.contrast * 0.6);
  return g.fade * 0.14 + out * (1 - g.fade * 0.17);
}
/** Warmth, colour and the tints. `r`, `g`, `b` have been through tone(). */
function tint(grade: Grade, r: number, g: number, b: number, out: Rgb): void {
  r *= 1 + 0.16 * grade.warmth; b *= 1 - 0.2 * grade.warmth;
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const dark = 0.22 * (1 - luma) * (1 - luma) * Math.min(1, luma * 5 + 0.25), bright = 0.22 * luma * luma;
  const s = 1 + grade.saturation;
  out[0] = clamp(luma + (r - luma) * s + grade.shadows[0] * dark + grade.highlights[0] * bright);
  out[1] = clamp(luma + (g - luma) * s + grade.shadows[1] * dark + grade.highlights[1] * bright);
  out[2] = clamp(luma + (b - luma) * s + grade.shadows[2] * dark + grade.highlights[2] * bright);
}

/** The look as a .cube table for ffmpeg's lut3d. */
export function cube(grade: Grade, size = 33): string {
  const rows = [`LUT_3D_SIZE ${size}`];
  const out: Rgb = [0, 0, 0];
  const k = grade.strength;
  const at = Array.from({ length: size }, (_, n) => n / (size - 1));
  const toned = at.map(v => tone(grade, v));
  for (let b = 0; b < size; b++) for (let g = 0; g < size; g++) for (let r = 0; r < size; r++) {
    tint(grade, toned[r], toned[g], toned[b], out);
    rows.push([at[r], at[g], at[b]].map((v, n) => (v + (out[n] - v) * k).toFixed(5)).join(" "));
  }
  return `${rows.join("\n")}\n`;
}

/** The corners get this much of a quarter turn in ffmpeg's vignette filter. */
export const vignetteAngle = (grade: Grade) => grade.vignette * grade.strength * Math.PI / 5;

/** Colours a picture's pixels in place (RGBA, as a canvas gives them). Keep the returned function while the look stays the same. */
export function painter(grade: Grade, width: number, height: number): (pixels: Uint8ClampedArray) => void {
  const toned = Float32Array.from({ length: 256 }, (_, n) => tone(grade, n / 255));
  const k = grade.strength;
  const angle = vignetteAngle(grade);
  const corners = angle > 0.001 ? new Float32Array(width * height) : null;
  if (corners) {
    const x0 = width / 2, y0 = height / 2, far = Math.hypot(x0, y0);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) corners[y * width + x] = Math.cos(angle * Math.hypot(x - x0, y - y0) / far) ** 4;
  }
  const out: Rgb = [0, 0, 0];
  return pixels => {
    for (let i = 0, n = 0; i < pixels.length; i += 4, n++) {
      const r = pixels[i], g = pixels[i + 1], b = pixels[i + 2];
      tint(grade, toned[r], toned[g], toned[b], out);
      const shade = corners ? corners[n] : 1;
      pixels[i] = (r + (out[0] * 255 - r) * k) * shade;
      pixels[i + 1] = (g + (out[1] * 255 - g) * k) * shade;
      pixels[i + 2] = (b + (out[2] * 255 - b) * k) * shade;
    }
  };
}
