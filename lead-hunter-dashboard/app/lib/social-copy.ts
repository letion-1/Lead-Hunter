// Post copy for each platform, a short-video script, and the slide lines for images.
// Rules-based from a topic and one of the five services; optional AI wording through
// OpenRouter (OPENROUTER_API_KEY) that must stay within each platform's limits and
// may not invent numbers, prices or links.
import { isServiceId, type ServiceId } from "./outreach";

export const PLATFORMS = ["youtube", "x", "linkedin", "instagram", "facebook", "tiktok"] as const;
export type Platform = typeof PLATFORMS[number];
export type Language = "en" | "de";
export const isPlatform = (value: unknown): value is Platform => PLATFORMS.includes(value as Platform);

/** Text limits, and which media each platform can carry through its API. */
export const PLATFORM_RULES: Record<Platform, { label: string; limit: number; media: ("none" | "image" | "video")[] }> = {
  youtube: { label: "YouTube Shorts", limit: 5000, media: ["video"] },
  x: { label: "X", limit: 280, media: ["none", "image", "video"] },
  linkedin: { label: "LinkedIn", limit: 3000, media: ["none", "image"] },
  instagram: { label: "Instagram", limit: 2200, media: ["image", "video"] },
  facebook: { label: "Facebook Page", limit: 63206, media: ["none", "image", "video"] },
  tiktok: { label: "TikTok", limit: 2200, media: ["video"] },
};

