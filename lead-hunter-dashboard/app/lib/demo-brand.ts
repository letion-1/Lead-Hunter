// The business's own look, read from its current website: its logo and its brand colour.
// A demo that already carries the owner's logo and colour feels like *their* site, not a template.
// Only what is safe to show: https images (never data: or scripts) and a colour that works as a
// button colour. Anything unclear is left out and the trade's own look is used instead.
import { getPage, publicUrl } from "./business-profile";

type Fetch = typeof fetch;

/**
 * logo_tone: whether the logo itself is light (needs a dark backing) or dark (a white backing).
 * logo_opaque: the logo has its own background (a JPG or a filled box), so it is shown as it is, with no backing.
 */
export type Brand = { logo?: string; color?: string; logo_tone?: "light" | "dark"; logo_opaque?: boolean };

// The website builder's own icon, which a site shows until its owner uploads one (Wix, Squarespace,
// GoDaddy, WordPress…): never the business's logo. Same for a favicon file (tiny, blurry when large).
const BUILDER_HOSTS = /(^|\.)(wix\.com|parastorage\.com|squarespace\.com|godaddy\.com|secureserver\.net|wordpress\.com|wordpress\.org|w\.org|weebly\.com|editmysite\.com|webflow\.com|jimdo\.com|jimdofree\.com|jimcdn\.com|strikingly\.com|duda\.co|multiscreensite\.com|site123\.me|ionos\.com|wsimg\.com\/(?!isteam\/ip))/i;
const BUILDER_FILE = /(wix|squarespace|godaddy|weebly|webflow|wordpress|jimdo|strikingly|site123|ionos|duda)[^/]*\.(png|svg|ico|jpe?g|webp|gif)/i;
/** A builder's default icon or a favicon, not a real logo. */
export function builderIcon(address: string): boolean {
  try {
    const url = new URL(address);
    const where = `${url.hostname}${url.pathname}`;
    if (/\.ico$/i.test(url.pathname) || /\/favicon[^/]*$/i.test(url.pathname)) return true;
    if (/(^|\.)wsimg\.com$/i.test(url.hostname)) return !/\/isteam\/ip\//i.test(url.pathname); // GoDaddy: only uploads under /isteam/ip/ are the owner's
    return BUILDER_HOSTS.test(url.hostname) || BUILDER_FILE.test(where);
  } catch {
    return true;
  }
}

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
    if (!/logo/i.test(hint) || /\b(wix|squarespace|godaddy|weebly|wordpress|powered by)\b/i.test(attr(tag, "alt"))) continue;
    // Badges real estate sites carry next to their own logo: REALTOR®, Equal Housing, MLS, the brokerage's mark.
    if (/realtor|equal.?housing|\bmls\b|keller.?williams|\bkw[-_ ]|re.?max|coldwell|century.?21|exp.?realty|sotheby|berkshire|compass|bbb|zillow|trulia/i.test(hint)) continue;
    logo = imageUrl(attr(tag, "src") || attr(tag, "data-src"), base);
    if (logo && builderIcon(logo)) logo = "";
    if (logo) break;
  }
  // Else the touch icon a site gives phones: a square logo at a good size (not the builder's own icon).
  if (!logo) for (const tag of tags("link")) {
    if (/apple-touch-icon/i.test(attr(tag, "rel"))) { logo = imageUrl(attr(tag, "href"), base); if (logo && builderIcon(logo)) logo = ""; if (logo) break; }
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

/** True when nearly every pixel is solid: the logo brings its own background (a JPG, a filled box). */
export function logoOpaque(pixels: Uint8Array | Buffer): boolean {
  let solid = 0;
  const total = Math.floor(pixels.length / 4);
  for (let i = 3; i < pixels.length; i += 4) if (pixels[i] >= 250) solid++;
  return total > 0 && solid / total > 0.97;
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
  const look = await logoLook(address, get, decode);
  return look === null || look === "unknown" ? look : look.tone;
}

/** How the logo looks: its tone and whether it has its own background; null when it can't be seen. */
export async function logoLook(address: string, get: Fetch = fetch, decode: Decode = sharpDecode): Promise<{ tone: "light" | "dark"; opaque: boolean } | null | "unknown"> {
  if (builderIcon(address)) return null;
  try {
    let url = await publicUrl(address);
    for (let hop = 0; hop < 3; hop++) {
      const response = await get(url, { redirect: "manual", signal: AbortSignal.timeout(10000), headers: { "User-Agent": "LeadHunter/1.0 (demo logo)", Accept: "image/*" } });
      if (response.status >= 300 && response.status < 400 && response.headers.get("location")) { url = await publicUrl(new URL(String(response.headers.get("location")), url).toString()); continue; }
      if (!response.ok || !/^image\//.test(String(response.headers.get("content-type")))) return null;
      const data = Buffer.from(await response.arrayBuffer());
      if (data.length < 60 || data.length > 5 * 1024 * 1024) return null;
      const pixels = await decode(data);
      if (!pixels) return "unknown";
      const tone = logoTone(pixels);
      return tone ? { tone, opaque: logoOpaque(pixels) } : null;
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
      const look = await logoLook(brand.logo, get, decode);
      if (!look) delete brand.logo;
      else if (look !== "unknown") { brand.logo_tone = look.tone; brand.logo_opaque = look.opaque; }
    }
    return brand;
  } catch {
    return {};
  }
}
