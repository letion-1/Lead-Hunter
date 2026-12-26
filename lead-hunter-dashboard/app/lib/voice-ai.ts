// Speech for the Voice tab: Gemini TTS through OpenRouter, so it runs on the key the studio
// already uses.
//
//   Speech:  POST /api/v1/audio/speech, answers with the sound itself (raw 24 kHz mono PCM)
//   Price:   GET /api/v1/models?output_modalities=speech, per token of sound; 25 tokens are
//            one second. When it cannot be read, Google's list price from January 2027 is
//            used, which is the higher one.
import { setting } from "./settings";
import { round } from "./video-ai";

type Fetch = typeof fetch;
const API = "https://openrouter.ai/api/v1";
export const VOICE_MODEL = "google/gemini-3.8-flash-tts";
const FALLBACK_PER_TOKEN = 18 / 1e6;
const TOKENS_PER_SECOND = 25;
const RATE = 24000;
const auth = () => ({ Authorization: `Bearer ${setting("OPENROUTER_API_KEY") || ""}` });

/** What one second of speech costs (USD). */
export async function pricePerSecond(http: Fetch = fetch): Promise<number> {
  try {
    const response = await http(`${API}/models?output_modalities=speech`, { headers: auth(), signal: AbortSignal.timeout(15000) });
    const rows = ((await response.json()) as { data?: { id?: string; pricing?: { completion?: string | number } }[] }).data || [];
    const perToken = Number(rows.find(r => r.id === VOICE_MODEL)?.pricing?.completion);
    if (response.ok && perToken > 0) return perToken * TOKENS_PER_SECOND;
  } catch { /* the list price below */ }
  return FALLBACK_PER_TOKEN * TOKENS_PER_SECOND;
}

/** How long a text takes to say, on the slow side, so the price shown is rather too high than too low. */
export const speechSeconds = (text: string) => Math.max(2, Math.ceil(text.length / 11));
export const speechCost = (seconds: number, perSecond: number) => round(seconds * perSecond);

/** Raw 16-bit mono sound as a WAV file. */
export function wav(pcm: Buffer, rate = RATE): Buffer {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0); head.writeUInt32LE(36 + pcm.length, 4); head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16); head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate * 2, 28); head.writeUInt16LE(2, 32); head.writeUInt16LE(16, 34);
  head.write("data", 36); head.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([head, pcm]);
}

/** Say a text. Returns a WAV file. */
export async function speak(request: { text: string; voice: string; instructions: string }, http: Fetch = fetch): Promise<Buffer> {
  const response = await http(`${API}/audio/speech`, {
    method: "POST", signal: AbortSignal.timeout(240000), headers: { ...auth(), "Content-Type": "application/json" },
    body: JSON.stringify({ model: VOICE_MODEL, input: request.text, voice: request.voice, instructions: request.instructions, response_format: "pcm" }),
  });
  if (!response.ok) {
    const json = await response.json().catch(() => ({})) as { error?: { message?: string } | string };
    const said = typeof json.error === "string" ? json.error : json.error?.message;
    throw new Error(`The voice service answered ${response.status}${said ? `: ${String(said).slice(0, 240)}` : ""}.`);
  }
  const data = Buffer.from(await response.arrayBuffer());
  // Under a tenth of a second is not speech.
  if (data.length < RATE / 5) throw new Error("The voice service returned no sound. Try again, or change the text a little.");
  if (data.subarray(0, 4).toString("ascii") === "RIFF") return data;
  const rate = Number(/rate=(\d+)/.exec(response.headers.get("content-type") || "")?.[1]) || RATE;
  return wav(data.length % 2 ? data.subarray(0, -1) : data, rate);
}
