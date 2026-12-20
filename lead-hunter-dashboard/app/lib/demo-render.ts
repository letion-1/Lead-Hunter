// Turns a demo's content into one complete, self-contained web page (HTML and CSS).
// Every piece of text is escaped; links are only http(s), tel: and mailto:.
import type { DemoContent, Group, Language } from "./demo-site";

const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const telOf = (phone: string) => phone.replace(/[^\d+]/g, "");

type Look = { bg: string; ink: string; soft: string; accent: string; accentInk: string; dark: string; display: string; body: string; radius: string };
const LOOKS: Record<Group, Look> = {
  beauty: { bg: "#fbf7f4", ink: "#2b2024", soft: "#f3e8e3", accent: "#b76e79", accentInk: "#fff", dark: "#2b2024", display: "Playfair Display", body: "Inter", radius: "22px" },
  trades: { bg: "#f6f7f9", ink: "#14202e", soft: "#e8edf3", accent: "#e8742a", accentInk: "#fff", dark: "#14202e", display: "Montserrat", body: "Inter", radius: "10px" },
  food: { bg: "#fbf6ef", ink: "#2a1d14", soft: "#f2e6d6", accent: "#b5532c", accentInk: "#fff", dark: "#2a1d14", display: "Fraunces", body: "Inter", radius: "16px" },
  health: { bg: "#f5fafa", ink: "#10292c", soft: "#e2f0ef", accent: "#1f8a82", accentInk: "#fff", dark: "#10292c", display: "Manrope", body: "Inter", radius: "18px" },
  auto: { bg: "#f4f4f5", ink: "#151517", soft: "#e6e6e9", accent: "#d32f2f", accentInk: "#fff", dark: "#151517", display: "Oswald", body: "Inter", radius: "8px" },
  general: { bg: "#f7f6f2", ink: "#16213a", soft: "#ebe7dc", accent: "#b08a43", accentInk: "#fff", dark: "#16213a", display: "Manrope", body: "Inter", radius: "16px" },
};

const WORDS = {
  de: { services: "Leistungen", about: "Über uns", contact: "Kontakt", why: "Warum {name}", call: "Anrufen", route: "Route planen", write: "E-Mail schreiben",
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
    busy: "Es sind gerade sehr viele Anfragen eingegangen. Bitte versuchen Sie es später noch einmal oder buchen Sie einen Termin.", previewForm: "In der Vorschau ist das Formular ausgeschaltet." },
  en: { services: "Services", about: "About us", contact: "Contact", why: "Why {name}", call: "Call", route: "Get directions", write: "Send an email",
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
    busy: "We've had a lot of requests just now. Please try again later, or book a call.", previewForm: "The form is switched off in the preview." },
};

/** The "Make this website mine" part: a form posting to `action`, and the booking link. */
export type OwnerOptions = { action: string; booking?: string; result?: "sent" | "invalid" | "busy"; disabled?: boolean };

