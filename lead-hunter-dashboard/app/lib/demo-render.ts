// Turns a demo's content into one complete, self-contained web page (HTML and CSS).
// Every piece of text is escaped; links are only http(s), tel: and mailto:.
import type { DemoContent, Group, Language } from "./demo-site";
import { inkOn, usableAccent } from "./demo-brand";

const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const telOf = (phone: string) => phone.replace(/[^\d+]/g, "");

// One look per trade, in the spirit of the 10k-websites rules: a canvas tinted toward the photo's
// grade (never pure white or black), a display face with character, a quiet body face, a mono for
// small labels, and one accent used rarely. None of the stock "AI website" combinations.
type Look = { bg: string; ink: string; soft: string; accent: string; accentInk: string; dark: string; display: string; displayWeight: number;
  displayCase: "none" | "uppercase"; body: string; mono: string; radius: string; line: "curve" | "blueprint" | "stripe" | "wave" | "pulse" | "arc" };
const LOOKS: Record<Group, Look> = {
  beauty: { bg: "#f6f0ef", ink: "#2b1f26", soft: "#eee2e2", accent: "#a3426f", accentInk: "#fff", dark: "#24171e", display: "Bodoni Moda", displayWeight: 600, displayCase: "none", body: "Jost", mono: "DM Mono", radius: "22px", line: "curve" },
  trades: { bg: "#edf1f5", ink: "#132033", soft: "#dde5ee", accent: "#e9661a", accentInk: "#fff", dark: "#0f1a2a", display: "Archivo", displayWeight: 800, displayCase: "none", body: "Public Sans", mono: "JetBrains Mono", radius: "8px", line: "blueprint" },
  food: { bg: "#f4f1e7", ink: "#1e2a1f", soft: "#e7e3d3", accent: "#c93a2b", accentInk: "#fff", dark: "#1b251c", display: "DM Serif Display", displayWeight: 400, displayCase: "none", body: "Karla", mono: "DM Mono", radius: "16px", line: "wave" },
  health: { bg: "#eff6f5", ink: "#0e2b2f", soft: "#d9ebe9", accent: "#0b857b", accentInk: "#fff", dark: "#0c2427", display: "Manrope", displayWeight: 800, displayCase: "none", body: "Source Sans 3", mono: "IBM Plex Mono", radius: "18px", line: "pulse" },
  auto: { bg: "#ebebed", ink: "#141416", soft: "#dbdbe0", accent: "#d3222c", accentInk: "#fff", dark: "#121214", display: "Oswald", displayWeight: 600, displayCase: "uppercase", body: "Barlow", mono: "JetBrains Mono", radius: "6px", line: "stripe" },
  general: { bg: "#f2f0ea", ink: "#1a2033", soft: "#e4e0d5", accent: "#8a5a2b", accentInk: "#fff", dark: "#161b29", display: "Fraunces", displayWeight: 600, displayCase: "none", body: "Instrument Sans", mono: "IBM Plex Mono", radius: "14px", line: "arc" },
};

/** The signature line that draws itself as you scroll; its shape fits the trade. */
const LINES: Record<Look["line"], string> = {
  curve: "M0 70 C 180 10, 320 130, 520 70 S 860 10, 1040 70 S 1200 110, 1200 70",
  blueprint: "M0 60 H 300 L 330 30 H 620 L 650 90 H 940 L 970 60 H 1200",
  stripe: "M0 90 L 260 90 L 340 30 L 1200 30",
  wave: "M0 60 Q 75 20 150 60 T 300 60 T 450 60 T 600 60 T 750 60 T 900 60 T 1050 60 T 1200 60",
  pulse: "M0 60 H 420 L 460 60 L 490 20 L 530 100 L 560 40 L 590 60 H 1200",
  arc: "M0 100 C 300 100, 400 20, 600 20 S 900 100, 1200 100",
};

const CALLISH = /\b(call|ring|phone|anruf|anrufen|rufen|telefon)/i;
// A button text in the other language ("Jetzt anrufen" on an English page) is replaced by the page's own.
const GERMAN = /[äöüß]|\b(jetzt|anrufen|rufen|anruf|termin|vereinbaren|kontakt|uns|sie|heute)\b/i;
const ENGLISH = /\b(call|now|today|us|book|ring|phone)\b/i;
const inLanguage = (text: string, language: Language) => language === "de" ? !ENGLISH.test(text) || GERMAN.test(text) : !GERMAN.test(text);

const WORDS = {
  de: { services: "Leistungen", about: "Über uns", contact: "Kontakt", why: "Warum {name}", call: "Anrufen", callNow: "Jetzt anrufen", route: "Route planen", write: "E-Mail schreiben",
    reviews: "Google-Bewertungen", address: "Adresse", phone: "Telefon", email: "E-Mail", gallery: "Eindrücke", photos: "Fotos",
    demo: "Entwurf: Diese Website hat {agency} als Vorschlag für {name} gestaltet. Sie ist noch nicht online.", preview: "Vorschau: nur Sie sehen diese Seite, bis Sie sie freigeben.",
    mineLink: "Diese Website übernehmen", mineEyebrow: "Gehört Ihnen {name}?", mineTitle: "Diese Website übernehmen",
    mineText: "Sagen Sie uns kurz, was Sie sich wünschen. Wir melden uns persönlich bei Ihnen. Unverbindlich, nichts wird automatisch gebucht.",
    name: "Ihr Name", emailField: "Ihre E-Mail", phoneField: "Telefon (optional)", size: "Was brauchen Sie?",
    sizes: { small: "Eine einfache Seite wie diese", medium: "Einige Seiten mit Kontaktformular", large: "Online-Termine, Shop oder viele Seiten", unsure: "Weiß ich noch nicht" },
    care: "Sollen wir die Website danach monatlich pflegen (Hosting, Updates, kleine Änderungen)?",
    cares: { yes: "Ja, gern", no: "Nein, das mache ich selbst", unsure: "Weiß ich noch nicht" },
    changes: "Was soll anders sein? (Texte, Fotos, Farben, Öffnungszeiten, Preise …)", send: "Website übernehmen", book: "Oder direkt einen Termin buchen",
    sent: "Danke! Ihre Nachricht ist angekommen. Wir melden uns in Kürze persönlich bei Ihnen.", invalid: "Bitte geben Sie eine gültige E-Mail-Adresse an.",
    busy: "Es sind gerade sehr viele Anfragen eingegangen. Bitte versuchen Sie es später noch einmal oder buchen Sie einen Termin.", previewForm: "Vorschau: Probieren Sie das Formular aus, es wird nichts gesendet. Auf dem veröffentlichten Link landet die Antwort des Inhabers unter Replies & pipeline.",
    previewSent: "Vorschau: So sieht der Inhaber die Bestätigung. Gesendet oder gespeichert wurde nichts.",
    how: "So einfach geht es", faq: "Häufige Fragen", rated: "Bewertet auf Google", ratedText: "{reviews} Kundinnen und Kunden haben {name} auf Google bewertet.",
    ratedLink: "Bewertungen auf Google lesen", ready: "Bereit, wenn Sie es sind.", readyText: "Ein Anruf genügt. Wir nehmen uns Zeit für Ihr Anliegen.",
    process: "Ablauf", scroll: "Mehr", skip: "Zum Inhalt", menu: "Menü" },
  en: { services: "Services", about: "About us", contact: "Contact", why: "Why {name}", call: "Call", callNow: "Call now", route: "Get directions", write: "Send an email",
    reviews: "Google reviews", address: "Address", phone: "Phone", email: "Email", gallery: "A look inside", photos: "Photos",
    demo: "Demo: {agency} designed this website as a proposal for {name}. It is not live yet.", preview: "Preview: only you can see this page until you approve it.",
    mineLink: "Make this website mine", mineEyebrow: "Is {name} your business?", mineTitle: "Make this website mine",
    mineText: "Tell us briefly what you'd like and we'll get back to you personally. No obligation, nothing is booked automatically.",
    name: "Your name", emailField: "Your email", phoneField: "Phone (optional)", size: "What do you need?",
    sizes: { small: "A simple page like this one", medium: "A few pages with a contact form", large: "Online bookings, a shop or many pages", unsure: "Not sure yet" },
    care: "Should we look after the website each month afterwards (hosting, updates, small changes)?",
    cares: { yes: "Yes, please", no: "No, I'll do it myself", unsure: "Not sure yet" },
    changes: "What would you change? (text, photos, colours, opening hours, prices …)", send: "Make it mine", book: "Or book a call straight away",
    sent: "Thank you! Your message arrived. We'll get back to you personally soon.", invalid: "Please enter a valid email address.",
    busy: "We've had a lot of requests just now. Please try again later, or book a call.", previewForm: "Preview: try the form, nothing is sent. On the published link the owner's answer lands in Replies & pipeline and you get an email.",
    previewSent: "Preview: this is the thank-you the owner sees. Nothing was sent or saved.",
    how: "How it works", faq: "Questions", rated: "Rated on Google", ratedText: "{reviews} customers have rated {name} on Google.",
    ratedLink: "Read the reviews on Google", ready: "Ready when you are.", readyText: "One call is all it takes. We make time for what you need.",
    process: "The process", scroll: "More", skip: "Skip to content", menu: "Menu" },
};

