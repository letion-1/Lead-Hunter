// Websites service, Phase 3: the first email to a business that needs a website.
//
// It is separate from the AI video emails: it opens with one checkable thing about their
// website (or that they have none), links the demo website Lead Hunter made for them,
// and offers the booking link. It is saved as a normal outreach draft (service
// web_development), so it is approved and sent exactly like every other email: one
// person approves each one, and the send checks, daily limit and opt-out line all apply.
import { createHash } from "node:crypto";
import { usableEmails } from "./email-quality";
import { greeting, shortName } from "./greeting";
import { cityOf } from "./demo-site";
import { OPT_OUT, signatureLines, type Draft, type Language } from "./outreach";
import type { Need } from "./website-need";

type LeadLike = { company?: string; email?: string; emails?: string; website?: string; address?: string };

/** The evidence key of a website email: the demo it links, pinned to the published content. */
export const demoEvidence = (slug: string, demoHash: string) => `demo:${slug}:${demoHash}`;
export const isDemoEvidence = (key: string) => key.startsWith("demo:");
export function parseDemoEvidence(key: string): { slug: string; hash: string } | null {
  const match = /^demo:([a-z0-9-]{3,60}):([a-f0-9]{8,64})$/.exec(key);
  return match ? { slug: match[1], hash: match[2] } : null;
}

/** Only an https (or http) address, with no spaces, or "". */
export function bookingLink(raw: string | undefined): string {
  const value = (raw || "").trim();
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) && !url.username && !url.password && !/\s/.test(value) ? url.toString() : "";
  } catch {
    return "";
  }
}

type Finding = { en: string; de: string };

/** One sentence about their website that the owner can check for themselves. */
export function websiteFinding(need: Pick<Need, "kind" | "problems">, siteLabel = ""): Finding {
  if (need.kind === "none") return {
    en: "Your listing there doesn't link to a website.",
    de: "In Ihrem Eintrag dort ist keine Website hinterlegt.",
  };
  if (need.kind === "social") return {
    en: `Your listing links to ${siteLabel || "a social media page"}, but not to a website of your own.`,
    de: `Ihr Eintrag verweist auf ${siteLabel || "eine Social-Media-Seite"}, aber nicht auf eine eigene Website.`,
  };
  if (need.kind === "google_site") return {
    en: "Your listing still links to a Google business site. Google switched those off in 2024, so the link no longer shows your page.",
    de: "Ihr Eintrag verweist noch auf eine Google-Unternehmenswebsite. Google hat diese 2024 abgeschaltet, deshalb zeigt der Link Ihre Seite nicht mehr.",
  };
  const top = need.problems[0];
  if (top?.id === "platform_page") {
    const brand = /on (.+?)'s site/.exec(top.label)?.[1] || "your brokerage";
    return {
      en: `Your listing links to your profile page on ${brand}'s website, but not to a website of your own.`,
      de: `Ihr Eintrag verweist auf Ihre Profilseite bei ${brand}, aber nicht auf eine eigene Website.`,
    };
  }
  const year = top?.id === "outdated" ? /\b(19|20)\d{2}\b/.exec(top.label)?.[0] : "";
  const lines: Record<string, Finding> = {
    broken: { en: "When I tried your website, it didn't open.", de: "Als ich Ihre Website aufrufen wollte, hat sie sich nicht geöffnet." },
    ssl_error: { en: "When I opened your website, the browser showed a security warning first.", de: "Beim Öffnen Ihrer Website hat der Browser zuerst eine Sicherheitswarnung angezeigt." },
    timeout: { en: "When I tried your website, it took too long to load and didn't open.", de: "Als ich Ihre Website aufrufen wollte, hat sie zu lange geladen und sich nicht geöffnet." },
    free_builder: { en: "Your website runs on a free website builder address.", de: "Ihre Website läuft unter der Adresse eines kostenlosen Baukastens." },
    not_mobile: { en: "When I looked at your website, it isn't set up for phones, where most people look things up now.", de: "Ihre Website ist nicht für Handys eingerichtet, und dort suchen heute die meisten." },
    slow_phone: { en: "When I checked your website, it was slow to load on a phone.", de: "Bei meinem Test hat Ihre Website auf dem Handy lange zum Laden gebraucht." },
    slow_load: { en: "When I checked your website, it was slow to load.", de: "Bei meinem Test hat Ihre Website lange zum Laden gebraucht." },
    outdated: year
      ? { en: `When I looked at your website, it seems to have been last updated in ${year}.`, de: `Ihre Website scheint zuletzt ${year} aktualisiert worden zu sein.` }
      : { en: "When I looked at your website, it seems a few years old.", de: "Ihre Website wirkt, als wäre sie schon ein paar Jahre alt." },
    no_https: { en: "Your website isn't on a secure (https) address, so browsers mark it as \"not secure\".", de: "Ihre Website hat keine sichere https-Adresse, deshalb markieren Browser sie als „nicht sicher“." },
    thin: { en: "When I looked at your website, there was very little information on it.", de: "Auf Ihrer Website steht bisher nur sehr wenig." },
    old_builder: { en: "Your website is built with an older website builder.", de: "Ihre Website ist mit einem älteren Baukasten gebaut." },
    no_form: { en: "Your website has no contact form for enquiries.", de: "Auf Ihrer Website gibt es kein Kontaktformular für Anfragen." },
  };
  return (top && lines[top.id]) || { en: "I had a look at your website and think it could do more for you.", de: "Ich habe mir Ihre Website angesehen und glaube, sie könnte mehr für Sie tun." };
}