type Angle = { hook: string; points: [string, string, string]; cta: string; tags: string[] };
const ANGLES: Record<ServiceId, Record<Language, Angle>> = {
  ai_receptionist: {
    de: { hook: "Wie viele Anrufe verpasst Ihr Betrieb, während alle mit Kunden beschäftigt sind?",
      points: ["Ein KI-Telefonassistent nimmt jeden Anruf an, auch abends und am Wochenende.",
        "Er beantwortet häufige Fragen und trägt Termine direkt in Ihren Kalender ein.",
        "Ihr Team bekommt eine kurze Zusammenfassung statt eines Rückrufzettels."],
      cta: "Schreiben Sie uns, wenn Sie sehen möchten, wie das bei Ihnen klingt.", tags: ["KI", "Telefonassistent", "Mittelstand", "NRW"] },
    en: { hook: "How many calls does your business miss while everyone is busy with customers?",
      points: ["An AI phone assistant answers every call, evenings and weekends included.",
        "It handles common questions and books appointments straight into your calendar.",
        "Your team gets a short summary instead of a call-back note."],
      cta: "Message us if you'd like to hear how it would sound for you.", tags: ["AI", "SmallBusiness", "CustomerService"] },
  },
  ai_automation: {
    de: { hook: "Anfrage rein, Angebot raus: Wie lange dauert das bei Ihnen?",
      points: ["Anfragen aus Formular, E-Mail und WhatsApp landen automatisch an einem Ort.",
        "Die erste Antwort und ein Angebotsentwurf entstehen in Minuten statt Tagen.",
        "Ihr Team prüft nur noch und schickt ab."],
      cta: "Fragen Sie uns, welche Schritte sich bei Ihnen automatisieren lassen.", tags: ["Automatisierung", "KI", "Digitalisierung", "Handwerk"] },
    en: { hook: "Enquiry in, quote out: how long does that take in your business?",
      points: ["Enquiries from forms, email and WhatsApp land in one place automatically.",
        "The first reply and a draft quote take minutes instead of days.",
        "Your team only checks and sends."],
      cta: "Ask us which steps could be automated for you.", tags: ["Automation", "AI", "SmallBusiness"] },
  },
  ai_video_marketing: {
    de: { hook: "Kunden kaufen, was sie verstehen. Zeigen Sie es ihnen in 30 Sekunden.",
      points: ["Kurze Videos erklären Ihre Leistung schneller als jede Textseite.",
        "Mit KI entstehen sie ohne Drehtag und ohne großes Budget.",
        "Ein Video lässt sich für Website, Instagram, TikTok und YouTube nutzen."],
      cta: "Schreiben Sie uns, welche Leistung Sie zeigen möchten.", tags: ["Videomarketing", "KI", "SocialMedia", "Marketing"] },
    en: { hook: "People buy what they understand. Show them in 30 seconds.",
      points: ["Short videos explain your service faster than any page of text.",
        "With AI they need no shoot day and no big budget.",
        "One video works on your website, Instagram, TikTok and YouTube."],
      cta: "Tell us which service you'd like to show.", tags: ["VideoMarketing", "AI", "SocialMedia"] },
  },
  web_development: {
    de: { hook: "Ihre Website ist oft der erste Eindruck. Was sehen neue Kunden dort?",
      points: ["Die meisten Besucher kommen vom Smartphone und bleiben nur, wenn die Seite schnell lädt.",
        "Eine sichere Verbindung und klare Kontaktwege machen aus Besuchern Anfragen.",
        "Google zeigt schnelle, mobile Seiten bevorzugt."],
      cta: "Fragen Sie uns nach einem kurzen Website-Check.", tags: ["Webdesign", "Website", "Mittelstand", "SEO"] },
    en: { hook: "Your website is often the first impression. What do new customers see there?",
      points: ["Most visitors are on a phone and only stay if the page loads fast.",
        "A secure connection and clear ways to get in touch turn visitors into enquiries.",
        "Google favours fast, mobile-friendly pages."],
      cta: "Ask us for a quick website check.", tags: ["WebDesign", "Website", "SmallBusiness"] },
  },
  custom_app: {
    de: { hook: "Excel-Listen, Zettel, drei Programme: Wo verlieren Sie jeden Tag Zeit?",
      points: ["Eine eigene App bündelt Aufträge, Kunden und Termine an einem Ort.",
        "Ihr Team arbeitet mobil und sieht immer den aktuellen Stand.",
        "Sie bezahlen nur für das, was Ihr Betrieb wirklich braucht."],
      cta: "Erzählen Sie uns, welcher Ablauf Sie am meisten Zeit kostet.", tags: ["App", "Software", "Digitalisierung", "Mittelstand"] },
    en: { hook: "Spreadsheets, paper notes, three different tools: where do you lose time every day?",
      points: ["A custom app brings jobs, customers and appointments into one place.",
        "Your team works on the go and always sees the latest status.",
        "You pay only for what your business actually needs."],
      cta: "Tell us which process costs you the most time.", tags: ["App", "Software", "Digitalisation"] },
  },
};

const hashtags = (tags: string[], n: number) => tags.slice(0, n).map(tag => `#${tag}`).join(" ");

export type Copy = { title: string; text: string };

/** The angle for a post: the topic replaces the hook when given. */
export function angle(topic: string, service: string, language: Language): Angle {
  const base = ANGLES[isServiceId(service) ? service : "ai_automation"][language];
  const hook = topic.trim() ? topic.trim().replace(/\s+/g, " ").slice(0, 160) : base.hook;
  return { ...base, hook };
}

export function composeCopy(topic: string, service: string, platform: Platform, language: Language): Copy {
  const a = angle(topic, service, language);
  const [p1, p2, p3] = a.points;
  const bullets = a.points.map(point => `✔ ${point}`).join("\n");
  switch (platform) {
    case "x": {
      const text = `${a.hook}\n\n${p1}\n\n${hashtags(a.tags, 2)}`;
      return { title: "", text: text.length <= 280 ? text : `${a.hook}\n\n${hashtags(a.tags, 2)}`.slice(0, 280) };
    }
    case "linkedin":
      return { title: "", text: `${a.hook}\n\n${p1}\n${p2}\n${p3}\n\n${a.cta}\n\n${hashtags(a.tags, 4)}` };
    case "instagram":
      return { title: "", text: `${a.hook}\n\n${bullets}\n\n${a.cta}\n\n${hashtags(a.tags, 8)}` };
    case "facebook":
      return { title: "", text: `${a.hook}\n\n${bullets}\n\n${a.cta}` };
    case "tiktok":
      return { title: "", text: `${a.hook} ${hashtags(a.tags, 5)}`.slice(0, 2200) };
    case "youtube":
      return { title: `${a.hook.length > 90 ? a.hook.slice(0, 89).replace(/\s+\S*$/, "") + "…" : a.hook} #Shorts`,
        text: `${a.hook}\n\n${p1}\n${p2}\n${p3}\n\n${a.cta}\n\n${hashtags(a.tags, 4)}` };
  }
}