/** The "Make this website mine" part: a form posting to `action`, and the booking link. */
export type OwnerOptions = { action: string; booking?: string; result?: "sent" | "invalid" | "busy"; disabled?: boolean };

function ownerSection(content: DemoContent, w: typeof WORDS.en, owner: OwnerOptions): string {
  const book = /^https?:\/\//.test(owner.booking || "") ? owner.booking as string : "";
  // In the preview everything can be tried: the form says thank you but sends and saves nothing.
  const off = "";
  const radios = (field: string, options: Record<string, string>, checked: string) => Object.entries(options).map(([value, label]) =>
    `<label class="choice"><input type="radio" name="${field}" value="${value}"${value === checked ? " checked" : ""}${off}><span>${esc(label)}</span></label>`).join("");
  const message = owner.result === "sent" ? `<p class="form-note ok" role="status">${esc(w.sent)}</p>`
    : owner.result ? `<p class="form-note bad" role="alert">${esc(owner.result === "busy" ? w.busy : w.invalid)}</p>` : "";
  const form = owner.result === "sent" ? "" : `<form class="mine-form" method="post" action="${esc(owner.action)}#mine"${owner.disabled ? ` data-preview="${esc(w.sent)} ${esc(w.previewSent)}"` : ""}>
      <div class="row2"><label><span>${esc(w.name)}</span><input name="name" autocomplete="name" maxlength="120"${off}></label>
      <label><span>${esc(w.emailField)}</span><input name="email" type="email" autocomplete="email" required maxlength="254"${off}></label></div>
      <label><span>${esc(w.phoneField)}</span><input name="phone" type="tel" autocomplete="tel" maxlength="40"${off}></label>
      <fieldset><legend>${esc(w.size)}</legend>${radios("package", w.sizes, "small")}</fieldset>
      <fieldset><legend>${esc(w.care)}</legend>${radios("care", w.cares, "unsure")}</fieldset>
      <label><span>${esc(w.changes)}</span><textarea name="changes" rows="4" maxlength="3000"${off}></textarea></label>
      <label class="hp" aria-hidden="true">Website<input name="company_site" tabindex="-1" autocomplete="off"></label>
      <button class="btn" type="submit"${off}>${esc(w.send)}</button>${owner.disabled ? `<small class="form-hint">${esc(w.previewForm)}</small>` : ""}
    </form>`;
  return `<section id="mine" class="mine"><div class="wrap mine-grid">
  <div class="reveal"><span class="eyebrow">${esc(w.mineEyebrow.replace("{name}", content.name))}</span><h2>${esc(w.mineTitle)}</h2><p>${esc(w.mineText)}</p>
  ${book ? `<a class="btn ghost" href="${esc(book)}" target="_blank" rel="noopener">${esc(w.book)}</a>` : ""}</div>
  <div class="reveal in">${message}${form}</div>
</div></section>`;
}


// The "Make this website mine" section's styles.
const MINE_CSS = `.mine{background:var(--dark);color:#fff;overflow:hidden}.mine h2{font-size:clamp(32px,4.4vw,52px);margin-bottom:14px}.mine p{opacity:.85;max-width:44ch;margin:0 0 26px}
.mine .eyebrow{display:block;font:500 12px/1 var(--mono);letter-spacing:.16em;text-transform:uppercase;color:color-mix(in srgb,var(--accent) 55%,#fff);margin-bottom:16px}
.mine-grid{display:grid;grid-template-columns:.9fr 1.1fr;gap:52px;align-items:start}.mine .btn.ghost{color:#fff}
.mine-form{display:grid;gap:16px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.14);border-radius:var(--r);padding:30px}
.mine-form label{display:grid;gap:6px;font-size:14px;font-weight:500}.mine-form label>span,.mine-form legend{opacity:.85}
.mine-form input:not([type=radio]),.mine-form textarea{font:inherit;color:inherit;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.24);border-radius:10px;padding:12px 14px;width:100%;transition:border-color .25s}
.mine-form input:focus,.mine-form textarea:focus{outline:2px solid var(--accent);outline-offset:1px}
.mine-form fieldset{border:0;padding:0;margin:0;display:flex;flex-wrap:wrap;gap:8px}.mine-form legend{font-size:14px;font-weight:500;margin-bottom:8px;padding:0}
.choice{display:inline-flex!important;align-items:center;gap:8px!important;padding:9px 14px;border:1px solid rgba(255,255,255,.24);border-radius:999px;cursor:pointer;transition:background .25s,border-color .25s}
.choice:has(input:checked){background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}.choice input{accent-color:var(--accent);margin:0}
.row2{display:grid;grid-template-columns:1fr 1fr;gap:16px}.hp{position:absolute!important;left:-9999px;width:1px;height:1px;overflow:hidden}
.form-note{padding:16px 18px;border-radius:12px;margin:0 0 14px}.form-note.ok{background:rgba(80,200,120,.18)}.form-note.bad{background:rgba(255,90,90,.2)}
.form-hint{opacity:.7;font-size:13px}`;