export type WebsiteEmailInput = {
  lead: LeadLike; need: Pick<Need, "kind" | "problems">; siteLabel?: string; language: Language;
  demoUrl: string; demoSlug: string; demoHash: string; sender: string;
  booking?: string; workPage?: string; website?: string; signature?: string;
};

/** The draft (subject and body) of the first website email. Pure: easy to test. */
export function composeWebsiteEmail(input: WebsiteEmailInput): Draft {
  const { lead, language, demoUrl } = input;
  const name = shortName(lead.company || "") || (language === "de" ? "Ihr Unternehmen" : "your business");
  const city = cityOf(lead.address || "");
  const to = usableEmails([lead.email, lead.emails].filter(Boolean).join("; "), lead.website)[0] || "";
  const hello = greeting(lead, to, language);
  const finding = websiteFinding(input.need, input.siteLabel)[language];
  const booking = bookingLink(input.booking);
  const signature = signatureLines(input.sender, input.signature, input.website || "");
  const work = input.workPage ? [language === "de" ? `Weitere Web-Projekte: ${input.workPage}` : `More of our web work: ${input.workPage}`] : [];
  const body = language === "de" ? [
    hello, "",
    `Ich bin bei Google Maps auf ${name}${city ? ` in ${city}` : ""} gestoßen. ${finding}`, "",
    `Deshalb habe ich einen kostenlosen Entwurf gemacht, wie eine Website für ${name} aussehen könnte, mit den Angaben aus Ihrem Google-Eintrag:`,
    demoUrl, "",
    "Es ist nur ein Entwurf, und nur Sie haben den Link. Wenn er Ihnen gefällt, sagen Sie mir über den Button „Diese Website übernehmen“ auf der Seite, was anders sein soll. Den Rest erledige ich.", "",
    ...(booking ? [`Wenn Sie es lieber kurz besprechen möchten, können Sie hier einen Termin wählen: ${booking}`, ""] : []),
    "Viele Grüße", ...signature, ...work, "",
    OPT_OUT.de,
  ] : [
    hello, "",
    `I came across ${name}${city ? ` in ${city}` : ""} on Google Maps. ${finding}`, "",
    `So I put together a free draft of what a website for ${name} could look like, using the details from your Google listing:`,
    demoUrl, "",
    "It's only a draft, and only you have the link. If you like it, the \"Make this website mine\" button on the page lets you tell me what you'd change, and I'll take care of the rest.", "",
    ...(booking ? [`If it's easier to talk it through, you can pick a time for a short call here: ${booking}`, ""] : []),
    "Best regards", ...signature, ...work, "",
    OPT_OUT.en,
  ];
  const title = language === "de" ? `Ein Website-Entwurf für ${name}` : `A website draft for ${name}`;
  return {
    title: title.slice(0, 200), body: body.join("\n"), source_url: demoUrl, source_quote: finding,
    evidence_hash: demoEvidence(input.demoSlug, input.demoHash),
  };
}

