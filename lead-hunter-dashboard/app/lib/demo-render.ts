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
    demo: "Entwurf: Diese Website hat {agency} als Vorschlag für {name} gestaltet. Sie ist noch nicht online.", preview: "Vorschau: nur Sie sehen diese Seite, bis Sie sie freigeben." },
  en: { services: "Services", about: "About us", contact: "Contact", why: "Why {name}", call: "Call", route: "Get directions", write: "Send an email",
    reviews: "Google reviews", address: "Address", phone: "Phone", email: "Email", gallery: "A look inside", photos: "Photos",
    demo: "Demo: {agency} designed this website as a proposal for {name}. It is not live yet.", preview: "Preview: only you can see this page until you approve it." },
};

export function renderDemo(content: DemoContent, options: { language: Language; agency: string; preview?: boolean }): string {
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
.mobile-call{display:none}
.reveal{opacity:0;transform:translateY(18px);transition:opacity .7s ease,transform .7s ease}.reveal.in{opacity:1;transform:none}
@media (max-width:820px){.links a:not(.btn){display:none}.split,.contact{grid-template-columns:1fr}.reasons{grid-template-columns:1fr}.gallery{grid-template-columns:1fr 1fr}
section{padding:70px 0}.hero .wrap{padding:80px 0 90px}
.mobile-call{display:flex;position:fixed;left:16px;right:16px;bottom:16px;z-index:9;box-shadow:0 12px 30px rgba(0,0,0,.25)}}
@media (prefers-reduced-motion:reduce){.reveal{opacity:1;transform:none;transition:none}html{scroll-behavior:auto}}
</style>
</head>
<body>
<div class="demo-bar" role="note">${esc(banner)}</div>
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