/** The premium extras: own logo, the split and framed layouts, the moving list of services, cards with a light that follows the pointer. */
const LAYOUT_CSS = `.links a.btn{opacity:1}.layout-framed .logo i{background:rgba(255,255,255,.12)}
.logo .mark{display:none;align-items:center;height:50px;padding:6px 12px;border-radius:12px;background:#fff;box-shadow:0 1px 2px rgba(0,0,0,.12)}
.logo .mark.on-dark{background:#14161c;box-shadow:0 0 0 1px rgba(255,255,255,.14)}.logo .mark img{height:38px;width:auto;max-width:200px;object-fit:contain}
.logo .mark.plain{padding:0;background:none;box-shadow:none;border-radius:8px;overflow:hidden}.logo .mark.plain img{height:50px;max-width:220px;display:block}.logo.has-mark .mark{display:inline-flex}.logo.has-mark i{display:none}
/* A wide logo already spells the name: the written name is kept for screen readers only. */
.logo.has-mark.wordmark .nm{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.ticker{overflow:hidden;border-block:1px solid var(--line);padding:20px 0;background:var(--bg);-webkit-mask-image:linear-gradient(90deg,transparent,#000 8%,#000 92%,transparent);mask-image:linear-gradient(90deg,transparent,#000 8%,#000 92%,transparent)}
.ticker .track{display:flex;width:max-content;animation:tick 46s linear infinite;font:var(--dw) clamp(20px,2.4vw,30px)/1 var(--display);text-transform:var(--dcase);letter-spacing:-.01em}
.ticker span{display:inline-flex;align-items:center;white-space:nowrap}.ticker span::after{content:"✦";color:var(--accent);font-size:.6em;margin:0 36px}
.ticker:hover .track{animation-play-state:paused}
@keyframes tick{to{transform:translateX(-50%)}}
.spot{background-image:radial-gradient(260px circle at var(--mx,-300px) var(--my,-300px),color-mix(in srgb,var(--accent) 13%,transparent),transparent 70%)}
.hero.split{background:transparent;color:var(--ink);margin-top:0;min-height:0;display:block;padding:48px 0 96px}
.hero.split .wrap{padding:0;text-shadow:none;display:grid;grid-template-columns:1.05fr .95fr;gap:64px;align-items:center}
.hero.split h1{font-size:clamp(42px,5.8vw,84px);max-width:13ch}
.hero.split .chip{background:var(--card);border:1px solid var(--line);color:var(--ink);backdrop-filter:none}
.hero.split .btn.ghost{color:var(--ink)}
.hero-side{position:relative}
.hero-photo{position:relative;aspect-ratio:4/5;border-radius:calc(var(--r) * 2);overflow:hidden;background:radial-gradient(circle at 70% 25%,color-mix(in srgb,var(--accent) 70%,transparent),transparent 55%),var(--dark);clip-path:inset(100% 0 0 0);animation:unveil 1.3s var(--ease-out) .25s forwards;box-shadow:0 40px 80px -30px color-mix(in srgb,var(--dark) 60%,transparent)}
.hero-photo img{width:100%;height:100%;object-fit:cover;transform-origin:50% 40%;animation:kenburns 28s var(--ease) infinite alternate}
@keyframes unveil{to{clip-path:inset(0 0 0 0)}}
.float-card{position:absolute;left:-34px;bottom:40px;display:grid;gap:2px;background:var(--card);color:var(--ink);border:1px solid var(--line);border-radius:18px;padding:16px 20px;box-shadow:0 24px 60px rgba(0,0,0,.18);animation:fadeup 1s var(--ease-out) 1s both}
.float-card strong{font:var(--dw) 34px/1 var(--display)}.float-card small{opacity:.7}
.hero.framed{align-items:center;justify-content:center;text-align:center;min-height:min(100svh,900px)}
.hero.framed .wrap{padding:120px 0 72px}.hero.framed h1{margin:26px auto 0;max-width:18ch;font-size:clamp(40px,5.4vw,78px)}.hero.framed p.lede{margin:24px auto 34px}
.hero.framed .cta{justify-content:center}
.hero.framed .media img{height:118%;transform:translate3d(0,calc(var(--p,0) * -12%),0) scale(1.02);animation:none;will-change:transform}
.hero.framed .scrim{background:radial-gradient(ellipse 62% 58% at 50% 50%,color-mix(in srgb,var(--dark) 72%,transparent) 0%,color-mix(in srgb,var(--dark) 38%,transparent) 62%,rgba(0,0,0,.1) 100%),linear-gradient(180deg,color-mix(in srgb,var(--dark) 70%,transparent) 0%,transparent 26%,transparent 74%,color-mix(in srgb,var(--dark) 75%,transparent) 100%)}
.hero-video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:0;transition:opacity 1.2s var(--ease-out);pointer-events:none}.hero-video.playing{opacity:1}
.hero.has-video .media img{animation:none;transform:none}.hero.has-video .scrim::after{content:"";position:absolute;inset:0;background:color-mix(in srgb,var(--dark) 24%,transparent)}.hero.has-video h1,.hero.has-video p.lede{text-shadow:0 2px 24px rgba(0,0,0,.45),0 1px 3px rgba(0,0,0,.35)}
.hero.framed .media video{height:118%;transform:translate3d(0,calc(var(--p,0) * -12%),0) scale(1.02)}
.cards{display:grid;grid-template-columns:repeat(3,1fr);gap:18px;list-style:none;margin:0;padding:0}
.cards li{position:relative;background-color:var(--card);border:1px solid var(--line);border-radius:calc(var(--r) * 1.4);padding:30px;min-height:230px;display:flex;flex-direction:column;gap:14px;transition:transform .45s var(--ease-out),box-shadow .45s var(--ease-out),opacity .9s var(--ease-out)}
.cards li:hover{transform:translateY(-6px);box-shadow:0 30px 60px -20px rgba(0,0,0,.2)}
.cards .n{font:500 13px/1 var(--mono);letter-spacing:.1em;color:var(--accent)}.cards h3{font-size:clamp(22px,2.2vw,28px);margin-top:auto}.cards p{margin:0;opacity:.75}
@media (max-width:860px){.hero.split .wrap{grid-template-columns:1fr;gap:36px}.hero.split{padding:28px 0 64px}.hero-photo{aspect-ratio:4/3}.float-card{left:auto;right:12px;top:12px;bottom:auto;padding:10px 14px;border-radius:14px}.float-card strong{font-size:24px}.hero .chip{letter-spacing:.08em}
.hero.framed{min-height:100svh}.hero.split .hero-side{order:-1}.hero.split .hero-photo{aspect-ratio:16/11}.cards{grid-template-columns:1fr}.cards li{min-height:0}.logo .nm{display:none}.logo:not(.has-mark) .nm{display:inline}}
@media (prefers-reduced-motion:reduce){.hero-photo{clip-path:none}.ticker .track{transform:none}.hero.framed .media img{transform:none}}`;

