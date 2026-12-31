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
export type Brand = { logo?: string; color?: string; logo_tone?: "light" | "dark"; logo_opaque?: boolean; logo_source?: string };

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
  // A backslash or quote means it was read out of a script (escaped), not a real address.
  if (!value || /^(data|javascript|blob):/i.test(value) || /[\\"]/.test(value)) return "";
  try {
    const url = new URL(value, base);
    // http is fine: a copy is stored and served from the demo itself (many small sites have no https).
    if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) return "";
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
/** The address an <img> really shows: lazy-loading sites put a placeholder in src and the image in data-*. */
function realSrc(tag: string, base: URL): string {
  const srcset = (name: string) => attr(tag, name).split(",").map(part => part.trim().split(/\s+/)[0]).filter(Boolean).pop() || "";
  for (const raw of [attr(tag, "data-lazy-src"), attr(tag, "data-src"), attr(tag, "data-original"), attr(tag, "data-lazy"), attr(tag, "src"), srcset("data-lazy-srcset"), srcset("data-srcset"), srcset("srcset")]) {
    const url = imageUrl(raw, base);
    if (url) return url;
  }
  return "";
}

/**
 * Every likely logo on the page, best first: <img>s that call themselves a logo or sit in the link to
 * the home page, then an inline <svg> logo (returned as its markup), then the phone touch icon.
 * Scripts and styles are left out first: big page builders put 200 KB of CSS before the header.
 */
export function logoCandidates(html: string, base: URL): string[] {
  const head = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, " ").replace(/<!--[\s\S]*?-->/g, " ").slice(0, 300_000);
  const tags = (name: string) => head.match(new RegExp(`<${name}\\b[^>]*>`, "gi")) || [];
  const found: string[] = [];
  const add = (url: string) => { if (url && !builderIcon(url) && !found.includes(url)) found.push(url); };
  // The first <img> inside a link to the home page in the header is the logo on most sites, also
  // when nothing calls it a logo; its name or class may also say brand, site title or company name.
  const name = base.hostname.replace(/^www\./, "").split(".")[0].toLowerCase();
  const home = (href: string) => { try { return new URL(href, base).hostname.replace(/^www\./, "") === base.hostname.replace(/^www\./, "") && /^\/?(index\.\w+)?$/.test(new URL(href, base).pathname); } catch { return false; } };
  const homeImgs = new Set<string>();
  const homeSvgs: string[] = [];
  for (const link of head.match(/<a\b[^>]*>[\s\S]{0,4000}?<\/a>/gi) || []) {
    if (!home(attr(link.match(/<a\b[^>]*>/i)?.[0] || "", "href"))) continue;
    const img = link.match(/<img\b[^>]*>/i)?.[0];
    if (img) homeImgs.add(img);
    const svg = link.match(/<svg\b[\s\S]*?<\/svg>/i)?.[0];
    if (svg && svg.length > 200 && svg.length < 200_000) homeSvgs.push(svg);
  }
  for (const tag of tags("img")) {
    const src = realSrc(tag, base);
    const raw = `${attr(tag, "src")} ${attr(tag, "data-src")} ${attr(tag, "data-lazy-src")} ${attr(tag, "srcset")}`;
    const where = (() => { try { const u = new URL(src); return u.hostname === base.hostname ? u.pathname : u.toString(); } catch { return src; } })();
    const hint = `${where} ${raw.replace(/https?:\/\/[^/\s]+/gi, "")} ${attr(tag, "alt")} ${attr(tag, "class")} ${attr(tag, "id")}${homeImgs.has(tag) ? " logo" : ""}${/brand|site-?title|custom-logo|navbar-brand/i.test(attr(tag, "class")) ? " logo" : ""}${name.length > 3 && (() => { try { return new URL(src).pathname.toLowerCase().includes(name); } catch { return false; } })() ? " logo" : ""}`;
    if (!/logo/i.test(hint) || /\b(wix|squarespace|godaddy|weebly|wordpress|powered by)\b/i.test(attr(tag, "alt"))) continue;
    // Badges real estate sites carry next to their own logo: REALTOR®, Equal Housing, MLS, the brokerage's mark.
    if (/realtor|equal.?housing|\bmls\b|keller.?williams|\bkw[-_ ]|re.?max|coldwell|century.?21|exp.?realty|sotheby|berkshire|compass|bbb|zillow|trulia|houzz|hia\b|master.?builders/i.test(hint)) continue;
    add(src);
    if (found.length >= 4) break;
  }
  for (const svg of homeSvgs.slice(0, 1)) found.push(svg);
  for (const tag of tags("link")) if (/apple-touch-icon/i.test(attr(tag, "rel"))) { add(imageUrl(attr(tag, "href"), base)); break; }
  return found;
}

export function brandFromHtml(html: string, base: URL): Brand {
  const head = html.slice(0, 600_000);
  const tags = (name: string) => head.match(new RegExp(`<${name}\\b[^>]*>`, "gi")) || [];
  const logo = logoCandidates(html, base).find(c => !c.startsWith("<")) || "";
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
  const found = await logoImage(address, get, decode);
  return found === null || found === "unknown" ? found : { tone: found.tone, opaque: found.opaque };
}

type LogoImage = { tone: "light" | "dark"; opaque: boolean; data: Buffer; type: string };
/** The logo's bytes and look (public addresses only); null when it can't be seen, "unknown" when it can't be read here. */
const TYPE_BY_EXT: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", svg: "image/svg+xml", gif: "image/gif" };

/** What the bytes are, from the server's type or else the file itself (many servers send SVG as text/xml). */
function imageType(header: string, data: Buffer, address: string): string {
  const said = header.split(";")[0].trim().toLowerCase();
  if (Object.values(TYPE_BY_EXT).includes(said)) return said;
  if (said === "image/jpg") return "image/jpeg";
  const start = data.subarray(0, 300).toString("latin1");
  if (start.startsWith("\x89PNG")) return "image/png";
  if (start.startsWith("\xff\xd8")) return "image/jpeg";
  if (start.startsWith("RIFF") && start.slice(8, 12) === "WEBP") return "image/webp";
  if (start.startsWith("GIF8")) return "image/gif";
  if (/<svg\b/i.test(data.subarray(0, 4000).toString("utf8"))) return "image/svg+xml";
  return TYPE_BY_EXT[(address.match(/\.(png|jpe?g|webp|svg|gif)(\?|$)/i)?.[1] || "").toLowerCase()] && /^image\//.test(said) ? TYPE_BY_EXT[address.match(/\.(png|jpe?g|webp|svg|gif)(\?|$)/i)![1].toLowerCase()] : "";
}

/** How a logo's own bytes look (an inline <svg> logo comes as its markup). */
export async function judgeLogo(data: Buffer, type: string, decode: Decode = sharpDecode): Promise<LogoImage | null | "unknown"> {
  if (data.length < 60 || data.length > 5 * 1024 * 1024 || !type) return null;
  const pixels = await decode(data);
  if (!pixels) return "unknown";
  const tone = logoTone(pixels);
  return tone ? { tone, opaque: logoOpaque(pixels), data, type } : null;
}

export async function logoImage(address: string, get: Fetch = fetch, decode: Decode = sharpDecode, page?: string): Promise<LogoImage | null | "unknown"> {
  if (builderIcon(address)) return null;
  try {
    let url = await publicUrl(address);
    for (let hop = 0; hop < 3; hop++) {
      // Like a browser showing their page: some sites refuse images to other sites or to unknown programs.
      const response = await get(url, { redirect: "manual", signal: AbortSignal.timeout(10000), headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36 LeadHunter/1.0",
        Accept: "image/avif,image/webp,image/png,image/svg+xml,image/*;q=0.8,*/*;q=0.5", ...(page ? { Referer: page } : {}) } });
      if (response.status >= 300 && response.status < 400 && response.headers.get("location")) { url = await publicUrl(new URL(String(response.headers.get("location")), url).toString()); continue; }
      if (!response.ok || /text\/html/i.test(String(response.headers.get("content-type")))) return null;
      const data = Buffer.from(await response.arrayBuffer());
      return judgeLogo(data, imageType(String(response.headers.get("content-type") || ""), data, url.toString()), decode);
    }
    return null;
  } catch {
    return null;
  }
}

