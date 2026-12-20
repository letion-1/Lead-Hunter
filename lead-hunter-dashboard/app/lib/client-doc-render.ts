// Websites service, Phase 4: the page of one proposal or invoice, branded with your logo.
// The same HTML is the preview on the dashboard and the public link the customer opens,
// and it prints cleanly on A4, so "Print / Save as PDF" gives the PDF.
import type { ClientDoc, Issuer, Language } from "../client-docs";
import { totals } from "../client-docs";

export type RenderOptions = {
  logo: string;            // data: URI, or "" for the name in letters
  agency: string;
  issuer: Issuer;          // used when the document has none frozen yet (drafts, proposals)
  preview?: boolean;       // dashboard preview: shows "Draft" and no Accept form
  accept?: { action: string; result?: "accepted" | "invalid" | "" };
};

const esc = (value: unknown) => String(value ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));
const para = (value: string) => esc(value).replace(/\n/g, "<br>");

const L = {
  de: {
    proposal: "Angebot", invoice: "Rechnung", number: "Nummer", date: "Datum", validUntil: "Gültig bis", due: "Zahlbar bis", period: "Leistungszeitraum",
    pos: "Pos.", item: "Leistung", qty: "Menge", unit: "Einzelpreis", total: "Gesamt", net: "Summe netto", vat: (r: number) => `Umsatzsteuer ${r} %`,
    gross: "Gesamtbetrag", smallBiz: "Gemäß § 19 UStG wird keine Umsatzsteuer berechnet.", monthly: "Danach monatlich", monthlyNote: "netto, monatlich kündbar, Abrechnung ab dem Folgemonat",
    pay: (due: string) => `Bitte überweisen Sie den Gesamtbetrag bis zum ${due} unter Angabe der Rechnungsnummer.`, bank: "Bankverbindung", taxId: "Steuernummer / USt-IdNr.",
    to: "An", print: "Drucken / als PDF speichern", draft: "Entwurf", accept: "Angebot annehmen", acceptName: "Ihr Name", acceptCheck: "Ich nehme dieses Angebot verbindlich an.",
    accepted: (when: string, who: string) => `Angenommen am ${when}${who ? ` von ${who}` : ""}. Vielen Dank, wir melden uns in Kürze.`, invalid: "Bitte geben Sie Ihren Namen ein und setzen Sie den Haken.",
    paid: "Bezahlt", thanks: "Vielen Dank für Ihr Vertrauen.", email: "E-Mail",
  },
  en: {
    proposal: "Proposal", invoice: "Invoice", number: "Number", date: "Date", validUntil: "Valid until", due: "Due", period: "Service period",
    pos: "#", item: "Item", qty: "Qty", unit: "Unit price", total: "Total", net: "Net total", vat: (r: number) => `VAT ${r}%`,
    gross: "Total due", smallBiz: "No VAT charged under § 19 UStG (small business).", monthly: "Then monthly", monthlyNote: "net, cancel any month, billed from the next month",
    pay: (due: string) => `Please pay the total by ${due}, quoting the invoice number.`, bank: "Bank details", taxId: "Tax number / VAT ID",
    to: "To", print: "Print / save as PDF", draft: "Draft", accept: "Accept proposal", acceptName: "Your name", acceptCheck: "I accept this proposal.",
    accepted: (when: string, who: string) => `Accepted on ${when}${who ? ` by ${who}` : ""}. Thank you, we will be in touch shortly.`, invalid: "Please enter your name and tick the box.",
    paid: "Paid", thanks: "Thank you for your trust.", email: "Email",
  },
} as const;

export function formatMoney(amount: number, language: Language): string {
  return new Intl.NumberFormat(language === "de" ? "de-DE" : "en-IE", { style: "currency", currency: "EUR" }).format(amount);
}
export function formatDate(iso: string, language: Language): string {
  const date = new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat(language === "de" ? "de-DE" : "en-GB", { day: "2-digit", month: language === "de" ? "2-digit" : "short", year: "numeric", timeZone: "Europe/Berlin" }).format(date);
}
const addDays = (iso: string, days: number) => new Date(new Date(iso.length === 10 ? `${iso}T12:00:00Z` : iso).getTime() + days * 86400_000).toISOString();

