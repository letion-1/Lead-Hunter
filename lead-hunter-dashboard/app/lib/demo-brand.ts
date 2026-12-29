// The business's own look, read from its current website: its logo and its brand colour.
// A demo that already carries the owner's logo and colour feels like *their* site, not a template.
// Only what is safe to show: https images (never data: or scripts) and a colour that works as a
// button colour. Anything unclear is left out and the trade's own look is used instead.
import { getPage, publicUrl } from "./business-profile";

type Fetch = typeof fetch;

/** logo_tone: whether the logo itself is light (needs a dark backing) or dark (a white backing). */
export type Brand = { logo?: string; color?: string; logo_tone?: "light" | "dark" };

const attr = (tag: string, name: string) => tag.match(new RegExp(`\\b${name}\\s*=\\s*("([^"]*)"|'([^']*)'|([^\\s>]+))`, "i"))?.slice(2).find(v => v !== undefined) || "";

/** An absolute https address for an image on the page, or "". */
function imageUrl(raw: string, base: URL): string {
  const value = raw.trim().replace(/&amp;/g, "&");
  if (!value || /^(data|javascript|blob):/i.test(value)) return "";
  try {
    const url = new URL(value, base);
    if (url.protocol === "http:" && url.hostname === base.hostname) url.protocol = "https:";
    if (url.protocol !== "https:" || url.username || url.password) return "";
    if (!/\.(png|jpe?g|webp|svg|gif)(\?|$)/i.test(url.pathname + url.search) && !/logo|brand|icon/i.test(url.pathname)) return "";
    return url.toString();
  } catch {
    return "";
  }
}

/** #rgb or #rrggbb (also rgb(r, g, b)) as #rrggbb, or "". */
export function hexColor(raw: string): string {
  const value = raw.trim().toLowerCase();
  const short = value.match(/^#([0-9a-f])([0-9a-f])([0-9a-f])$/);
  if (short) return `#${short[1]}${short[1]}${short[2]}${short[2]}${short[3]}${short[3]}`;
  if (/^#[0-9a-f]{6}$/.test(value)) return value;
  const rgb = value.match(/^rgba?\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})/);
  if (rgb) return `#${rgb.slice(1, 4).map(n => Math.min(255, Number(n)).toString(16).padStart(2, "0")).join("")}`;
  return "";
}

const channels = (hex: string) => [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255);
/** Relative luminance (0 black, 1 white). */
export function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map(c => c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
const saturation = (hex: string) => { const c = channels(hex); const max = Math.max(...c), min = Math.min(...c); return max === 0 ? 0 : (max - min) / max; };

/** A colour that can carry a button: not near white, black or grey. */
export const usableAccent = (hex: string) => Boolean(hex) && luminance(hex) > 0.03 && luminance(hex) < 0.62 && saturation(hex) > 0.3;

/** Text colour on top of the accent: white unless the accent is light. */
export const inkOn = (hex: string) => luminance(hex) > 0.4 ? "#111318" : "#ffffff";

/** The logo and brand colour a page shows. Pure: easy to test. */
export function brandFromHtml(html: string, base: URL): Brand {
  const head = html.slice(0, 200_000);
  const tags = (name: string) => head.match(new RegExp(`<${name}\\b[^>]*>`, "gi")) || [];
  // Logo: an <img> that calls itself a logo (by file name, alt, class or id), first one wins (usually the header).
  let logo = "";
  for (const tag of tags("img")) {
    const hint = `${attr(tag, "src")} ${attr(tag, "alt")} ${attr(tag, "class")} ${attr(tag, "id")}`;
    if (!/logo/i.test(hint)) continue;
    logo = imageUrl(attr(tag, "src") || attr(tag, "data-src"), base);
    if (logo) break;
  }
  // Else the touch icon a site gives phones: a square logo at a good size.
  if (!logo) for (const tag of tags("link")) {
    if (/apple-touch-icon/i.test(attr(tag, "rel"))) { logo = imageUrl(attr(tag, "href"), base); if (logo) break; }
  }
  let color = "";
  for (const tag of tags("meta")) {
    if (/^(theme-color|msapplication-tilecolor)$/i.test(attr(tag, "name"))) {
      const hex = hexColor(attr(tag, "content"));
      if (usableAccent(hex)) { color = hex; break; }
    }
  }
  return { ...(logo ? { logo } : {}), ...(color ? { color } : {}) };
}

/**
 * How the visible part of a logo reads, from its pixels: "light" or "dark", or null when there is
 * nothing to see (blank, a single flat colour, a 1-pixel tracker). Pixels are [r, g, b, a] bytes.
 */
export function logoTone(pixels: Uint8Array | Buffer): "light" | "dark" | null {
  const lum: number[] = [];
  for (let i = 0; i + 3 < pixels.length; i += 4) {
    if (pixels[i + 3] < 128) continue;
    lum.push((0.2126 * pixels[i] + 0.7152 * pixels[i + 1] + 0.0722 * pixels[i + 2]) / 255);
  }
  const total = pixels.length / 4;
  if (lum.length < Math.max(12, total * 0.02)) return null;
  const mean = lum.reduce((a, b) => a + b, 0) / lum.length;
  const spread = Math.sqrt(lum.reduce((a, b) => a + (b - mean) ** 2, 0) / lum.length);
  // A solid block of one colour with nothing see-through is a box, not a logo.
  if (spread < 0.04 && lum.length > total * 0.9) return null;
  return mean > 0.62 ? "light" : "dark";
}

type Decode = (data: Buffer) => Promise<Uint8Array | null>;
/** Small RGBA sample of an image, with sharp when the server has it; null when it can't be read. */
const sharpDecode: Decode = async data => {
  try {
    const sharp = (await import("sharp")).default;
    return await sharp(data, { limitInputPixels: 25_000_000 }).ensureAlpha().resize(96, 96, { fit: "inside" }).raw().toBuffer();
  } catch {
    return null;
  }
};

/** Downloads the logo (public addresses only) and checks that it can really be seen. */
export async function checkLogo(address: string, get: Fetch = fetch, decode: Decode = sharpDecode): Promise<"light" | "dark" | null | "unknown"> {
  try {
    let url = await publicUrl(address);
    for (let hop = 0; hop < 3; hop++) {
      const response = await get(url, { redirect: "manual", signal: AbortSignal.timeout(10000), headers: { "User-Agent": "LeadHunter/1.0 (demo logo)", Accept: "image/*" } });
      if (response.status >= 300 && response.status < 400 && response.headers.get("location")) { url = await publicUrl(new URL(String(response.headers.get("location")), url).toString()); continue; }
      if (!response.ok || !/^image\//.test(String(response.headers.get("content-type")))) return null;
      const data = Buffer.from(await response.arrayBuffer());
      if (data.length < 60 || data.length > 5 * 1024 * 1024) return null;
      const pixels = await decode(data);
      return pixels ? logoTone(pixels) : "unknown";
    }
    return null;
  } catch {
    return null;
  }
}

/** Reads the business's homepage (public addresses only) for its logo and colour. Never throws. */
export async function siteBrand(website: string, get: Fetch = fetch, decode?: Decode): Promise<Brand> {
  if (!website) return {};
  try {
    const page = await getPage(website, get);
    const brand = page ? brandFromHtml(page.html, page.url) : {};
    if (brand.logo) {
      // Only keep a logo that loads and can be seen; otherwise the page shows the letter badge.
      const tone = await checkLogo(brand.logo, get, decode);
      if (!tone) delete brand.logo;
      else if (tone !== "unknown") brand.logo_tone = tone;
    }
    return brand;
  } catch {
    return {};
  }
}
