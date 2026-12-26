// The Voice tab's accents, languages and speakers.
//
// Gemini TTS has no list of accents to pick from: it reads the text in the way the
// instructions describe. So every accent here is a short, concrete description of how people
// from that place speak. `write` is the language the text has to be written in.
// `trial` marks what Google does not list as a supported language: it may still work, so it
// is offered, but the page says to listen closely before using it for a client.

export type Accent = { id: string; label: string; group: string; write: string; how: string; trial?: boolean };

const english = (id: string, group: string, place: string, how: string): Accent =>
  ({ id, group, label: `${place} English`, write: "English", how: `Speak English with a natural, authentic ${how}` });
const language = (id: string, group: string, name: string, how: string, trial = false): Accent =>
  ({ id, group, label: name, write: name.replace(/ \(.*\)$/, ""), how: `The text is ${name}. Speak it as a native speaker ${how}`, ...(trial ? { trial } : {}) });

export const ACCENTS: Accent[] = [
  english("en-ng", "West Africa", "Nigerian", "Nigerian accent from Lagos: syllable-timed rhythm, clear full vowels, confident and warm. Not American and not British."),
  { ...language("pcm-ng", "West Africa", "Nigerian Pidgin", "from Lagos, with the lively melody of everyday Nigerian Pidgin.", true) },
  language("ig-ng", "West Africa", "Igbo", "from south-east Nigeria, with correct tones."),
  language("ha-ng", "West Africa", "Hausa", "from Kano in northern Nigeria."),
  language("yo-ng", "West Africa", "Yoruba", "from south-west Nigeria, with correct tones.", true),
  english("en-gh", "West Africa", "Ghanaian", "Ghanaian accent from Accra: measured, melodic, crisp consonants. Not Nigerian, American or British."),
  english("en-ke", "East Africa", "Kenyan", "Kenyan accent from Nairobi: even rhythm, clear vowels, lightly tapped r. Not American and not British."),
  language("sw-ke", "East Africa", "Swahili (Kenya)", "from Nairobi, relaxed and modern."),
  language("sw-tz", "East Africa", "Swahili (Tanzania)", "from Dar es Salaam, smooth and polished."),
  english("en-tz", "East Africa", "Tanzanian", "Tanzanian accent, coloured by Swahili: soft, even, every syllable clear."),
  english("en-ug", "East Africa", "Ugandan", "Ugandan accent from Kampala: gentle, even rhythm, full vowels."),
  language("am-et", "East Africa", "Amharic", "from Addis Ababa."),
  language("so-so", "East Africa", "Somali", "from Mogadishu."),
  english("en-za", "Southern Africa", "South African", "South African accent from Johannesburg."),
  language("af-za", "Southern Africa", "Afrikaans", "from South Africa."),
  english("en-gb", "Rest of the world", "British", "British accent from London."),
  english("en-us", "Rest of the world", "American", "General American accent."),
  english("en-ie", "Rest of the world", "Irish", "Irish accent from Dublin."),
  english("en-au", "Rest of the world", "Australian", "Australian accent from Sydney."),
  english("en-in", "Rest of the world", "Indian", "Indian accent from Mumbai."),
  english("en-jm", "Rest of the world", "Jamaican", "Jamaican accent from Kingston."),
  { id: "fr-ci", group: "Rest of the world", label: "French (West Africa)", write: "French", how: "The text is French. Speak it with a natural, authentic Ivorian accent from Abidjan, not a Parisian one." },
  language("fr-fr", "Rest of the world", "French (France)", "from Paris."),
  language("de-de", "Rest of the world", "German", "from Germany, standard High German."),
  language("ar-eg", "Rest of the world", "Arabic (Egypt)", "from Cairo."),
  language("es-mx", "Rest of the world", "Spanish (Mexico)", "from Mexico City."),
  language("pt-br", "Rest of the world", "Portuguese (Brazil)", "from São Paulo."),
];
export const accent = (id: unknown) => ACCENTS.find(a => a.id === id);

export type Speaker = { id: string; label: string };
export const SPEAKERS: Speaker[] = [
  { id: "Sulafat", label: "Woman, warm" },
  { id: "Kore", label: "Woman, firm" },
  { id: "Leda", label: "Woman, youthful" },
  { id: "Gacrux", label: "Woman, mature" },
  { id: "Achird", label: "Man, friendly" },
  { id: "Charon", label: "Man, informative" },
  { id: "Puck", label: "Man, upbeat" },
  { id: "Algenib", label: "Man, gravelly" },
];
export const speaker = (id: unknown) => SPEAKERS.find(s => s.id === id);

export const MOODS = [
  { id: "natural", label: "Natural", how: "Relaxed and natural, like talking to a friend." },
  { id: "advert", label: "Advert", how: "Like a professional radio advert: energetic, persuasive, clear." },
  { id: "calm", label: "Calm and slow", how: "Calm, slow and reassuring, with short pauses between sentences." },
  { id: "excited", label: "Excited", how: "Excited and fast, with a smile in the voice." },
  { id: "story", label: "Storyteller", how: "Like a storyteller: expressive, with suspense and changes of pace." },
];
export const mood = (id: unknown) => MOODS.find(m => m.id === id) || MOODS[0];

/** About two minutes of speech. */
export const MAX_SPEECH = 2000;