export function renderClientDoc(doc: ClientDoc, options: RenderOptions): string {
  const lang = doc.language;
  const t = L[lang];
  const sums = totals(doc.data);
  const issuer = doc.data.issuer || options.issuer;
  const [issuerName, ...issuerAddress] = issuer.lines.length ? issuer.lines : [options.agency];
  const isInvoice = doc.kind === "invoice";
  const dated = isInvoice ? (doc.data.issue_date || new Date().toISOString().slice(0, 10)) : (doc.approved_at || doc.created_at);
  const customer = doc.data.customer;
  const title = `${isInvoice ? t.invoice : t.proposal}${doc.number ? ` ${doc.number}` : ""}`;

  const meta: [string, string][] = [
    [t.date, formatDate(dated, lang)],
    ...(isInvoice ? [[t.period, doc.data.service_period] as [string, string], [t.due, formatDate(addDays(dated, doc.data.due_days), lang)] as [string, string]]
      : [[t.validUntil, formatDate(addDays(dated, doc.data.valid_days), lang)] as [string, string]]),
  ].filter(([, value]) => value) as [string, string][];

  const rows = doc.data.items.map((item, index) => `<tr>
      <td class="pos">${index + 1}</td>
      <td><strong>${esc(item.title)}</strong>${item.detail ? `<span class="detail">${para(item.detail)}</span>` : ""}</td>
      <td class="num">${esc(String(item.qty).replace(".", lang === "de" ? "," : "."))}</td>
      <td class="num">${formatMoney(item.price, lang)}</td>
      <td class="num">${formatMoney(item.qty * item.price, lang)}</td></tr>`).join("");

  const totalsHtml = `<table class="totals">
      <tr><td>${t.net}</td><td class="num">${formatMoney(sums.net, lang)}</td></tr>
      ${doc.data.small_business ? "" : `<tr><td>${t.vat(doc.data.vat_rate)}</td><td class="num">${formatMoney(sums.vat, lang)}</td></tr>`}
      <tr class="grand"><td>${t.gross}</td><td class="num">${formatMoney(doc.data.small_business ? sums.net : sums.gross, lang)}</td></tr>
      ${!isInvoice && doc.data.care ? `<tr class="care"><td>${t.monthly}: ${esc(doc.data.care.label)}<small>${t.monthlyNote}</small></td><td class="num">${formatMoney(doc.data.care.monthly, lang)}</td></tr>` : ""}
    </table>
    ${doc.data.small_business ? `<p class="small-biz">${t.smallBiz}</p>` : ""}`;

  const due = formatDate(addDays(dated, doc.data.due_days), lang);
  const payment = isInvoice ? `<section class="pay"><p>${esc(t.pay(due))}</p>${issuer.bank.length ? `<p><span class="label">${t.bank}</span>${issuer.bank.map(esc).join("<br>")}</p>` : ""}</section>` : "";

  let acceptHtml = "";
  if (!isInvoice && options.accept && !options.preview) {
    if (doc.status === "ACCEPTED") acceptHtml = `<section class="accept done" id="accept"><p>✓ ${esc(t.accepted(formatDate(doc.accepted_at, lang), doc.accepted_by))}</p></section>`;
    else acceptHtml = `<form class="accept no-print" id="accept" method="post" action="${esc(options.accept.action)}">
        ${options.accept.result === "invalid" ? `<p class="error">${t.invalid}</p>` : ""}
        <label>${t.acceptName}<input name="name" required maxlength="120" autocomplete="name"></label>
        <label class="check"><input type="checkbox" name="agree" value="1" required> ${t.acceptCheck}</label>
        <button type="submit">${t.accept}</button>
      </form>`;
  }
  const stamp = doc.status === "PAID" ? `<div class="stamp">${t.paid}</div>` : options.preview && doc.status === "DRAFT" ? `<div class="stamp draft">${t.draft}</div>` : "";
  const brand = options.logo ? `<img class="logo" src="${esc(options.logo)}" alt="${esc(options.agency)}">` : `<div class="wordmark">${esc(options.agency)}</div>`;

  return `<!DOCTYPE html><html lang="${lang}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>${esc(title)} · ${esc(options.agency)}</title>
<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Cormorant+Garamond:wght@500;600&family=DM+Sans:wght@400;500;700&display=swap" rel="stylesheet">
<style>
:root{--navy:#101d32;--gold:#b8975a;--gold-soft:#e9dcc3;--ink:#1d2433;--muted:#6b7280;--line:#e6e1d8;--paper:#fff;--page:#f4efe7}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--page);color:var(--ink);font:14px/1.55 "DM Sans",system-ui,-apple-system,Segoe UI,sans-serif}
.bar{max-width:820px;margin:0 auto;padding:18px 20px 0;display:flex;justify-content:flex-end;gap:10px}
.bar button{font:inherit;font-weight:600;border:0;border-radius:999px;padding:10px 18px;background:var(--navy);color:#fff;cursor:pointer}
.sheet{position:relative;max-width:820px;margin:16px auto 40px;background:var(--paper);padding:56px 60px 44px;border-radius:6px;box-shadow:0 1px 2px rgba(16,29,50,.06),0 12px 40px rgba(16,29,50,.08);overflow:hidden}
.sheet:before{content:"";position:absolute;left:0;right:0;top:0;height:5px;background:linear-gradient(90deg,var(--navy) 0 70%,var(--gold) 70%)}
header{display:flex;justify-content:space-between;align-items:flex-start;gap:24px}
.logo{height:124px;width:auto;display:block}
.wordmark{font:600 28px/1 "Cormorant Garamond",Georgia,serif;letter-spacing:.18em;text-transform:uppercase;color:var(--navy)}
.from{text-align:right;color:var(--muted);font-size:12.5px;line-height:1.5}.from strong{color:var(--navy);font-size:13.5px}
.sender-line{margin-top:34px;font-size:10.5px;color:var(--muted);border-bottom:1px solid var(--line);padding-bottom:3px;display:inline-block}
.head{display:flex;justify-content:space-between;gap:32px;margin-top:8px}
.to{min-width:0}.to p{margin:6px 0 0}
.meta{border-collapse:collapse;font-size:13px;align-self:flex-end}.meta td{padding:2px 0 2px 18px}.meta td:first-child{color:var(--muted);padding-left:0}
h1{font:600 34px/1.1 "Cormorant Garamond",Georgia,serif;color:var(--navy);margin:40px 0 6px;letter-spacing:.01em}
.rule{width:64px;height:2px;background:var(--gold);margin:0 0 22px}
.intro{margin:0 0 22px;max-width:62ch}
table.items{width:100%;border-collapse:collapse;margin-top:6px}
.items th{font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);font-weight:600;text-align:left;border-bottom:1.5px solid var(--navy);padding:8px 6px}
.items td{border-bottom:1px solid var(--line);padding:12px 6px;vertical-align:top}
.items .detail{display:block;color:var(--muted);font-size:12.5px;margin-top:3px}
.num{text-align:right;white-space:nowrap}.items th.num{text-align:right}.pos{width:36px;color:var(--muted)}
.totals{margin:14px 0 0 auto;border-collapse:collapse;min-width:300px}.totals td{padding:5px 6px}
.totals .grand td{border-top:1.5px solid var(--navy);font-weight:700;color:var(--navy);font-size:16px;padding-top:9px}
.totals .care td{color:var(--navy);padding-top:12px}.totals small{display:block;color:var(--muted);font-size:11.5px}
.small-biz{text-align:right;color:var(--muted);font-size:12px;margin:6px 6px 0}
.notes{margin-top:26px;padding:14px 16px;background:#faf7f1;border-left:3px solid var(--gold);border-radius:3px}
.pay{margin-top:26px}.pay p{margin:0 0 10px}.label{display:block;font-size:11px;letter-spacing:.08em;text-transform:uppercase;color:var(--muted);font-weight:600}
.thanks{margin-top:26px;font:500 18px/1.3 "Cormorant Garamond",Georgia,serif;color:var(--navy)}
footer{margin-top:40px;padding-top:14px;border-top:1px solid var(--line);display:flex;flex-wrap:wrap;gap:6px 26px;font-size:11px;color:var(--muted)}
.accept{margin-top:30px;padding:20px;border:1px solid var(--gold-soft);border-radius:10px;background:#fcfaf6;display:grid;gap:12px;max-width:460px}
.accept label{display:grid;gap:5px;font-weight:600;color:var(--navy)}.accept input[name=name]{font:inherit;padding:10px 12px;border:1px solid #d6cfc2;border-radius:8px}
.accept .check{display:flex;gap:8px;align-items:center;font-weight:500;color:var(--ink)}
.accept button{font:inherit;font-weight:700;border:0;border-radius:999px;padding:12px 20px;background:var(--gold);color:var(--navy);cursor:pointer;justify-self:start}
.accept.done{color:var(--navy);font-weight:600}.error{color:#a12a2a;margin:0}
.stamp{position:absolute;top:150px;right:-6px;transform:rotate(8deg);border:2.5px solid #2f7a4f;color:#2f7a4f;font-weight:700;letter-spacing:.14em;text-transform:uppercase;padding:6px 16px;border-radius:6px;opacity:.8}
.stamp.draft{border-color:#b8975a;color:#b8975a}
@media (max-width:640px){.sheet{padding:40px 22px 30px;margin:10px 8px 30px}header,.head{flex-direction:column}.from{text-align:left}.logo{height:84px}.items .pos{display:none}.totals{min-width:0;width:100%}}
@page{size:A4;margin:14mm 14mm 16mm}
@media print{body{background:#fff}.no-print,.bar{display:none!important}.sheet{box-shadow:none;margin:0;padding:0;max-width:none;border-radius:0}.sheet:before{display:none}.items tr{break-inside:avoid}}
</style></head><body>
<div class="bar no-print"><button type="button" onclick="window.print()">${t.print}</button></div>
<main class="sheet">
${stamp}
<header>${brand}<div class="from"><strong>${esc(issuerName)}</strong><br>${issuerAddress.map(esc).join("<br>")}</div></header>
<div class="sender-line">${esc([issuerName, ...issuerAddress].join(" · "))}</div>
<div class="head">
  <div class="to">${customer.company ? `<strong>${esc(customer.company)}</strong><br>` : ""}${customer.name ? `${esc(customer.name)}<br>` : ""}${para(customer.address)}</div>
  <table class="meta">${meta.map(([k, v]) => `<tr><td>${esc(k)}</td><td>${esc(v)}</td></tr>`).join("")}</table>
</div>
<h1>${esc(title)}</h1><div class="rule"></div>
${doc.data.intro ? `<p class="intro">${para(doc.data.intro)}</p>` : ""}
<table class="items"><thead><tr><th class="pos">${t.pos}</th><th>${t.item}</th><th class="num">${t.qty}</th><th class="num">${t.unit}</th><th class="num">${t.total}</th></tr></thead><tbody>${rows}</tbody></table>
${totalsHtml}
${doc.data.notes ? `<div class="notes">${para(doc.data.notes)}</div>` : ""}
${payment}
${acceptHtml}
<p class="thanks">${t.thanks}</p>
<footer><span>${esc([issuerName, ...issuerAddress].join(", "))}</span>${issuer.tax_id ? `<span>${t.taxId}: ${esc(issuer.tax_id)}</span>` : ""}${isInvoice && issuer.bank.length ? `<span>${issuer.bank.map(esc).join(" · ")}</span>` : ""}</footer>
</main></body></html>`;
}
