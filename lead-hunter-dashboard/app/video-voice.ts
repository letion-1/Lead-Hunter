// The Voice tab: type a text, pick an accent or language and a speaker, get a voice.
//
// A voice is a video_projects row with source "voice:<accent>" and no shots; the sound file
// is settings.voice and what it was made from is settings.speech. It can be downloaded, used
// for a talking person (quick create lip-syncs to it) or laid over a shot-by-shot video.
// Prices, the spending limit and the confirmation work as in the rest of the studio. Speech
// takes seconds, so it is made right here and needs no worker.
import { createHash } from "node:crypto";
import { database } from "./lib/db";
import { setting } from "./lib/settings";
import { maxSpend } from "./lib/video-ai";
import { pricePerSecond, speak, speechCost, speechSeconds } from "./lib/voice-ai";
import { accent, MAX_SPEECH, mood, speaker } from "./lib/voice-presets";
import { releaseFiles } from "./video-gallery";
import { busy, change, createProject, event, isMusicVideo, readProject, saveMedia, studioEnabled, validVideoFile, wavSeconds, type Project } from "./video-store";

type Fetch = typeof fetch;
export type Speech = { text: string; accent: string; speaker: string; mood: string };
export type VoiceItem = Speech & { id: number; file: string; seconds: number; cost: number; created_at: string };
export type VoiceQuote = { seconds: number; total_usd: number; hash: string; blocker: string | null };

const clean = (input: Record<string, unknown>): Speech => ({
  // Line breaks stay: they are pauses.
  text: String(input.text ?? "").replace(/\r/g, "").replace(/[ \t]+/g, " ").trim(),
  accent: String(input.accent || ""), speaker: String(input.speaker || ""), mood: mood(input.mood).id,
});

export async function voiceQuote(input: Record<string, unknown>, http: Fetch = fetch): Promise<VoiceQuote> {
  const speech = clean(input);
  let blocker: string | null = null;
  if (!studioEnabled()) blocker = "The Video studio is switched off. Turn it on in Settings > Video studio (clear 'Video studio on' or set it to 1).";
  else if (!setting("OPENROUTER_API_KEY")) blocker = "Add the OpenRouter key in Settings > AI.";
  else if (!speech.text) blocker = "Write what the voice should say.";
  else if (speech.text.length > MAX_SPEECH) blocker = `The text is ${speech.text.length} characters long; up to ${MAX_SPEECH} fit. Split it into two voices.`;
  else if (!accent(speech.accent) || !speaker(speech.speaker)) blocker = "Pick an accent and a speaker.";
  const seconds = speechSeconds(speech.text);
  const total = blocker ? 0 : speechCost(seconds, await pricePerSecond(http));
  if (total > maxSpend()) blocker = `This costs $${total.toFixed(2)}, more than your limit of $${maxSpend().toFixed(2)} per click (Settings > Video studio).`;
  const hash = createHash("sha256").update(JSON.stringify(["voice-v1", speech, total])).digest("hex");
  return { seconds, total_usd: total, hash, blocker };
}

/** Make a voice after a person confirmed its price. */
export async function makeVoice(input: Record<string, unknown>, expected: string, http: Fetch = fetch): Promise<{ code: 200; voice: VoiceItem } | { code: number; error: string }> {
  const quote = await voiceQuote(input, http);
  if (quote.blocker) return { code: 409, error: quote.blocker };
  if (quote.hash !== expected) return { code: 409, error: "The price or the text changed since you looked. Check the new price and confirm again." };
  const speech = clean(input);
  const place = accent(speech.accent)!;
  const data = await speak({ text: speech.text, voice: speech.speaker, instructions: `${place.how} ${mood(speech.mood).how} Say only the text, exactly as written.` }, http);
  const seconds = Math.round(wavSeconds(data) * 10) / 10;
  const cost = speechCost(seconds, await pricePerSecond(http));
  const title = `${place.label}: ${speech.text.slice(0, 60)}`;
  const project = await createProject({ title }, { source: `voice:${place.id}`, shots: [] });
  const file = `video/${project.batch}/speech-${Date.now().toString(36)}.wav`;
  await saveMedia(file, data);
  await change(project.id, p => { Object.assign(p.settings, { voice: file, voice_name: title, voice_seconds: seconds, speech }); }, cost);
  await event(project.id, "DONE", `Voice, ${place.label}, ${seconds} s`, cost);
  return { code: 200, voice: asItem(await readProject(project.id) as Project) };
}

const asItem = (p: Project): VoiceItem => ({ ...p.settings.speech!, id: p.id, file: p.settings.voice, seconds: p.settings.voice_seconds, cost: p.spent_usd, created_at: p.created_at });

/** The voices made so far, newest first. */
export async function listVoices(limit = 60): Promise<VoiceItem[]> {
  const rows = await database().all<{ id: number }>("SELECT id FROM video_projects WHERE source LIKE 'voice:%' ORDER BY id DESC LIMIT ?", [limit]);
  const found = await Promise.all(rows.map(r => readProject(Number(r.id))));
  return found.filter(p => p !== null).filter(p => p.settings.speech && validVideoFile(p.settings.voice)).map(asItem);
}

/** Lay a voice over a shot-by-shot video. It is heard when the video is finished; free. */
export async function addVoiceOver(voiceId: number, projectId: number): Promise<{ code: 200; note: string } | { code: number; error: string }> {
  const [voice, project] = await Promise.all([readProject(voiceId), readProject(projectId)]);
  if (!voice?.settings.speech) return { code: 404, error: "That voice was not found." };
  if (!project || !project.shots.length || project.settings.quick) return { code: 404, error: "Video not found." };
  if (busy(project)) return { code: 409, error: "Wait until the current step is finished." };
  if (isMusicVideo(project)) return { code: 409, error: "This is a music video: its song is the sound. Pick another video." };
  const { voice: file, voice_name, voice_seconds } = voice.settings;
  await change(projectId, p => { Object.assign(p.settings, { voice: file, voice_name, voice_seconds }); });
  if (project.settings.voice !== file) await releaseFiles([project.settings.voice]);
  return { code: 200, note: `The voice is in "${project.title}". Press "3 · Finish video" there to hear it in the video.` };
}