/** Voice-over script for a 30–45 second vertical video. */
export function videoScript(topic: string, service: string, language: Language): string {
  const a = angle(topic, service, language);
  return [a.hook, ...a.points, a.cta].join("\n");
}

/** Short lines for an image card: headline plus up to three points. */
export function imageLines(topic: string, service: string, language: Language): { headline: string; points: string[] } {
  const a = angle(topic, service, language);
  return { headline: a.hook, points: a.points.map(point => point.length > 70 ? point.slice(0, 67).replace(/\s+\S*$/, "") + "…" : point) };
}

export function withinLimit(platform: Platform, copy: Copy): string | null {
  if (copy.text.length > PLATFORM_RULES[platform].limit) return `${PLATFORM_RULES[platform].label} allows ${PLATFORM_RULES[platform].limit} characters; this has ${copy.text.length}.`;
  if (platform === "youtube" && (!copy.title.trim() || copy.title.length > 100)) return "A YouTube title needs 1 to 100 characters.";
  return null;
}

/** AI rewrite is kept only if it stays within limits and adds no numbers, links or prices. */
export function acceptableCopy(original: Copy, platform: Platform, candidate: unknown): candidate is Copy {
  if (!candidate || typeof candidate !== "object") return false;
  const c = candidate as Record<string, unknown>;
  if (typeof c.text !== "string" || typeof c.title !== "string" || !c.text.trim()) return false;
  if (withinLimit(platform, { title: c.title, text: c.text })) return false;
  const numbers = (value: string) => new Set(value.match(/\d+([.,]\d+)?/g) || []);
  const before = numbers(`${original.title} ${original.text}`);
  if ([...numbers(`${c.title} ${c.text}`)].some(n => !before.has(n))) return false;
  if (/https?:\/\/|www\.|€|\$|eur\b/i.test(`${c.title} ${c.text}`)) return false;
  return true;
}

type Fetch = typeof fetch;
export async function polishCopy(copy: Copy, platform: Platform, language: Language, key: string, model: string,
  post: Fetch = fetch): Promise<{ copy: Copy; polished: boolean }> {
  try {
    const response = await post("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST", signal: AbortSignal.timeout(45000),
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model, response_format: { type: "json_object" }, temperature: 0.6,
        messages: [
          { role: "system", content: `You write social media posts for INTRIGUE Studios, a small AI and web agency. Write in ${language === "de" ? "German (Sie-Form)" : "English"} for ${PLATFORM_RULES[platform].label}, in that platform's natural style. Keep it within ${PLATFORM_RULES[platform].limit} characters. Keep the ideas of the draft; do not add numbers, statistics, prices, links or claims about clients. Return JSON {"title": string, "text": string}; title is only used for YouTube (max 100 characters), otherwise "".` },
          { role: "user", content: JSON.stringify(copy) },
        ],
      }),
    });
    const json = await response.json() as { choices?: { message?: { content?: string } }[] };
    const candidate = JSON.parse(json.choices?.[0]?.message?.content || "null");
    return acceptableCopy(copy, platform, candidate) ? { copy: { title: candidate.title, text: candidate.text }, polished: true } : { copy, polished: false };
  } catch {
    return { copy, polished: false };
  }
}
