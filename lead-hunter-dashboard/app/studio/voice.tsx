"use client";
// The Voice tab: write a text, pick an accent or language and a speaker, see the price, make
// it. A finished voice can be downloaded, given to a talking person (quick create lip-syncs
// to it) or laid over a shot-by-shot video.
import { useCallback, useEffect, useState } from "react";
import { ACCENTS, accent, MAX_SPEECH, MOODS, SPEAKERS, speaker } from "../lib/voice-presets";
import type { QuickSeed } from "./quick-create";

type Voice = { id: number; file: string; text: string; accent: string; speaker: string; mood: string; seconds: number; cost: number; created_at: string };
type Quote = { seconds: number; total_usd: number; hash: string; blocker: string | null };
const headers = { "Content-Type": "application/json", "x-intrigue-local": "1" };
async function post(body: object, to = "/api/video/voice") {
  const response = await fetch(to, { method: "POST", headers, body: JSON.stringify(body) });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json.error || "Request failed");
  return json;
}
const usd = (n: number) => `$${n.toFixed(2)}`;
const media = (v: Voice) => `/api/video/media?id=${v.id}&file=${encodeURIComponent(v.file)}`;
const GROUPS = [...new Set(ACCENTS.map(a => a.group))];

export default function VoiceStudio({ setup, targets, onReuse, onChange }: {
  setup: { admin: boolean; max_seconds: number }; targets: { id: number; title: string }[]; onReuse: (seed: Omit<QuickSeed, "key">) => void; onChange: () => Promise<void>;
}) {
  const [text, setText] = useState("");
  const [place, setPlace] = useState("en-ng");
  const [who, setWho] = useState(SPEAKERS[0].id);
  const [feel, setFeel] = useState("natural");
  const [voices, setVoices] = useState<Voice[] | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const chosen = accent(place)!;
  const speech = { text, accent: place, speaker: who, mood: feel };

  const load = useCallback(async () => {
    const response = await fetch("/api/video/voice", { cache: "no-store" });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(json.error || "The voices could not be loaded.");
    setVoices(json.voices);
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- first load from the server
  useEffect(() => { void load().catch(e => setError((e as Error).message)); }, [load]);

  async function act(label: string, work: () => Promise<string | void>) {
    setBusy(label); setError(""); setNote("");
    try { setNote(await work() || ""); } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  }
  const price = () => act("Getting the price…", async () => {
    const { quote: q } = await post({ action: "quote", ...speech }) as { quote: Quote };
    if (q.blocker) throw new Error(q.blocker);
    setQuote(q);
  });
  const make = () => act("Recording… this takes up to a minute.", async () => {
    const hash = quote?.hash;
    setQuote(null);
    await post({ action: "make", ...speech, confirm: true, quote_hash: hash });
    await load();
    return "Your voice is ready below.";
  });
  const talk = (v: Voice) => act("Opening it in Create…", async () => {
    const response = await fetch(media(v));
    if (!response.ok) throw new Error("The voice file could not be loaded.");
    const label = accent(v.accent)?.label || "Voice";
    const tooLong = v.seconds > setup.max_seconds;
    onReuse({ kind: "video", prompt: "@image1 looks into the camera and talks to the viewer, natural gestures, soft daylight", photos: [], firstFrame: false,
      audio: new File([await response.blob()], `${label}.wav`, { type: "audio/wav" }), audioStart: 0, model: "", seconds: Math.min(setup.max_seconds, Math.max(4, Math.ceil(v.seconds))),
      resolution: "720p", aspect: "9:16", sound: true,
      note: `The voice is added. Now add a photo of the person who should say it, then press Generate to see the price.${tooLong ? ` The voice lasts ${v.seconds} s and this video model makes up to ${setup.max_seconds} s, so the end is cut off. Use a shorter text for the whole of it.` : ""}` });
  });

  return <section className="opp-run quick-create">
    <div><h2>Make a voice</h2><p className="muted">Nigerian, Kenyan, Swahili and more. Use it for a talking person, as a voice-over, or download it.</p></div>
    <div className="discovery-form">
      <label>Accent or language<select value={place} disabled={Boolean(quote || busy)} onChange={e => setPlace(e.target.value)}>
        {GROUPS.map(g => <optgroup key={g} label={g}>{ACCENTS.filter(a => a.group === g).map(a => <option key={a.id} value={a.id}>{a.label}{a.trial ? " (experimental)" : ""}</option>)}</optgroup>)}</select>
        {chosen.trial && <small className="muted">Google does not list {chosen.write} as supported. It may still sound right: let someone who speaks it listen before a client does.</small>}</label>
      <label>Speaker<select value={who} disabled={Boolean(quote || busy)} onChange={e => setWho(e.target.value)}>{SPEAKERS.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
      <label>Mood<select value={feel} disabled={Boolean(quote || busy)} onChange={e => setFeel(e.target.value)}>{MOODS.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
      <label className="span-all">What should it say? Write it in {chosen.write}.
        <textarea rows={5} maxLength={MAX_SPEECH} value={text} disabled={Boolean(quote || busy)} onChange={e => setText(e.target.value)}/>
        <small className="muted">{text.length} of {MAX_SPEECH} characters. The voice reads what you write; it does not translate.</small></label>
    </div>
    {error && <div role="alert" className="error">{error}</div>}
    {(busy || note) && <div role="status" className="proposal-success">{busy || note}</div>}
    {quote ? <div className="approval-panel">
      <h3>Price: about {usd(quote.total_usd)}</h3>
      <small className="muted">Up to about {quote.seconds} s of speech, charged to your OpenRouter credit.</small>
      <div className="proposal-actions">
        <button type="button" className="button-gold" disabled={Boolean(busy) || !setup.admin} onClick={() => void make()}>Make it for {usd(quote.total_usd)}</button>
        <button type="button" className="proposal-secondary" disabled={Boolean(busy)} onClick={() => setQuote(null)}>Cancel</button>
        {!setup.admin && <small className="muted">Only an owner or admin can spend.</small>}
      </div>
    </div> : <div className="opp-run-controls">
      <button type="button" className="button-gold" disabled={Boolean(busy) || !text.trim()} onClick={() => void price()}>Make the voice</button>
      <small className="muted">You see the price before anything is made.</small></div>}

    {voices && voices.length > 0 && <div className="voice-list">{voices.map(v => <article key={v.id} className="quick-result">
      <strong>{accent(v.accent)?.label || v.accent} · {speaker(v.speaker)?.label || v.speaker}</strong>
      <audio src={media(v)} controls preload="none"/>
      <span title={v.text}>{v.text.length > 160 ? `${v.text.slice(0, 160)}…` : v.text}</span>
      <small className="muted">{v.seconds} s · {usd(v.cost)} · {new Date(v.created_at).toLocaleDateString()}</small>
      <div className="proposal-actions">
        <button type="button" className="button-gold" disabled={Boolean(busy)} onClick={() => void talk(v)}>Make someone say it</button>
        {targets.length > 0 && <select aria-label="Use as voice-over in a video" value="" disabled={Boolean(busy)} onChange={e => { const project = Number(e.target.value);
          void act("Adding it…", async () => { const json = await post({ action: "use", voice: v.id, project }); await onChange(); return json.note; }); }}>
          <option value="" disabled>Use as voice-over in…</option>{targets.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</select>}
        <a className="proposal-secondary" href={`${media(v)}&download=1`}>Download</a>
        <button type="button" className="proposal-secondary" disabled={Boolean(busy)} onClick={() => { if (window.confirm("Delete this voice? Videos that use it keep it."))
          void act("Deleting…", async () => { await post({ action: "delete", id: v.id }, "/api/video"); await load(); }); }}>Delete</button>
      </div>
    </article>)}</div>}
  </section>;
}
