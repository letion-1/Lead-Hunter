// Personal touches for outreach: who to greet, a short business name, the city, and the
// kind of business. Everything is worked out from what we already have (the Google listing
// and the email address); nothing is guessed beyond that. When no first name can be found
// with confidence, the email greets the team ("Hi Brandung team,").

export type Language = "en" | "de";
type LeadLike = Record<string, string | undefined>;

// Common first names (English, German, Spanish, Italian, French, Dutch, Nordic, Arabic, Slavic).
// A word only counts as a first name when it is on this list, so "Berlin Agency" never becomes "Hi Berlin".
const FIRST_NAMES = new Set(`
aaron abdul adam adrian ahmed aidan alan alberto alejandro alessandro alex alexander alexandra alexis ali alice alicia
alina amanda amber amelia amir amy ana andrea andreas andrew andy angela angelo anna anne annika anthony antonio arthur
ashley axel barbara ben benjamin bernd bettina bianca bill birgit bob brandon brenda brian brittany bruno caitlin
camila carla carlos carmen carol caroline carsten catherine charles charlotte chris christian christina christine
christopher claire clara claudia colin connor craig cristina daniel daniela danielle dario david dean deborah dennis
derek diana diego dirk dominik donna doris douglas dylan edward elena elias elif elisa elizabeth ella emily emma enrico
eric erik erika esther ethan eva evelyn fabian fatima federico felix fernando florian francesca francesco frank
franziska fred gabriel gabriela gary george gerhard gina giorgio giovanni giulia giuseppe gloria grace greg gregory
hakan hannah hans harald harry heather heike heinz helen helena henrik henry holger hugo ian ines ingrid isabel
isabella ivan jack jacob jake james jan jana jane janet jason javier jean jeff jeffrey jenna jennifer jens jeremy
jerome jess jessica jim joachim joanna joe joel johann johanna john jon jonas jonathan jordan jorge jose josef joseph
joshua juan judith julia julian julie justin jutta kai karen karin karl kate katharina katherine kathrin katie kayla
keith kelly ken kerstin kevin kim klaus kristin kyle lara laura lauren lea lena leo leon leonie lisa lorenzo louis
lucas lucia luis luca lukas luke maik manuel marc marcel marco marcus maria marie marina mario mark markus marta martin
martina mary mathias matt matteo matthew matthias max maximilian megan mehmet melanie melissa mia michael michaela
michel michelle miguel mike miriam mohamed mohammed monika nadine natalie nathan nicholas nick nicole niklas nils nina
noah nora oliver olivia omar oscar pablo pamela patricia patrick paul paula peter petra philipp pierre rachel rafael
ralf ramon rebecca ricardo richard rick robert roberto robin roger roland ronald rosa ruth ryan sabine sabrina sam
samantha samuel sandra sara sarah sascha scott sean sebastian sergio simon simone sofia sonja sophia sophie stefan
stefanie stephanie stephen steve steven susan susanne sven tanja tara teresa thomas tim timo tina tobias todd tom tony
torsten tyler ulrich ursula uwe valentina vanessa vera victor victoria vincent walter wayne werner william wolfgang
yasmin yusuf zoe`.trim().split(/\s+/));