/** The demo link written in a website email (so a follow-up can link it again), or "". */
export function demoLinkIn(body: string): string {
  return /https?:\/\/[^\s]+\/s\/[a-z0-9][a-z0-9-]{1,39}\/[a-z0-9-]{3,60}/.exec(body || "")?.[0] || "";
}

/** A short, non-reversible key for a visitor address, only used to slow down spam on the form. */
export const senderKey = (address: string) => createHash("sha256").update(`demo-form:${address}`).digest("hex").slice(0, 24);

export type ContactKit = { script: string[]; message: string };

/**
 * For a business with only a phone number: what to say when you call, and a short message to
 * send yourself (Instagram, Facebook, or by text once they said yes). Lead Hunter never sends
 * texts or WhatsApp messages itself. Pure: easy to test.
 */
export function contactKit(input: { company: string; address?: string; language: Language; need: Pick<Need, "kind" | "problems">;
  siteLabel?: string; demoUrl: string; booking?: string; sender: string; agency: string }): ContactKit {
  const de = input.language === "de";
  const name = shortName(input.company || "") || (de ? "Ihr Unternehmen" : "your business");
  const city = cityOf(input.address || "");
  const me = input.sender.trim() || (de ? "[Ihr Name]" : "[your name]");
  const finding = websiteFinding(input.need, input.siteLabel)[input.language];
  const booking = bookingLink(input.booking);
  const link = input.demoUrl || (de ? "[Link: erst die Demo veröffentlichen]" : "[link: publish the demo first]");
  const script = de ? [
    `„Guten Tag, hier ist ${me} von ${input.agency}. Spreche ich mit dem Inhaber oder der Inhaberin von ${name}?“`,
    `„Ich habe ${name} bei Google Maps gefunden. ${finding} Deshalb habe ich einen kostenlosen Entwurf für Ihre Website gemacht, mit den Angaben aus Ihrem Google-Eintrag.“`,
    "„Darf ich Ihnen den Link schicken? An welche E-Mail-Adresse oder Handynummer am besten?“",
    "Wenn ja: Adresse notieren (unten eintragen) und gleich danach die Nachricht schicken. Wenn nein: freundlich bedanken und nicht noch einmal anrufen.",
  ] : [
    `"Hi, this is ${me} from ${input.agency}. Am I speaking with the owner of ${name}?"`,
    `"I came across ${name} on Google Maps${city ? ` here in ${city}` : ""}. ${finding} So I put together a free draft of a website for you, using the details from your Google listing."`,
    "\"Can I send you the link? What's the best email or mobile number for it?\"",
    "If yes: note the address (add it below) and send the message right away. If no: thank them and don't call again.",
  ];
  const message = de ? [
    `Guten Tag, hier ist ${me} von ${input.agency}. ${finding} Ich habe deshalb einen kostenlosen Entwurf für eine Website von ${name} gemacht:`,
    link,
    `Nur ein Entwurf, unverbindlich. Wenn er Ihnen gefällt, sagen Sie mir über „Diese Website übernehmen“ auf der Seite, was anders sein soll.${booking ? ` Oder wählen Sie einen Termin: ${booking}` : ""}`,
    "Wenn Sie kein Interesse haben, sagen Sie es einfach, dann melde ich mich nicht mehr.",
  ].join("\n\n") : [
    `Hi, this is ${me} from ${input.agency}. ${finding} So I made a free draft of a website for ${name}:`,
    link,
    `It's only a draft, no obligation. If you like it, the "Make this website mine" button on the page lets you tell me what to change.${booking ? ` Or pick a time to talk: ${booking}` : ""}`,
    "If you're not interested, just say so and I won't message again.",
  ].join("\n\n");
  return { script, message };
}