function ownerSection(content: DemoContent, w: typeof WORDS.en, owner: OwnerOptions): string {
  const book = /^https?:\/\//.test(owner.booking || "") ? owner.booking as string : "";
  const off = owner.disabled ? " disabled" : "";
  const radios = (field: string, options: Record<string, string>, checked: string) => Object.entries(options).map(([value, label]) =>
    `<label class="choice"><input type="radio" name="${field}" value="${value}"${value === checked ? " checked" : ""}${off}><span>${esc(label)}</span></label>`).join("");
  const message = owner.result === "sent" ? `<p class="form-note ok" role="status">${esc(w.sent)}</p>`
    : owner.result ? `<p class="form-note bad" role="alert">${esc(owner.result === "busy" ? w.busy : w.invalid)}</p>` : "";
  const form = owner.result === "sent" ? "" : `<form class="mine-form" method="post" action="${esc(owner.action)}#mine">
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

export function renderDemo(content: DemoContent, options: { language: Language; agency: string; preview?: boolean; owner?: OwnerOptions }): string {
  const look = LOOKS[content.group] || LOOKS.general;
  const w = WORDS[options.language] || WORDS.en;
  const name = esc(content.name);
  const tel = telOf(content.phone);
  const mapsQuery = encodeURIComponent(`${content.name}, ${content.address}`);
  const route = content.maps_url || `https://www.google.com/maps/search/?api=1&query=${mapsQuery}`;
  const [hero, about, ...gallery] = content.photos;
  const fonts = [...new Set([look.display, look.body])].map(f => `family=${f.replace(/ /g, "+")}:wght@400;500;600;700;800`).join("&");
  const banner = (options.preview ? w.preview + " " : "") + w.demo.replace("{agency}", options.agency).replace("{name}", content.name);
  const callButton = (cls: string, label = content.cta_label) => tel ? `<a class="${cls}" href="tel:${esc(tel)}">${esc(label)}</a>` : `<a class="${cls}" href="#kontakt">${esc(label)}</a>`;
  const stars = content.rating ? `<div class="rating"><span class="stars" aria-hidden="true">★★★★★</span><strong>${esc(content.rating)}</strong><span>${content.reviews ? `${esc(content.reviews)} ${w.reviews}` : w.reviews}</span></div>` : "";

  return `<!DOCTYPE html>
<html lang="${options.language}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<title>${name}${content.tagline ? ` | ${esc(content.tagline)}` : ""}</title>
<meta name="description" content="${esc(content.intro)}">
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?${fonts}&display=swap">
<style>
:root{--bg:${look.bg};--ink:${look.ink};--soft:${look.soft};--accent:${look.accent};--accent-ink:${look.accentInk};--dark:${look.dark};--r:${look.radius};
--display:'${look.display}',Georgia,serif;--body:'${look.body}',system-ui,-apple-system,'Segoe UI',sans-serif}
*{box-sizing:border-box}html{scroll-behavior:smooth}body{margin:0;background:var(--bg);color:var(--ink);font:400 17px/1.6 var(--body);-webkit-font-smoothing:antialiased}
a{color:inherit}img{max-width:100%;display:block}
.wrap{width:min(1120px,100% - 40px);margin:0 auto}
.demo-bar{background:#111;color:#f5f5f5;font-size:13px;line-height:1.4;padding:9px 20px;text-align:center}
header{position:sticky;top:0;z-index:5;background:color-mix(in srgb,var(--bg) 88%,transparent);backdrop-filter:saturate(160%) blur(14px);-webkit-backdrop-filter:saturate(160%) blur(14px);border-bottom:1px solid color-mix(in srgb,var(--ink) 8%,transparent)}
.nav{display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:68px}
.logo{font:700 20px/1.1 var(--display);letter-spacing:-.01em;text-decoration:none}
.links{display:flex;gap:26px;align-items:center;font-size:15px;font-weight:500}.links a{text-decoration:none;opacity:.8}.links a:hover{opacity:1}
.btn{display:inline-flex;align-items:center;justify-content:center;gap:8px;min-height:48px;padding:0 24px;border-radius:999px;background:var(--accent);color:var(--accent-ink);font-weight:600;text-decoration:none;border:0;transition:transform .2s,box-shadow .2s}
.btn:hover{transform:translateY(-1px);box-shadow:0 10px 30px color-mix(in srgb,var(--accent) 35%,transparent)}
.btn.ghost{background:transparent;color:inherit;border:1.5px solid currentColor}.btn.small{min-height:40px;padding:0 18px;font-size:15px}
.hero{position:relative;overflow:hidden;color:#fff;background:var(--dark)}
.hero.nophoto{background:radial-gradient(circle at 82% 28%,color-mix(in srgb,var(--accent) 55%,transparent) 0,transparent 42%),radial-gradient(circle at 65% 90%,color-mix(in srgb,var(--accent) 25%,transparent) 0,transparent 38%),var(--dark)}
.hero .bgimg{position:absolute;inset:0;width:100%;height:100%;object-fit:cover;opacity:.55}
.hero::after{content:"";position:absolute;inset:0;background:linear-gradient(100deg,color-mix(in srgb,var(--dark) 92%,transparent) 0%,color-mix(in srgb,var(--dark) 55%,transparent) 60%,transparent 100%)}
.hero .wrap{position:relative;z-index:1;padding:110px 0 120px;max-width:1120px}
.eyebrow{display:inline-block;font-size:13px;font-weight:600;letter-spacing:.14em;text-transform:uppercase;color:color-mix(in srgb,var(--accent) 60%,#fff);margin-bottom:18px}
h1,h2,h3{font-family:var(--display);line-height:1.1;letter-spacing:-.02em;margin:0}
h1{font-size:clamp(40px,6.5vw,76px);font-weight:700;max-width:14ch}
.hero p{font-size:clamp(17px,2vw,20px);max-width:52ch;opacity:.92;margin:22px 0 34px}
.cta{display:flex;flex-wrap:wrap;gap:12px}.hero .btn.ghost{color:#fff}
.rating{display:inline-flex;align-items:center;gap:10px;margin-top:34px;padding:10px 16px;border-radius:999px;background:rgba(255,255,255,.12);backdrop-filter:blur(8px);font-size:15px}
.stars{color:#ffc94d;letter-spacing:2px}
section{padding:96px 0}.alt{background:var(--soft)}
.head{max-width:640px;margin-bottom:44px}.head h2{font-size:clamp(30px,4vw,46px)}.head p{opacity:.75;margin:14px 0 0}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:18px}
.card{background:var(--bg);border-radius:var(--r);padding:28px;border:1px solid color-mix(in srgb,var(--ink) 7%,transparent);transition:transform .25s,box-shadow .25s}
.alt .card{background:#fff}
.card:hover{transform:translateY(-3px);box-shadow:0 20px 50px color-mix(in srgb,var(--ink) 10%,transparent)}
.num{display:inline-grid;place-items:center;width:40px;height:40px;border-radius:12px;background:color-mix(in srgb,var(--accent) 14%,transparent);color:var(--accent);font-weight:700;margin-bottom:18px}
.card h3{font-size:21px;margin-bottom:8px}.card p{margin:0;opacity:.78;font-size:16px}
.split{display:grid;grid-template-columns:1.05fr .95fr;gap:56px;align-items:center}
.split img{width:100%;aspect-ratio:4/3;object-fit:cover;border-radius:var(--r)}
.placeholder{aspect-ratio:4/3;border-radius:var(--r);background:linear-gradient(135deg,var(--accent),var(--dark))}
.split p{font-size:18px;opacity:.85}
.reasons{display:grid;grid-template-columns:repeat(3,1fr);gap:28px;margin-top:36px}
.reasons div{border-top:2px solid var(--accent);padding-top:16px}.reasons h3{font-size:19px;margin-bottom:6px}.reasons p{margin:0;opacity:.75;font-size:16px}
.gallery{display:grid;grid-template-columns:repeat(3,1fr);gap:14px}.gallery img{width:100%;aspect-ratio:1;object-fit:cover;border-radius:var(--r)}
.contact{display:grid;grid-template-columns:.9fr 1.1fr;gap:40px;align-items:stretch}
.info{display:grid;gap:22px;align-content:start}.info small{display:block;font-size:13px;font-weight:600;letter-spacing:.1em;text-transform:uppercase;opacity:.55;margin-bottom:4px}
.info a,.info span{font-size:19px;font-weight:500;text-decoration:none}
.map{width:100%;min-height:340px;border:0;border-radius:var(--r);background:var(--soft)}
footer{background:var(--dark);color:rgba(255,255,255,.75);padding:36px 0 110px;font-size:14px}
footer .wrap{display:flex;flex-wrap:wrap;justify-content:space-between;gap:12px}footer a{color:#fff}
.mine{background:var(--dark);color:#fff}.mine h2{font-size:clamp(30px,4vw,46px);margin-bottom:14px}.mine p{opacity:.85;max-width:44ch;margin:0 0 26px}
.mine-grid{display:grid;grid-template-columns:.9fr 1.1fr;gap:48px;align-items:start}.mine .btn.ghost{color:#fff}
.mine-form{display:grid;gap:16px;background:rgba(255,255,255,.06);border:1px solid rgba(255,255,255,.14);border-radius:var(--r);padding:28px}
.mine-form label{display:grid;gap:6px;font-size:14px;font-weight:500}.mine-form label>span,.mine-form legend{opacity:.85}
.mine-form input:not([type=radio]),.mine-form textarea{font:inherit;color:inherit;background:rgba(255,255,255,.08);border:1px solid rgba(255,255,255,.22);border-radius:10px;padding:12px 14px;width:100%}
.mine-form input:focus,.mine-form textarea:focus{outline:2px solid var(--accent);outline-offset:1px}
.mine-form fieldset{border:0;padding:0;margin:0;display:flex;flex-wrap:wrap;gap:8px}.mine-form legend{font-size:14px;font-weight:500;margin-bottom:8px;padding:0}
.choice{display:inline-flex!important;align-items:center;gap:8px!important;padding:9px 14px;border:1px solid rgba(255,255,255,.22);border-radius:999px;cursor:pointer}
.choice:has(input:checked){background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}.choice input{accent-color:var(--accent);margin:0}
.row2{display:grid;grid-template-columns:1fr 1fr;gap:16px}.hp{position:absolute!important;left:-9999px;width:1px;height:1px;overflow:hidden}
.form-note{padding:16px 18px;border-radius:12px;margin:0 0 14px}.form-note.ok{background:rgba(80,200,120,.18)}.form-note.bad{background:rgba(255,90,90,.2)}
.form-hint{opacity:.7;font-size:13px}.demo-bar a{color:#fff;font-weight:600;margin-left:6px}
.mobile-call{display:none}
.reveal{opacity:0;transform:translateY(18px);transition:opacity .7s ease,transform .7s ease}.reveal.in{opacity:1;transform:none}
@media (max-width:820px){.links a:not(.btn){display:none}.split,.contact,.mine-grid,.row2{grid-template-columns:1fr}.reasons{grid-template-columns:1fr}.gallery{grid-template-columns:1fr 1fr}
section{padding:70px 0}.hero .wrap{padding:80px 0 90px}
.mobile-call{display:flex;position:fixed;left:16px;right:16px;bottom:16px;z-index:9;box-shadow:0 12px 30px rgba(0,0,0,.25)}}
@media (prefers-reduced-motion:reduce){.reveal{opacity:1;transform:none;transition:none}html{scroll-behavior:auto}}
</style>
</head>
<body>
<div class="demo-bar" role="note">${esc(banner)}${options.owner ? ` <a href="#mine">${esc(w.mineLink)} →</a>` : ""}</div>
<header><div class="wrap nav">
  <a class="logo" href="#top">${name}</a>
  <nav class="links" aria-label="Menu"><a href="#leistungen">${w.services}</a><a href="#ueber-uns">${w.about}</a><a href="#kontakt">${w.contact}</a>${callButton("btn small", tel ? w.call : content.cta_label)}</nav>
</div></header>
<main id="top">
<section class="hero${hero ? "" : " nophoto"}">
  ${hero ? `<img class="bgimg" src="${esc(hero.url)}" alt="">` : ""}
  <div class="wrap">
    <span class="eyebrow">${esc(content.tagline)}</span>
    <h1>${esc(content.headline)}</h1>
    <p>${esc(content.intro)}</p>
    <div class="cta">${callButton("btn")}<a class="btn ghost" href="${esc(route)}" target="_blank" rel="noopener">${w.route}</a></div>
    ${stars}
  </div>
</section>
<section id="leistungen"><div class="wrap">
  <div class="head reveal"><h2>${w.services}</h2></div>
  <div class="grid">${content.services.map((s, i) => `<article class="card reveal"><span class="num">${String(i + 1).padStart(2, "0")}</span><h3>${esc(s.title)}</h3><p>${esc(s.text)}</p></article>`).join("")}</div>
</div></section>
<section id="ueber-uns" class="alt"><div class="wrap">
  <div class="split">
    <div class="reveal"><h2 style="font-size:clamp(30px,4vw,46px)">${w.about}</h2><p>${esc(content.about)}</p>${callButton("btn")}</div>
    <div class="reveal">${about ? `<img src="${esc(about.url)}" alt="${esc(about.alt)}" loading="lazy">` : `<div class="placeholder" aria-hidden="true"></div>`}</div>
  </div>
  <div class="reasons">${content.reasons.map(r => `<div class="reveal"><h3>${esc(r.title)}</h3><p>${esc(r.text)}</p></div>`).join("")}</div>
</div></section>
${gallery.length >= 3 ? `<section><div class="wrap"><div class="head reveal"><h2>${w.gallery}</h2></div><div class="gallery">${gallery.slice(0, 3).map(p => `<img class="reveal" src="${esc(p.url)}" alt="${esc(p.alt)}" loading="lazy">`).join("")}</div></div></section>` : ""}
<section id="kontakt" class="alt"><div class="wrap">
  <div class="head reveal"><h2>${w.contact}</h2></div>
  <div class="contact">
    <div class="info reveal">
      ${content.phone ? `<div><small>${w.phone}</small><a href="tel:${esc(tel)}">${esc(content.phone)}</a></div>` : ""}
      ${content.email ? `<div><small>${w.email}</small><a href="mailto:${esc(content.email)}">${esc(content.email)}</a></div>` : ""}
      ${content.address ? `<div><small>${w.address}</small><span>${esc(content.address)}</span></div>` : ""}
      <div class="cta">${callButton("btn")}<a class="btn ghost" href="${esc(route)}" target="_blank" rel="noopener">${w.route}</a></div>
    </div>
    ${content.address ? `<iframe class="map reveal" title="Map" loading="lazy" referrerpolicy="no-referrer-when-downgrade" src="https://www.google.com/maps?q=${mapsQuery}&amp;output=embed"></iframe>` : ""}
  </div>
</div></section>
${options.owner ? ownerSection(content, w, options.owner) : ""}
</main>
<footer><div class="wrap"><span>© ${new Date().getFullYear()} ${name}</span><span>${content.photos.length ? `${w.photos}: ${content.photos.filter(p => p.credit).slice(0, 3).map(p => p.credit_url ? `<a href="${esc(p.credit_url)}" target="_blank" rel="noopener">${esc(p.credit)}</a>` : esc(p.credit)).join(", ")} / Pexels · ` : ""}${esc(options.agency)}</span></div></footer>
${callButton("btn mobile-call")}
<script>
(function(){var els=document.querySelectorAll('.reveal');if(!('IntersectionObserver' in window)){els.forEach(function(e){e.classList.add('in')});return}
var io=new IntersectionObserver(function(entries){entries.forEach(function(e){if(e.isIntersecting){e.target.classList.add('in');io.unobserve(e.target)}})},{threshold:.12});
els.forEach(function(e){io.observe(e)})})();
</script>
</body>
</html>`;
}