// Legal forms and professional suffixes that are not part of anyone's name.
const LEGAL = /^(gmbh|mbh|ug|ag|kg|ohg|e\.?k\.?|e\.?v\.?|ltd\.?|limited|inc\.?|llc|l\.l\.c\.|corp\.?|co\.?|p\.?a\.?|pa|pllc|plc|sarl|sas|srl|s\.r\.l\.|bv|b\.v\.|realtor®?|realtors?|broker|esq\.?)$/i;
const SEPARATORS = /\s+[-–—|:·•]\s+|\s*[-–—]\s+|\s*\|\s*|\s*[(]/;

/** The business name people use: no legal form, no slogan after a dash, no extras after "Inc.". */
export function shortName(company: string): string {
  let name = (company || "").split(SEPARATORS)[0].trim();
  const words = name.split(/\s+/);
  // Cut at a legal form in the middle ("LG Realty Group Inc. Miami Luxury Real Estate" -> "LG Realty Group").
  const legalAt = words.findIndex((word, i) => i > 0 && LEGAL.test(word.replace(/,$/, "")));
  if (legalAt > 0) name = words.slice(0, legalAt).join(" ");
  name = name.replace(/[\s,]+(gmbh\s*&\s*co\.?\s*kg|gmbh|mbh|ug( \(haftungsbeschränkt\))?|ag|kg|ohg|e\.\s?k\.|e\.\s?v\.|ltd\.?|limited|inc\.?|llc|p\.?a\.?|sarl|sas)$/i, "")
    .replace(/[\s,;:|·•\-–—/&]+$/u, "").trim(); // "Vonda Mitchell- Realtor" -> "Vonda Mitchell"
  return name || (company || "").trim();
}

const nice = (word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();

/** A first name we can greet with confidence, or "". */
export function firstName(lead: LeadLike, email = ""): string {
  // 1. The business is a person: "Jonathan Quintana, P.A", "Sarah Miller Realtor".
  const words = (lead.company || "").split(SEPARATORS)[0].replace(/,/g, " ").split(/\s+/).filter(w => w && !LEGAL.test(w));
  if (words.length >= 2 && words.length <= 3 && words.every(w => /^[\p{Lu}][\p{L}'’-]+$/u.test(w)) && FIRST_NAMES.has(words[0].toLowerCase())) {
    return nice(words[0]);
  }
  // 2. The address is a person's: jenna@, jenna.smith@, j.smith@ (no: needs the whole first name).
  const local = (email || "").split("@")[0].toLowerCase();
  const first = local.split(/[._-]/)[0];
  if (first.length >= 3 && /^[a-z]+$/.test(first) && FIRST_NAMES.has(first)) return nice(first);
  return "";
}

/** "Hi Jonathan," or "Hi LG Realty Group team," (German: "Hallo Jonathan," / "Hallo Brandung-Team,"). */
export function greeting(lead: LeadLike, email: string, language: Language): string {
  const first = firstName(lead, email);
  if (first) return language === "de" ? `Hallo ${first},` : `Hi ${first},`;
  const name = shortName(lead.company || "");
  if (!name) return language === "de" ? "Guten Tag," : "Hello,";
  if (/\bteam$/i.test(name)) return language === "de" ? `Hallo ${name},` : `Hi ${name},`;
  return language === "de" ? `Hallo ${name}-Team,` : `Hi ${name} team,`;
}

/** The city from a Google Maps address ("…, 40212 Düsseldorf", "…, Miami, FL 33139"), or "". */
export function cityOf(address: string): string {
  const parts = (address || "").split(",").map(part => part.trim()).filter(Boolean);
  for (let i = 1; i < parts.length; i++) {
    if (/^[A-Z]{2}\s+\d{5}(-\d{4})?$/.test(parts[i])) return parts[i - 1];             // US: City, ST 12345
  }
  for (const part of parts) {
    const match = part.match(/^(?:[A-Z]{1,2}-?)?\d{4,5}\s+(\p{L}[\p{L} .'-]+)$/u);         // DE/AT/CH/IT/FR: 40212 Düsseldorf
    if (match) return match[1].trim();
  }
  return "";
}

export type Niche = "real_estate" | "agency" | "hospitality" | "fitness" | "beauty" | "health" | "automotive" |
  "trades" | "retail" | "general";

// Checked in order: the first match wins, so "marketing agency" is never read as a shop.
const NICHE_PATTERNS: [Niche, RegExp][] = [
  ["real_estate", /real ?estate|realt(or|y)|immobilien|makler|property|properties|estate agent|homes\b|apartment|wohnung/],
  ["agency", /agenc|agentur|marketing|werbe|advertis|media|medien|creative|kreativ|branding|design studio|social media|\bpr\b|public relations|production|produktion/],
  ["hospitality", /restaurant|caf[eé]|bistro|\bbar\b|pizzeria|bakery|bäckerei|catering|hotel|hostel|pension|resort|gasthof|brauerei|brewery|winery|weingut/],
  ["fitness", /gym|fitness|yoga|pilates|crossfit|personal trainer|sportstudio|martial|kampfsport|dance|tanzschule/],
  ["beauty", /salon|friseur|hair|barber|beauty|kosmetik|\bspa\b|nail|nagel|tattoo|wellness|massage/],
  ["health", /dentist|dental|zahn|clinic|klinik|praxis|doctor|arzt|ärzt|physio|therap|medical|medizin|chiropract|optician|optiker/],
  ["automotive", /car dealer|car repair|autohaus|automobil|autowerkstatt|auto repair|auto service|kfz|garage|werkstatt|vehicle|fahrzeug|motors\b/],
  ["trades", /construct|bau|roof|dach|plumb|sanitär|electric|elektro|handwerk|tischler|schreiner|carpent|maler|painter|landscap|garten|solar|heizung|hvac|kitchen|küche|interior|innenaus/],
  ["retail", /shop|store|boutique|geschäft|laden|fashion|\bmode\b|jewel|schmuck|furniture|möbel|florist|blumen/],
];

/** What kind of business this is, for the opening, the question and the video idea. */
export function nicheOf(lead: LeadLike): Niche {
  const text = `${lead.category || ""} ${lead.company || ""}`.toLowerCase();
  return NICHE_PATTERNS.find(([, pattern]) => pattern.test(text))?.[0] || "general";
}

const NICHE_WORDS: Record<Niche, { en: string; de: string }> = {
  real_estate: { en: "real estate agents", de: "Immobilienmaklern" },
  agency: { en: "agencies", de: "Agenturen" },
  hospitality: { en: "restaurants and hotels", de: "Restaurants und Hotels" },
  fitness: { en: "gyms and studios", de: "Studios" },
  beauty: { en: "salons", de: "Salons" },
  health: { en: "practices", de: "Praxen" },
  automotive: { en: "car businesses", de: "Autohäusern und Werkstätten" },
  trades: { en: "local trades businesses", de: "Handwerksbetrieben" },
  retail: { en: "shops", de: "Geschäften" },
  general: { en: "", de: "" },
};

/** A plain, checkable opening for when nothing specific was found on their website. */
export function generalOpening(lead: LeadLike, language: Language): string {
  const city = cityOf(lead.address || "");
  const niche = NICHE_WORDS[nicheOf(lead)][language];
  if (language === "de") {
    if (niche) return `Ich bin bei Google Maps auf Ihr Profil gestoßen, als ich mir ${niche}${city ? ` in ${city}` : ""} angesehen habe.`;
    return `Ich bin bei Google Maps auf ${shortName(lead.company || "") || "Ihr Unternehmen"}${city ? ` in ${city}` : ""} gestoßen.`;
  }
  if (niche) return `I came across your profile on Google Maps while looking at ${niche}${city ? ` in ${city}` : ""}.`;
  return `I came across ${shortName(lead.company || "") || "your business"}${city ? ` in ${city}` : ""} on Google Maps.`;
}

/** For AI films: a subject, a question and one concrete line that fit the kind of business. */
type Copy = { subject: string; question: string; offer: string };
export const VIDEO_COPY: Record<Niche, { en: Copy; de: Copy }> = {
  real_estate: {
    en: { subject: "A video idea for your listings", question: "How do you show a property online today, before someone books a viewing?",
      offer: "We turn a listing into a short AI film (the rooms, the light, the neighbourhood) that you can post the same week." },
    de: { subject: "Eine Video-Idee für Ihre Exposés", question: "Wie zeigen Sie eine Immobilie heute online, bevor jemand einen Besichtigungstermin bucht?",
      offer: "Wir machen aus einem Exposé einen kurzen KI-Film (Räume, Licht, Umgebung), den Sie noch in derselben Woche posten können." },
  },
  agency: {
    en: { subject: "AI video for your clients' ads", question: "When a client needs a new ad video, how long does it usually take from brief to finished cut?",
      offer: "We produce AI-generated ad films and product videos that agencies deliver under their own name, in days rather than weeks and without a shoot." },
    de: { subject: "KI-Videos für die Kampagnen Ihrer Kunden", question: "Wenn ein Kunde ein neues Werbevideo braucht, wie lange dauert es bei Ihnen vom Briefing bis zum fertigen Schnitt?",
      offer: "Wir produzieren KI-generierte Werbefilme und Produktvideos, die Agenturen unter eigenem Namen liefern, in Tagen statt Wochen und ohne Dreh." },
  },
  hospitality: {
    en: { subject: "A short film idea for {company}", question: "What do guests usually look at online before they decide to book or come in?",
      offer: "We make short AI films of the place, the food and the atmosphere, ready for your website, Instagram and Google profile." },
    de: { subject: "Eine Film-Idee für {company}", question: "Was sehen sich Gäste online meist an, bevor sie buchen oder vorbeikommen?",
      offer: "Wir machen kurze KI-Filme von Ort, Küche und Atmosphäre, fertig für Website, Instagram und Ihr Google-Profil." },
  },
  fitness: {
    en: { subject: "A video idea for new members", question: "How do people get a feel for your classes before they come in for the first time?",
      offer: "We make short AI films that show a class, the space and the coaches, so new members know what to expect before they sign up." },
    de: { subject: "Eine Video-Idee für neue Mitglieder", question: "Wie bekommen Interessenten heute ein Gefühl für Ihre Kurse, bevor sie das erste Mal vorbeikommen?",
      offer: "Wir machen kurze KI-Filme, die Kurs, Räume und Trainer zeigen, damit neue Mitglieder vorher wissen, was sie erwartet." },
  },
  beauty: {
    en: { subject: "A video idea for {company}", question: "How do new clients see your work today before they book their first appointment?",
      offer: "We make short AI films of your results and your space for Instagram and your booking page, without a photo shoot." },
    de: { subject: "Eine Video-Idee für {company}", question: "Wie sehen neue Kunden heute Ihre Arbeit, bevor sie den ersten Termin buchen?",
      offer: "Wir machen kurze KI-Filme von Ihren Ergebnissen und Räumen für Instagram und Ihre Buchungsseite, ohne Fotoshooting." },
  },
  health: {
    en: { subject: "A short video idea for your practice", question: "Which treatment do patients ask the most questions about before their first visit?",
      offer: "We make short, calm AI explainer films that walk patients through a treatment or the practice before they arrive." },
    de: { subject: "Eine kurze Video-Idee für Ihre Praxis", question: "Zu welcher Behandlung haben Patienten vor dem ersten Termin die meisten Fragen?",
      offer: "Wir machen kurze, ruhige KI-Erklärfilme, die Patienten vorab durch eine Behandlung oder die Praxis führen." },
  },
  automotive: {
    en: { subject: "A video idea for your vehicles", question: "How do you show a car online today, before someone comes in for a test drive?",
      offer: "We turn your vehicle photos into short AI films for your listings and social channels, ready the same week." },
    de: { subject: "Eine Video-Idee für Ihre Fahrzeuge", question: "Wie zeigen Sie ein Fahrzeug heute online, bevor jemand zur Probefahrt kommt?",
      offer: "Wir machen aus Ihren Fahrzeugfotos kurze KI-Filme für Inserate und Social Media, fertig in derselben Woche." },
  },
  trades: {
    en: { subject: "A video idea for your finished projects", question: "How do you show new customers the quality of your work before they ask for a quote?",
      offer: "We turn photos of your finished projects into short AI before-and-after films for your website and social channels." },
    de: { subject: "Eine Video-Idee für Ihre Referenzen", question: "Wie zeigen Sie neuen Kunden die Qualität Ihrer Arbeit, bevor sie ein Angebot anfragen?",
      offer: "Wir machen aus Fotos Ihrer fertigen Projekte kurze KI-Vorher-nachher-Filme für Website und Social Media." },
  },
  retail: {
    en: { subject: "A product video idea for {company}", question: "Which of your products do people need to see in use before they buy?",
      offer: "We make short AI product films from your existing photos, for your shop, Instagram and ads, without a shoot." },
    de: { subject: "Eine Produktvideo-Idee für {company}", question: "Welche Ihrer Produkte müssen Kunden in Aktion sehen, bevor sie kaufen?",
      offer: "Wir machen aus Ihren vorhandenen Fotos kurze KI-Produktfilme für Shop, Instagram und Anzeigen, ohne Dreh." },
  },
  general: {
    en: { subject: "An idea for videos at {company}", question: "Which of your services do customers find hardest to picture before they contact you?",
      offer: "We make short AI films that show exactly that in a few seconds, for your website and social channels." },
    de: { subject: "Eine Idee für Videos von {company}", question: "Welche Ihrer Leistungen können sich Kunden vorab am schwersten vorstellen?",
      offer: "Wir machen kurze KI-Filme, die genau das in wenigen Sekunden zeigen, für Website und Social Media." },
  },
};

/** Marketing phrases that make a cold email read like an ad; such a pitch is replaced by a plain line. */
export const HYPE = /\b(imagine|scroll-?stopping|game[- ]?chang|revolution|unlock|elevate|supercharge|cutting[- ]edge|next level|take your .* to|truly|stunning|skyrocket)\b|!/i;
