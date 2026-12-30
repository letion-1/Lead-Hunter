// What the business says about itself on its own website, for the demo's words: its slogan, how it
// describes itself (about, mission), its services and the areas it serves. Read at build time, over
// https and, for sites without it, plain http. Only text that is on their pages; nothing is guessed.
import { getPage } from "./business-profile";

type Fetch = typeof fetch;

const decode = (text: string) => text.replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&#0?39;|&apos;|&rsquo;|&#8217;/g, "'")
  .replace(/&quot;|&ldquo;|&rdquo;|&#822[01];/g, '"').replace(/&ndash;|&mdash;|&#821[12];/g, "-").replace(/&#?\w+;/g, " ");
const clean = (text: string) => decode(text.replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

/** The page without menus, footers, scripts and cookie banners: the words a visitor reads. */
function body(html: string) {
  return html.replace(/<(script|style|noscript|svg|template|iframe|form)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(nav|footer)[\s\S]*?<\/\1>/gi, " ")
    .replace(/<(div|section)[^>]*(cookie|consent|gdpr)[^>]*>[\s\S]*?<\/\1>/gi, " ");
}

const SKIP = /cookie|privacy|datenschutz|impressum|copyright|all rights reserved|javascript|log ?in|sign ?up|subscribe|newsletter|skip to/i;

/** One page as short labelled lines: its title, description, headings and paragraphs, in page order. */
export function pageWords(html: string, max = 2500): string {
  const lines: string[] = [];
  const add = (line: string) => { if (line.length >= 3 && !SKIP.test(line) && !lines.includes(line)) lines.push(line); };
  const title = clean(html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] || "");
  if (title) add(`Title: ${title}`);
  const description = html.match(/<meta[^>]+(?:name|property)=["'](?:og:)?description["'][^>]*content=["']([^"']+)/i)?.[1]
    || html.match(/<meta[^>]+content=["']([^"']+)["'][^>]*(?:name|property)=["'](?:og:)?description/i)?.[1];
  if (description) add(`Description: ${clean(description)}`);
  for (const [, tag, inner] of body(html).matchAll(/<(h[1-4]|p|li|blockquote)\b[^>]*>([\s\S]*?)<\/\1>/gi)) {
    const text = clean(inner);
    if (!text || text.length > 600) continue;
    if (/^h/i.test(tag)) add(`${tag.toLowerCase() === "h1" ? "Main heading" : "Heading"}: ${text}`);
    else if (text.split(" ").length >= 4) add(text);
    if (lines.join("\n").length > max) break;
  }
  return lines.join("\n").slice(0, max);
}

// Pages where a business says who it is and what it does.
const ABOUT = /about|who-we-are|our-story|mission|ueber-uns|uber-uns|über-uns|unternehmen|team|meet/i;
const SERVICES = /services?|leistungen|angebot|what-we-do|buy|sell|selling|buying|property-management|areas?-we-serve|communities/i;

/** Their own words from the home page and up to two pages about them and their services. */
export async function siteWords(website: string, get: Fetch = fetch): Promise<string> {
  if (!website) return "";
  try {
    let home = await getPage(website, get).catch(() => null);
    if (!home && !/^http:\/\//i.test(website)) home = await getPage(`http://${website.replace(/^https?:\/\//i, "")}`, get).catch(() => null);
    if (!home) return "";
    const parts = [`HOME PAGE\n${pageWords(home.html)}`];
    const links = [...home.html.matchAll(/<a\b[^>]*href=["']([^"'#]+)["']/gi)].map(m => { try { return new URL(m[1], home.url); } catch { return null; } })
      .filter((u): u is URL => !!u && u.hostname === home.url.hostname && /^https?:$/.test(u.protocol) && u.pathname.length > 1 && !/\.(pdf|jpe?g|png|webp|gif|zip|docx?)$/i.test(u.pathname));
    const picked: URL[] = [];
    for (const kind of [ABOUT, SERVICES]) {
      const found = links.find(u => kind.test(u.pathname) && !picked.some(p => p.pathname === u.pathname));
      if (found) picked.push(found);
    }
    for (const url of picked) {
      const page = await getPage(url.toString(), get).catch(() => null);
      const words = page ? pageWords(page.html, 1800) : "";
      if (words) parts.push(`${ABOUT.test(url.pathname) ? "ABOUT PAGE" : "SERVICES PAGE"}\n${words}`);
    }
    return parts.join("\n\n").slice(0, 6000);
  } catch {
    return "";
  }
}