const fontsFor = (look: Look) => {
  const families = [[look.display, `${look.displayWeight}`], [look.body, "400;500;600"], [look.mono, "400;500"]];
  return families.filter(([name], i) => families.findIndex(([n]) => n === name) === i)
    .map(([name, weights]) => `family=${name.replace(/ /g, "+")}:wght@${name === look.display && name === look.body ? `400;500;600;${look.displayWeight}` : weights}`).join("&");
};

/** Splits a headline into word spans for the entrance; a hidden copy keeps it whole for screen readers. */
const splitWords = (text: string) => `<span class="sr">${esc(text)}</span><span aria-hidden="true">${text.split(/\s+/).filter(Boolean)
  .map((word, i) => `<span class="w" style="--i:${i}"><span>${esc(word)}</span></span>`).join(" ")}</span>`;

const drawLine = (look: Look, cls = "") =>
  `<div class="sig ${cls}" aria-hidden="true"><svg viewBox="0 0 1200 120" preserveAspectRatio="none"><path pathLength="1" d="${LINES[look.line]}"/></svg></div>`;

export function renderDemo(content: DemoContent, options: { language: Language; agency: string; preview?: boolean; owner?: OwnerOptions }): string {
  const trade = LOOKS[content.group] || LOOKS.general;
  // The business's own colour, when its website has a usable one, replaces the trade's accent.
  const brandColor = content.brand?.color && usableAccent(content.brand.color) ? content.brand.color : "";
  const look = brandColor ? { ...trade, accent: brandColor, accentInk: inkOn(brandColor) } : trade;
  const video = content.hero_video && /^\/s\/[a-z0-9-]+\/[a-z0-9-]+\/video\/v[a-f0-9]{10}\.mp4(\?v=\d{1,16})?$/.test(content.hero_video.src) ? content.hero_video.src : "";
  // A hero video fills the whole first screen: the split layout's narrow box would crop a wide video.
  const layout = content.layout === "framed" ? "framed" : content.layout === "split" && !video ? "split" : "full";
  const logo = content.brand?.logo && (/^https:\/\//.test(content.brand.logo) || /^\/s\/[a-z0-9-]+\/[a-z0-9-]+\/logo\/logo-[a-f0-9]{10}\.(png|jpg|webp|svg|gif)$/.test(content.brand.logo)) ? content.brand.logo : "";
  const w = WORDS[options.language] || WORDS.en;
  const name = esc(content.name);
  const tel = telOf(content.phone);
  const mapsQuery = encodeURIComponent(`${content.name}, ${content.address}`);
  const route = content.maps_url || `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`;
  const [hero, about, ...gallery] = content.photos;
  const banner = (options.preview ? w.preview + " " : "") + w.demo.replace("{agency}", options.agency).replace("{name}", content.name);
  // The button only calls (or scrolls to the contact details), so its words must say that: never
  // "Order now" or "Book online" for a business that may have no online ordering or booking.
  const ctaText = tel ? (CALLISH.test(content.cta_label) && inLanguage(content.cta_label, options.language) ? content.cta_label : w.callNow) : w.contact;
  const callButton = (cls: string, label = ctaText) => tel ? `<a class="${cls}" href="tel:${esc(tel)}">${esc(label)}</a>` : `<a class="${cls}" href="#kontakt">${esc(label)}</a>`;
  const initial = esc((content.name.match(/\p{L}|\p{N}/u)?.[0] || "•").toUpperCase());
  const favicon = `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><rect width="64" height="64" rx="16" fill="${look.dark}"/><text x="32" y="43" font-family="Georgia,serif" font-size="34" text-anchor="middle" fill="${look.accent}">${initial}</text></svg>`)}`;
  const steps = content.steps || [];
  const faq = content.faq || [];
  const credits = content.photos.filter(p => p.credit);
  const ratingPill = content.rating ? `<div class="rating"><span class="stars" aria-hidden="true">★★★★★</span><strong>${esc(content.rating)}</strong><span>${content.reviews ? `${esc(content.reviews)} ${w.reviews}` : w.reviews}</span></div>` : "";
  // No small label above the headline (you asked to drop it): the headline opens the page.
  const heroWords = `<h1>${splitWords(content.headline)}</h1>
    <p class="lede">${esc(content.intro)}</p>
    <div class="cta">${callButton("btn")}<a class="btn ghost" href="${esc(route)}" target="_blank" rel="noopener">${w.route}</a></div>`;
  // Your own hero video: its still shows at once (and stays for data saver, slow connections,
  // reduced motion and blocked autoplay); the video fades in once it plays, on phones too, and pauses off screen.
  const heroImg = hero ? `<img src="${esc(hero.url)}" alt="" fetchpriority="high">${video ? `<video class="hero-video" data-src="${esc(video)}" muted loop playsinline preload="none" disablepictureinpicture aria-hidden="true" tabindex="-1"></video>` : ""}` : "";
  // Three layouts, so two roofers in one city don't get the same page.
  const heroFor = (kind: typeof layout) => kind === "split" ? `<section class="hero split${hero ? "" : " nophoto"}"><div class="wrap">
  <div class="hero-words">${heroWords}</div>
  <div class="hero-side"><div class="hero-photo" aria-hidden="true">${heroImg}</div>
    ${content.rating ? `<div class="float-card"><span class="stars" aria-hidden="true">★★★★★</span><strong>${esc(content.rating)}</strong><small>${content.reviews ? `${esc(content.reviews)} ${w.reviews}` : w.reviews}</small></div>` : ""}</div>
</div></section>` : kind === "framed" ? `<section class="hero framed${hero ? "" : " nophoto"}${video ? " has-video" : ""}">
  <div class="media" data-par aria-hidden="true">${heroImg}</div>
  <div class="scrim" aria-hidden="true"></div>
  <div class="wrap">${heroWords}${ratingPill}</div>
</section>` : `<section class="hero${hero ? "" : " nophoto"}${video ? " has-video" : ""}">
  <div class="media" aria-hidden="true">${heroImg}</div>
  <div class="scrim" aria-hidden="true"></div>
  <div class="wrap">
    ${heroWords}
    ${ratingPill}
  </div>
  <span class="cue" aria-hidden="true"></span>
</section>`;

  return `<!DOCTYPE html>