/** Where a stored copy of the logo is served from, given its bytes and type ("" when it can't be kept). */
export type StoreLogo = (data: Buffer, type: string) => Promise<string>;

/**
 * Reads the business's homepage (public addresses only) for its logo and colour. Never throws.
 * A site without working https is read over http. With `store`, the logo is kept as a copy that
 * the demo serves itself, so it shows even when their site is http only or blocks other sites.
 */
export async function siteBrand(website: string, get: Fetch = fetch, decode?: Decode, store?: StoreLogo): Promise<Brand> {
  if (!website) return {};
  try {
    let page = await getPage(website, get).catch(() => null);
    if (!page && !/^http:\/\//i.test(website)) page = await getPage(`http://${website.replace(/^https?:\/\//i, "")}`, get).catch(() => null);
    const brand: Brand = page ? brandFromHtml(page.html, page.url) : {};
    delete brand.logo;
    // Try each likely logo in turn (the first may be a tiny or broken copy); keep the first that shows.
    for (const candidate of page ? logoCandidates(page.html, page.url) : []) {
      let found: LogoImage | null | "unknown";
      if (candidate.startsWith("<")) {
        const svg = candidate.includes("xmlns") ? candidate : candidate.replace(/<svg\b/i, '<svg xmlns="http://www.w3.org/2000/svg"');
        found = await judgeLogo(Buffer.from(svg), "image/svg+xml", decode || sharpDecode);
        if (found === "unknown") found = null; // markup we can't check: never shown blind
      } else {
        found = await logoImage(candidate, get, decode, page!.url.toString());
        if (!found && /^https:/i.test(candidate) && page!.url.protocol === "http:") found = await logoImage(candidate.replace(/^https:/i, "http:"), get, decode, page!.url.toString());
      }
      if (!found) continue;
      if (found === "unknown") {
        if (/^https:/i.test(candidate)) { brand.logo = candidate; break; } // shown as is; the page falls back to the letter if it breaks
        continue;
      }
      const kept = store ? await store(found.data, found.type).catch(() => "") : "";
      const shown = kept || (/^https:/i.test(candidate) ? candidate : "");
      if (!shown) continue; // an http logo can't be shown on the demo's https page without a copy
      Object.assign(brand, { logo: shown, logo_tone: found.tone, logo_opaque: found.opaque, ...(kept && !candidate.startsWith("<") ? { logo_source: candidate } : {}) });
      break;
    }
    if (!brand.logo) { delete brand.logo_tone; delete brand.logo_opaque; }
    return brand;
  } catch {
    return {};
  }
}