<html lang="${options.language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="theme-color" content="${look.dark}">
<title>${name}${content.tagline ? ` | ${esc(content.tagline)}` : ""}</title>
<meta name="description" content="${esc(content.intro)}">
<link rel="icon" href="${favicon}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?${fontsFor(look)}&display=swap">
${hero ? `<link rel="preload" as="image" href="${esc(hero.url)}">` : ""}
<style>
:root{--bg:${look.bg};--ink:${look.ink};--soft:${look.soft};--accent:${look.accent};--accent-ink:${look.accentInk};--dark:${look.dark};--r:${look.radius};
--display:'${look.display}',Georgia,serif;--dw:${look.displayWeight};--dcase:${look.displayCase};--body:'${look.body}',system-ui,-apple-system,'Segoe UI',sans-serif;--mono:'${look.mono}',ui-monospace,Menlo,monospace;
--ease:cubic-bezier(.22,.61,.36,1);--ease-out:cubic-bezier(.16,1,.3,1);
--tshadow:0 1px 2px rgba(5,5,10,.9),0 3px 12px rgba(5,5,10,.6),0 10px 40px rgba(5,5,10,.55);
--card:color-mix(in srgb,var(--bg) 55%,#fff);--line:color-mix(in srgb,var(--ink) 12%,transparent)}
*{box-sizing:border-box}html{scroll-behavior:smooth;overflow-x:hidden;overflow-x:clip}
body{margin:0;background:var(--bg);color:var(--ink);font:400 17px/1.65 var(--body);-webkit-font-smoothing:antialiased;overflow-x:hidden;overflow-x:clip;animation:pagein .6s var(--ease) both}
@keyframes pagein{from{opacity:0}to{opacity:1}}
a{color:inherit}img{max-width:100%;display:block}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.skip{position:absolute;left:-999px;top:8px;z-index:20;background:var(--dark);color:#fff;padding:10px 16px;border-radius:8px}.skip:focus{left:12px}
:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
.wrap{width:min(1160px,100% - 40px);margin:0 auto}
/* One environment behind everything: two slow glows and a little grain. */
.env{position:fixed;inset:0;z-index:-1;pointer-events:none;overflow:hidden}
.env::before,.env::after{content:"";position:absolute;width:70vmax;height:70vmax;border-radius:50%;filter:blur(80px);opacity:.35;animation:drift 80s ease-in-out infinite alternate}
.env::before{background:radial-gradient(circle,color-mix(in srgb,var(--accent) 22%,transparent),transparent 65%);top:-30vmax;right:-20vmax;animation-delay:-20s}
.env::after{background:radial-gradient(circle,color-mix(in srgb,var(--soft) 90%,transparent),transparent 65%);bottom:-35vmax;left:-25vmax}
.grain{position:fixed;inset:0;z-index:-1;pointer-events:none;opacity:.05;background-image:url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")}
@keyframes drift{from{transform:translate3d(0,0,0) scale(1)}to{transform:translate3d(-8vmax,6vmax,0) scale(1.15)}}
.demo-bar{background:#111;color:#f5f5f5;font-size:13px;line-height:1.4;padding:9px 20px;text-align:center}.demo-bar a{color:#fff;font-weight:600;margin-left:6px}
header{position:sticky;top:0;z-index:8;transition:background .4s var(--ease),box-shadow .4s var(--ease),backdrop-filter .4s}
header:not(.solid){color:#fff;text-shadow:0 1px 10px rgba(0,0,0,.35)}header:not(.solid) .btn{text-shadow:none}
header.solid{background:color-mix(in srgb,var(--bg) 86%,transparent);backdrop-filter:saturate(160%) blur(14px);-webkit-backdrop-filter:saturate(160%) blur(14px);box-shadow:0 1px 0 var(--line)}
.nav{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:70px}
.logo{display:flex;align-items:center;gap:10px;font:var(--dw) 20px/1.1 var(--display);text-transform:var(--dcase);letter-spacing:-.01em;text-decoration:none}
.logo i{display:inline-grid;place-items:center;width:34px;height:34px;border-radius:10px;background:var(--dark);color:var(--accent);font:700 17px/1 var(--display);font-style:normal}
.links{display:flex;gap:26px;align-items:center;font-size:15px;font-weight:500}.links a{text-decoration:none;opacity:.78;transition:opacity .25s var(--ease)}.links a:hover{opacity:1}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:0 26px;border-radius:999px;background:var(--accent);color:var(--accent-ink);font:600 16px/1 var(--body);text-decoration:none;border:0;cursor:pointer;text-shadow:none;transition:transform .3s var(--ease-out),box-shadow .3s var(--ease-out),background .3s}
.btn:hover{transform:translateY(-2px);box-shadow:0 14px 34px color-mix(in srgb,var(--accent) 38%,transparent)}
.btn.ghost{background:transparent;color:inherit;box-shadow:inset 0 0 0 1.5px currentColor}.btn.ghost:hover{box-shadow:inset 0 0 0 1.5px currentColor,0 10px 30px rgba(0,0,0,.15)}
.btn.small{min-height:42px;padding:0 18px;font-size:15px}
.btn:disabled{opacity:.55;cursor:not-allowed;transform:none;box-shadow:none}
.chip{display:inline-flex;align-items:center;gap:8px;font:500 12px/1 var(--mono);letter-spacing:.14em;text-transform:uppercase;padding:9px 14px;border-radius:999px}
/* Hero: the photo drifts slowly, scrims keep every word readable. */
.hero{position:relative;overflow:hidden;color:#fff;background:var(--dark);min-height:min(92vh,880px);display:flex;align-items:flex-end;margin-top:-70px}
.hero .media{position:absolute;inset:0}
.hero .media img{width:100%;height:100%;object-fit:cover;transform-origin:62% 40%;animation:kenburns 28s var(--ease) infinite alternate}
@keyframes kenburns{from{transform:scale(1.04) translate3d(0,0,0)}to{transform:scale(1.16) translate3d(-1.5%,-1%,0)}}
.hero.nophoto .media{background:radial-gradient(circle at 78% 30%,color-mix(in srgb,var(--accent) 60%,transparent) 0,transparent 40%),radial-gradient(circle at 60% 95%,color-mix(in srgb,var(--accent) 28%,transparent) 0,transparent 38%),var(--dark);animation:huedrift 40s ease-in-out infinite alternate}
@keyframes huedrift{to{background-position:0 0;filter:hue-rotate(-12deg) saturate(1.1)}}
.hero .scrim{position:absolute;inset:0;background:radial-gradient(ellipse 120% 90% at 50% 45%,rgba(8,8,14,0) 30%,rgba(8,8,14,.55) 100%),linear-gradient(100deg,color-mix(in srgb,var(--dark) 88%,transparent) 0%,color-mix(in srgb,var(--dark) 55%,transparent) 48%,rgba(0,0,0,0) 78%),linear-gradient(0deg,color-mix(in srgb,var(--dark) 70%,transparent) 0%,transparent 40%)}
.hero .wrap{position:relative;z-index:1;padding:170px 0 96px;text-shadow:var(--tshadow)}
.hero .chip{background:rgba(8,8,15,.5);border:1px solid rgba(255,255,255,.18);backdrop-filter:blur(10px);-webkit-backdrop-filter:blur(10px);color:#fff;text-shadow:none}
.hero .chip b{width:7px;height:7px;border-radius:50%;background:var(--accent);box-shadow:0 0 12px var(--accent)}
h1,h2,h3{font-family:var(--display);font-weight:var(--dw);text-transform:var(--dcase);line-height:1.05;letter-spacing:-.02em;margin:0}
h1{font-size:clamp(44px,7.4vw,96px);max-width:12ch;margin:26px 0 0}
h1 .w{display:inline-block;vertical-align:top}
h1 .w>span{display:inline-block;transform:translateY(.45em);opacity:0;filter:blur(6px);animation:rise 1.1s var(--ease-out) forwards;animation-delay:calc(.15s + var(--i) * 90ms)}
@keyframes rise{to{transform:none;opacity:1;filter:none}}
.hero p.lede{font-size:clamp(17px,1.9vw,21px);max-width:46ch;opacity:.93;margin:24px 0 34px;animation:fadeup 1s var(--ease-out) .55s both}
.hero .cta{display:flex;flex-wrap:wrap;gap:12px;animation:fadeup 1s var(--ease-out) .7s both}.hero .btn.ghost{color:#fff}
@keyframes fadeup{from{opacity:0;transform:translateY(16px)}to{opacity:1;transform:none}}
.rating{display:inline-flex;align-items:center;gap:10px;margin-top:30px;padding:10px 16px;border-radius:999px;background:rgba(8,8,15,.45);border:1px solid rgba(255,255,255,.14);backdrop-filter:blur(8px);font-size:15px;text-shadow:none;animation:fadeup 1s var(--ease-out) .85s both}
.stars{color:#ffc94d;letter-spacing:2px}
.cue{position:absolute;left:50%;bottom:22px;z-index:1;width:1px;height:46px;background:linear-gradient(rgba(255,255,255,0),rgba(255,255,255,.8));animation:cue 2.4s var(--ease) infinite}
@keyframes cue{0%{transform:scaleY(0);transform-origin:top}50%{transform:scaleY(1);transform-origin:top}51%{transform-origin:bottom}100%{transform:scaleY(0);transform-origin:bottom}}
section{padding:110px 0;position:relative}
.kicker{display:block;font:500 12px/1 var(--mono);letter-spacing:.16em;text-transform:uppercase;color:var(--accent);margin-bottom:16px}
.head{max-width:680px;margin-bottom:52px}.head h2,.big{font-size:clamp(32px,4.4vw,54px)}.head p{opacity:.75;margin:16px 0 0;max-width:52ch}
/* The signature line: drawn by scrolling. */
.sig{height:90px;color:var(--accent);margin:-20px 0}.sig svg{width:100%;height:100%;overflow:visible}
.sig path{fill:none;stroke:currentColor;stroke-width:2;stroke-linecap:round;stroke-dasharray:1;stroke-dashoffset:calc(1 - var(--p,0));vector-effect:non-scaling-stroke}
${look.line === "blueprint" ? ".sig path{stroke-width:1.5}" : ""}
/* Services: an index, not a card grid. */
.index{list-style:none;margin:0;padding:0;border-top:1px solid var(--line);counter-reset:s}
.index li{display:grid;grid-template-columns:90px 1fr 1.3fr;gap:28px;align-items:baseline;padding:30px 0;border-bottom:1px solid var(--line);transition:background .35s var(--ease),padding .35s var(--ease)}
.index li:hover{background:color-mix(in srgb,var(--soft) 60%,transparent);padding-left:14px;padding-right:14px}
.index .n{font:500 13px/1 var(--mono);letter-spacing:.1em;color:var(--accent)}
.index h3{font-size:clamp(22px,2.4vw,30px)}.index p{margin:0;opacity:.75}
/* About: picture and words, then three reasons. */
.split{display:grid;grid-template-columns:1fr 1fr;gap:64px;align-items:center}
.frame{position:relative;border-radius:var(--r);overflow:hidden;aspect-ratio:4/5;background:linear-gradient(140deg,var(--accent),var(--dark))}
.frame img{width:100%;height:100%;object-fit:cover;transform:scale(1.08);transition:transform 1.6s var(--ease-out)}.in .frame img,.frame.in img{transform:scale(1)}
.frame::after{content:"";position:absolute;inset:0;box-shadow:inset 0 0 0 1px rgba(255,255,255,.12);border-radius:inherit}
.split p{font-size:19px;opacity:.86;max-width:48ch}
.reasons{display:grid;grid-template-columns:repeat(3,1fr);gap:32px;margin-top:72px}
.reasons div{border-top:2px solid var(--accent);padding-top:18px}.reasons h3{font-size:21px;margin-bottom:8px}.reasons p{margin:0;opacity:.75;font-size:16px}
/* Steps: a line that fills as you scroll. */
.steps{display:grid;grid-template-columns:repeat(3,1fr);gap:28px;position:relative;list-style:none;margin:0;padding:0}
.steps::before{content:"";position:absolute;left:0;right:0;top:27px;height:2px;background:var(--line)}
.steps::after{content:"";position:absolute;left:0;right:0;top:27px;height:2px;background:var(--accent);transform-origin:left;transform:scaleX(var(--p,0))}
.steps li{position:relative;z-index:1}
.steps .dot{display:grid;place-items:center;width:56px;height:56px;border-radius:50%;background:var(--bg);border:2px solid var(--accent);font:500 15px/1 var(--mono);color:var(--accent);margin-bottom:22px}
.steps h3{font-size:22px;margin-bottom:8px}.steps p{margin:0;opacity:.75}
.gallery{display:grid;grid-template-columns:1.3fr 1fr 1fr;gap:14px}.gallery img{width:100%;height:100%;min-height:240px;object-fit:cover;border-radius:var(--r)}
.gallery img:first-child{grid-row:span 2;min-height:500px}
/* Rated on Google: the real number, no invented quotes. */
.rated{display:grid;grid-template-columns:auto 1fr;gap:56px;align-items:center;background:var(--card);border:1px solid var(--line);border-radius:calc(var(--r) * 1.4);padding:56px}
.rated .score{font:var(--dw) clamp(80px,11vw,150px)/.9 var(--display);color:var(--ink)}
.rated .stars{font-size:22px;display:block;margin:10px 0 0}
.rated p{font-size:20px;margin:12px 0 22px;max-width:36ch}
.faq{max-width:820px}
.faq details{border-bottom:1px solid var(--line)}
.faq summary{list-style:none;cursor:pointer;display:flex;justify-content:space-between;gap:20px;align-items:center;padding:24px 0;font:600 19px/1.35 var(--body)}
.faq summary::-webkit-details-marker{display:none}
.faq summary::after{content:"+";font:400 26px/1 var(--mono);color:var(--accent);transition:transform .35s var(--ease)}
.faq details[open] summary::after{transform:rotate(45deg)}
.faq details p{margin:0 0 24px;opacity:.8;max-width:62ch}
.ready{background:var(--dark);color:#fff;overflow:hidden;text-align:center}
.ready::before{content:"";position:absolute;inset:-40%;background:radial-gradient(circle at 50% 60%,color-mix(in srgb,var(--accent) 45%,transparent),transparent 45%);opacity:.5;animation:glow 9s ease-in-out infinite alternate;animation-delay:-3s}
@keyframes glow{from{opacity:.3;transform:scale(.95)}to{opacity:.6;transform:scale(1.05)}}
.ready .wrap{position:relative}.ready h2{font-size:clamp(36px,5.6vw,72px);max-width:16ch;margin:0 auto}.ready p{opacity:.82;margin:20px auto 34px;max-width:44ch}
.ready .cta{display:flex;flex-wrap:wrap;gap:12px;justify-content:center}.ready .btn.ghost{color:#fff}
.contact{display:grid;grid-template-columns:.9fr 1.1fr;gap:44px;align-items:stretch}
.info{display:grid;gap:24px;align-content:start}.info small{display:block;font:500 12px/1 var(--mono);letter-spacing:.14em;text-transform:uppercase;opacity:.55;margin-bottom:8px}
.info a,.info span{font-size:19px;font-weight:500;text-decoration:none}
.map{width:100%;min-height:360px;border:0;border-radius:var(--r);background:var(--soft)}
.alt{background:color-mix(in srgb,var(--soft) 70%,transparent)}
${LAYOUT_CSS}
${MINE_CSS}
footer{background:var(--dark);color:rgba(255,255,255,.72);padding:40px 0 110px;font-size:14px}
footer .wrap{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:baseline;gap:12px}footer a{color:#fff}
.mobile-call{display:none}
/* Entrances: content arrives in sequence, then the delays are retired. */
.reveal{opacity:0;transform:translateY(22px);transition:opacity .9s var(--ease-out),transform .9s var(--ease-out);transition-delay:calc(var(--d,0) * 90ms)}
.reveal.in{opacity:1;transform:none}.reveal.done{transition-delay:0s}
body.paused *,body.paused *::before,body.paused *::after{animation-play-state:paused!important}
@media (max-width:860px){.links a:not(.btn){display:none}.split,.contact,.mine-grid,.row2,.rated{grid-template-columns:1fr}.reasons,.steps{grid-template-columns:1fr}
.steps::before,.steps::after{display:none}.index li{grid-template-columns:1fr;gap:8px}.gallery{grid-template-columns:1fr 1fr}.gallery img:first-child{grid-column:span 2;grid-row:auto;min-height:280px}
section{padding:76px 0}.hero{min-height:88vh}.hero .wrap{padding:140px 0 84px}.rated{padding:36px;gap:20px}.frame{aspect-ratio:4/3}
.mobile-call{display:flex;position:fixed;left:16px;right:16px;bottom:16px;z-index:9;box-shadow:0 12px 30px rgba(0,0,0,.25)}}
@media (pointer:coarse){.btn{min-height:48px}}
@media (prefers-reduced-motion:reduce){*,*::before,*::after{animation:none!important;transition:none!important}html{scroll-behavior:auto}
.reveal{opacity:1;transform:none}h1 .w>span{transform:none;opacity:1;filter:none}.sig path{stroke-dashoffset:0}.steps::after{transform:scaleX(1)}.frame img{transform:none}}
</style>
</head>
<body class="layout-${layout}">
<a class="skip" href="#main">${esc(w.skip)}</a>
<div class="env" aria-hidden="true"></div><div class="grain" aria-hidden="true"></div>
<div class="demo-bar" role="note">${esc(banner)}${options.owner ? ` <a href="#mine">${esc(w.mineLink)} →</a>` : ""}</div>
<header id="top"${layout === "split" ? ' class="solid" data-keep' : ""}><div class="wrap nav">
  <a class="logo${logo ? " has-mark" : ""}" href="#main">${logo ? `<span class="mark${content.brand?.logo_opaque ? " plain" : content.brand?.logo_tone === "light" ? " on-dark" : ""}"><img src="${esc(logo)}" alt="" referrerpolicy="no-referrer" onload="if(this.naturalWidth<12||this.naturalHeight<8)return this.onerror();if(this.naturalWidth/this.naturalHeight>=2.2)this.closest('.logo').classList.add('wordmark')" onerror="this.closest('.logo').classList.remove('has-mark','wordmark')"></span>` : ""}<i aria-hidden="true">${initial}</i><span class="nm">${name}</span></a>
  <nav class="links" aria-label="${esc(w.menu)}"><a href="#leistungen">${w.services}</a><a href="#ueber-uns">${w.about}</a>${faq.length ? `<a href="#fragen">${w.faq}</a>` : ""}<a href="#kontakt">${w.contact}</a>${callButton("btn small", tel ? w.call : content.cta_label)}</nav>
</div></header>
<main id="main" tabindex="-1">
${heroFor(layout)}
${content.services.length >= 3 ? `<div class="ticker" aria-hidden="true"><div class="track">${[0, 1].map(() => content.services.map(sv => `<span>${esc(sv.title)}</span>`).join("")).join("")}</div></div>` : ""}
<section id="leistungen"><div class="wrap">
  <div class="head reveal"><span class="kicker">01 · ${w.services}</span><h2>${esc(content.tagline || w.services)}</h2></div>
  <ol class="${layout === "framed" ? "cards" : "index"}">${content.services.map((s, i) => `<li class="reveal spot" style="--d:${i}"><span class="n">${String(i + 1).padStart(2, "0")}</span><h3>${esc(s.title)}</h3><p>${esc(s.text)}</p></li>`).join("")}</ol>
</div></section>
${drawLine(look)}
<section id="ueber-uns"><div class="wrap">
  <div class="split">
    <div class="frame reveal">${about ? `<img src="${esc(about.url)}" alt="${esc(about.alt)}" loading="lazy">` : hero && layout !== "full" ? `<img src="${esc(hero.url)}" alt="" loading="lazy" style="object-position:30% 60%">` : ""}</div>
    <div class="reveal" style="--d:1"><span class="kicker">02 · ${w.about}</span><h2 class="big">${esc(w.why.replace("{name}", content.name))}</h2><p>${esc(content.about)}</p>${callButton("btn")}</div>
  </div>
  <div class="reasons">${content.reasons.map((r, i) => `<div class="reveal" style="--d:${i}"><h3>${esc(r.title)}</h3><p>${esc(r.text)}</p></div>`).join("")}</div>
</div></section>
${steps.length ? `<section class="alt"><div class="wrap">
  <div class="head reveal"><span class="kicker">03 · ${w.process}</span><h2>${w.how}</h2></div>
  <ol class="steps" data-fill>${steps.map((s, i) => `<li class="reveal" style="--d:${i}"><span class="dot">${String(i + 1).padStart(2, "0")}</span><h3>${esc(s.title)}</h3><p>${esc(s.text)}</p></li>`).join("")}</ol>
</div></section>` : ""}
${gallery.length >= 3 ? `<section><div class="wrap"><div class="head reveal"><span class="kicker">${w.gallery}</span></div><div class="gallery">${gallery.slice(0, 3).map((p, i) => `<img class="reveal" style="--d:${i}" src="${esc(p.url)}" alt="${esc(p.alt)}" loading="lazy">`).join("")}</div></div></section>` : ""}
${content.rating ? `<section><div class="wrap"><div class="rated reveal">
  <div><div class="score" data-count="${esc(content.rating)}">${esc(content.rating)}</div><span class="stars" aria-hidden="true">★★★★★</span></div>
  <div><span class="kicker">${w.rated}</span><p>${esc((content.reviews ? w.ratedText : w.rated).replace("{reviews}", content.reviews).replace("{name}", content.name))}</p>
  <a class="btn ghost" href="${esc(route)}" target="_blank" rel="noopener">${w.ratedLink}</a></div>
</div></div></section>` : ""}
${faq.length ? `<section id="fragen" class="alt"><div class="wrap">
  <div class="head reveal"><span class="kicker">04 · FAQ</span><h2>${w.faq}</h2></div>
  <div class="faq">${faq.map((q, i) => `<details class="reveal" style="--d:${i}"${i === 0 ? " open" : ""}><summary>${esc(q.title)}</summary><p>${esc(q.text)}</p></details>`).join("")}</div>
</div></section>` : ""}
<section class="ready"><div class="wrap reveal">
  <h2>${esc(w.ready)}</h2><p>${esc(w.readyText)}</p>
  <div class="cta">${callButton("btn")}<a class="btn ghost" href="#kontakt">${w.contact}</a></div>
</div></section>
<section id="kontakt"><div class="wrap">
  <div class="head reveal"><span class="kicker">${w.contact}</span><h2>${name}</h2></div>
  <div class="contact">
    <div class="info reveal">
      ${content.phone ? `<div><small>${w.phone}</small><a href="tel:${esc(tel)}">${esc(content.phone)}</a></div>` : ""}
      ${content.email ? `<div><small>${w.email}</small><a href="mailto:${esc(content.email)}">${esc(content.email)}</a></div>` : ""}
      ${content.address ? `<div><small>${w.address}</small><span>${esc(content.address)}</span></div>` : ""}
      <div class="cta" style="display:flex;flex-wrap:wrap;gap:12px">${callButton("btn")}<a class="btn ghost" href="${esc(route)}" target="_blank" rel="noopener">${w.route}</a></div>
    </div>
    ${content.address ? `<iframe class="map reveal" style="--d:1" title="Map" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="https://www.google.com/maps?q=${mapsQuery}&amp;output=embed"></iframe>` : ""}
  </div>
</div></section>
${options.owner ? ownerSection(content, w, options.owner) : ""}
</main>
<footer><div class="wrap"><span>© ${new Date().getFullYear()} ${name}</span><span>${credits.length ? `${w.photos}: ${credits.slice(0, 3).map(p => p.credit_url ? `<a href="${esc(p.credit_url)}" target="_blank" rel="noopener">${esc(p.credit)}</a>` : esc(p.credit)).join(", ")} / ${credits.some(p => p.source === "unsplash") ? `<a href="https://unsplash.com/?utm_source=lead_hunter&amp;utm_medium=referral" target="_blank" rel="noopener">Unsplash</a>` : "Pexels"} · ` : ""}${esc(options.agency)}</span></div></footer>
${callButton("btn mobile-call")}
<script>
(function(){
var pf=document.querySelector('form[data-preview]');if(pf)pf.addEventListener('submit',function(e){e.preventDefault();var n=document.createElement('p');n.className='form-note ok';n.setAttribute('role','status');n.textContent=pf.getAttribute('data-preview');pf.replaceWith(n)});
var reduce=window.matchMedia('(prefers-reduced-motion: reduce)').matches;
(function(){var v=document.querySelector('video[data-src]');if(!v)return;var c=navigator.connection||{};
 if(reduce||c.saveData||c.effectiveType==='slow-2g'||c.effectiveType==='2g')return;
 var seen=true;function go(){if(!seen)return;var q=v.play();if(q&&q.catch)q.catch(function(){})}
 v.addEventListener('playing',function(){v.classList.add('playing')});v.addEventListener('canplay',go);
 v.src=v.getAttribute('data-src');v.load();go();
 ['pointerdown','touchstart','keydown','scroll'].forEach(function(t){window.addEventListener(t,function(){if(v.paused)go()},{once:true,passive:true})});
 if('IntersectionObserver' in window)new IntersectionObserver(function(l){seen=l[0].isIntersecting;if(seen)go();else v.pause()}).observe(v);})();
var header=document.querySelector('header');
var els=document.querySelectorAll('.reveal');
function finish(e){e.classList.add('in');setTimeout(function(){e.classList.add('done')},1400)}
if(reduce||!('IntersectionObserver' in window)){els.forEach(function(e){e.classList.add('in','done')})}
else{var io=new IntersectionObserver(function(list){list.forEach(function(x){if(x.isIntersecting){finish(x.target);io.unobserve(x.target)}})},{threshold:.14,rootMargin:'0px 0px -6% 0px'});els.forEach(function(e){io.observe(e)})}
var drawn=[].slice.call(document.querySelectorAll('.sig,[data-fill]'));var par=[].slice.call(document.querySelectorAll('[data-par]'));
if(!reduce&&window.matchMedia('(hover: hover)').matches){document.querySelectorAll('.spot').forEach(function(el){el.addEventListener('pointermove',function(ev){var r=el.getBoundingClientRect();el.style.setProperty('--mx',(ev.clientX-r.left)+'px');el.style.setProperty('--my',(ev.clientY-r.top)+'px')})})}
var score=document.querySelector('[data-count]');
if(score&&!reduce&&'IntersectionObserver' in window){var goal=parseFloat(score.getAttribute('data-count'));var dec=(score.getAttribute('data-count').split(/[.,]/)[1]||'').length;var sep=score.getAttribute('data-count').indexOf(',')>-1?',':'.';
 var so=new IntersectionObserver(function(l){if(!l[0].isIntersecting)return;so.disconnect();var t0=performance.now();(function step(t){var k=Math.min(1,(t-t0)/1200);k=1-Math.pow(1-k,3);score.textContent=(goal*k).toFixed(dec).replace('.',sep);if(k<1)requestAnimationFrame(step)})(t0)},{threshold:.5});so.observe(score)}var last=[];var ticking=false;
function frame(){ticking=false;var vh=window.innerHeight;
 header.classList.toggle('solid',header.hasAttribute('data-keep')||window.scrollY>40);
 par.forEach(function(el){var r=el.getBoundingClientRect();var p=reduce?0:Math.min(1,Math.max(0,(vh-r.top)/(vh+r.height)));el.style.setProperty('--p',Math.round(p*300)/300)});
 drawn.forEach(function(el,i){var r=el.getBoundingClientRect();var p=reduce?1:Math.min(1,Math.max(0,(vh-r.top)/(vh*0.7)));p=Math.round(p*200)/200;if(p!==last[i]){last[i]=p;el.style.setProperty('--p',p)}});}
function onScroll(){if(!ticking){ticking=true;requestAnimationFrame(frame)}}
addEventListener('scroll',onScroll,{passive:true});addEventListener('resize',onScroll);frame();
document.addEventListener('visibilitychange',function(){document.body.classList.toggle('paused',document.hidden)});
})();
</script>
</body>
</html>`;
}
