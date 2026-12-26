"use client";
// Quick create, like Higgsfield: pick Picture or Video, write a prompt, add up to 10 photos
// (and, for a video, audio to lip-sync to), choose the model, length and format, see the
// price, generate. Each result is a one-shot project on the server, so the spending limit,
// prices and the worker are the same as for shot-by-shot videos.
import { useRef, useState } from "react";
import { MAX_PHOTOS } from "../lib/video-presets";

type Asset = { file: string; state: "none" | "making" | "ready" | "failed"; error: string; cost: number };
export type QuickProject = {
  id: number; title: string; source: string; busy: boolean; spent_usd: number; created_at?: string;
  settings: { aspect: string; quick: string; resolution: string; model: string; image_model: string };
  shots: { id: string; beat: string; seconds: number; still: Asset; clip: Asset }[];
};
type Model = { id: string; label: string; resolutions: string[]; min: number; max: number; audio: boolean };
type Quote = { lines: { label: string; usd: number }[]; total_usd: number; hash: string; blocker: string | null; note: string };
export type QuickData = {
  models: Model[]; image_models: { id: string; label: string }[];
  presets: { styles: { id: string; label: string; hint: string; prompt?: string }[];
    recipes: { id: string; label: string; aspect: string; shots: { beat: string; seconds: number }[] }[];
    aspects: { id: string; label: string }[] };
  setup: { video_model: string; still_model: string; still_cost: number; admin: boolean };
};

const headers = { "Content-Type": "application/json", "x-intrigue-local": "1" };
async function call(body: object) {
  const response = await fetch("/api/video", { method: "POST", headers, body: JSON.stringify(body) });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json.error || "Request failed");
  return json;
}
async function upload(id: number, to: "face" | "song", file: Blob, name: string) {
  const form = new FormData();
  form.set("id", String(id));
  form.set("file", file, name);
  const response = await fetch(`/api/video/${to}`, { method: "POST", headers: { "x-intrigue-local": "1" }, body: form });
  const json = await response.json().catch(() => ({ error: response.status === 413 ? "The file is too large." : "Upload failed" }));
  if (!response.ok) throw new Error(json.error || "Upload failed");
}
const usd = (n: number) => `$${n.toFixed(2)}`;
const media = (id: number, file: string) => `/api/video/media?id=${id}&file=${encodeURIComponent(file)}`;

/** Photos are shrunk in the browser (longest side 1600 px, JPEG) so they upload fast and fit any size limit. */
export async function shrink(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return await new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error("Could not read the photo.")), "image/jpeg", 0.9));
}

/** The part of a song the video lip-syncs to, cut in the browser as a small WAV (the whole song never uploads). */
async function cutAudio(file: File, start: number, seconds: number): Promise<Blob> {
  const context = new AudioContext();
  try {
    const audio = await context.decodeAudioData(await file.arrayBuffer());
    const rate = audio.sampleRate;
    const from = Math.min(Math.floor(start * rate), audio.length);
    const count = Math.max(0, Math.min(Math.floor(seconds * rate), audio.length - from));
    if (count < rate) throw new Error("The audio is shorter than 1 second from that start point.");
    // Mono, so even 30 s stays under 3 MB (the online dashboard takes 4 MB per upload).
    const channels = 1;
    const sources = Array.from({ length: audio.numberOfChannels }, (_, c) => audio.getChannelData(c).subarray(from, from + count));
    const data = [Float32Array.from({ length: count }, (_, i) => sources.reduce((sum, d) => sum + d[i], 0) / sources.length)];
    const out = new DataView(new ArrayBuffer(44 + count * channels * 2));
    const word = (at: number, s: string) => [...s].forEach((ch, i) => out.setUint8(at + i, ch.charCodeAt(0)));
    word(0, "RIFF"); out.setUint32(4, 36 + count * channels * 2, true); word(8, "WAVE"); word(12, "fmt ");
    out.setUint32(16, 16, true); out.setUint16(20, 1, true); out.setUint16(22, channels, true); out.setUint32(24, rate, true);
    out.setUint32(28, rate * channels * 2, true); out.setUint16(32, channels * 2, true); out.setUint16(34, 16, true);
    word(36, "data"); out.setUint32(40, count * channels * 2, true);
    let at = 44;
    for (let i = 0; i < count; i++) for (let c = 0; c < channels; c++) {
      const v = Math.max(-1, Math.min(1, data[c][i]));
      out.setInt16(at, v < 0 ? v * 0x8000 : v * 0x7fff, true);
      at += 2;
    }
    return new Blob([out.buffer], { type: "audio/wav" });
  } finally {
    void context.close();
  }
}

/** Something from the gallery to make again: fills the box. A new `key` starts it afresh. */
export type QuickSeed = { key: number; kind: "image" | "video"; prompt: string; photos: File[]; firstFrame: boolean; audio: File | null; audioStart: number;
  model: string; seconds: number; resolution: string; aspect: string; sound: boolean; note: string };

export default function QuickCreate({ data, projects, onChange, seed }: { data: QuickData; projects: QuickProject[]; onChange: () => Promise<void>; seed?: QuickSeed | null }) {
  const [kind, setKind] = useState<"image" | "video">(seed?.kind || "video");
  const [prompt, setPrompt] = useState(seed?.prompt || "");
  const [photos, setPhotos] = useState<File[]>(seed?.photos || []);
  const [firstFrame, setFirstFrame] = useState(seed?.firstFrame || false);
  const [audio, setAudio] = useState<File | null>(seed?.audio || null);
  const [audioStart, setAudioStart] = useState(seed?.audioStart || 0);
  const [model, setModel] = useState(seed?.kind === "video" && seed.model || data.setup.video_model);
  const [imageModel, setImageModel] = useState(seed?.kind === "image" && seed.model || data.image_models[0]?.id || data.setup.still_model);
  const chosen = data.models.find(m => m.id === model) || data.models[0];
  const [seconds, setSeconds] = useState(seed?.seconds || 5);
  const [resolution, setResolution] = useState(seed?.resolution || "720p");
  const [aspect, setAspect] = useState(seed?.aspect || "9:16");
  const [sound, setSound] = useState(seed?.kind === "video" ? seed.sound : true);
  const [pending, setPending] = useState<{ id: number; quote: Quote } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState(seed?.note || "");
  const promptBox = useRef<HTMLTextAreaElement>(null);

  /** Put "@imageN" into the prompt where the cursor is. */
  function mention(n: number) {
    const tag = `@image${n}`;
    const box = promptBox.current;
    const at = box?.selectionStart ?? prompt.length;
    const before = prompt.slice(0, at);
    const after = prompt.slice(box?.selectionEnd ?? at);
    const text = `${before}${before && !/\s$/.test(before) ? " " : ""}${tag}${after && !/^\s/.test(after) ? " " : ""}${after}`;
    setPrompt(text);
    requestAnimationFrame(() => { box?.focus(); const end = text.length - after.length; box?.setSelectionRange(end, end); });
  }
  const missing = [...new Set([...prompt.matchAll(/@image(\d+)/gi)].map(m => Number(m[1])))].filter(n => n < 1 || n > photos.length);

  const lengths = chosen ? Array.from({ length: chosen.max - chosen.min + 1 }, (_, n) => chosen.min + n) : [5];
  const length = lengths.includes(seconds) ? seconds : lengths[0];
  const resolutions = chosen?.resolutions || ["720p"];
  const quality = resolutions.includes(resolution) ? resolution : resolutions[0];

  function suggest(text: string, ratio?: string) {
    setPrompt(p => p.trim() ? `${p.trim()} ${text}` : text);
    if (ratio) setAspect(ratio);
  }

  async function discard(id: number) { await call({ action: "delete", id }).catch(() => undefined); }

  /** Step 1: make the item, upload the photos and audio, and get the exact price. */
  async function price() {
    if (!prompt.trim()) { setError("Write a prompt first."); return; }
    if (missing.length) { setError(`The prompt mentions @image${missing[0]}, but there ${photos.length === 1 ? "is 1 photo" : `are ${photos.length} photos`}.`); return; }
    setBusy(true); setError(""); setNote("Getting the price…");
    let id = 0;
    try {
      const made = await call({ action: "quick", kind, prompt, aspect, model: chosen?.id, image_model: imageModel, seconds: length, resolution: quality,
        audio: sound, first_frame: kind === "video" && firstFrame && photos.length > 0 });
      id = made.project.id;
      for (const photo of photos) await upload(id, "face", await shrink(photo), "photo.jpg");
      if (kind === "video" && audio) await upload(id, "song", await cutAudio(audio, audioStart, length), `${audio.name.replace(/\.[^.]+$/, "")}.wav`);
      const step = kind === "video" ? "clips" : "stills";
      const json = await call({ action: "quote", id, step }) as { quote: Quote };
      if (json.quote.blocker) throw new Error(json.quote.blocker);
      setPending({ id, quote: json.quote });
      setNote("");
    } catch (e) {
      if (id) await discard(id);
      setError((e as Error).message); setNote("");
    } finally { setBusy(false); }
  }

  /** Step 2: the person confirmed the price. */
  async function generate() {
    if (!pending) return;
    setBusy(true); setError("");
    try {
      await call({ action: "run", id: pending.id, step: kind === "video" ? "clips" : "stills", confirm: true, quote_hash: pending.quote.hash });
      setPending(null);
      setNote(kind === "video" ? "Generating. Videos take 1 to 5 minutes; it appears below." : "Generating. The picture appears below in a minute.");
      await onChange();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  async function cancel() {
    if (pending) await discard(pending.id);
    setPending(null);
  }

  const styles = data.presets.styles.filter(s => s.prompt);
  return <section className="opp-run quick-create">
    <div className="quick-tabs" role="tablist">
      {(["video", "image"] as const).map(k => <button key={k} type="button" role="tab" aria-selected={kind === k}
        className={kind === k ? "button-gold" : "proposal-secondary"} disabled={busy || Boolean(pending)} onClick={() => setKind(k)}>
        {k === "video" ? "Video" : "Picture"}</button>)}
    </div>

    <label className="quick-prompt">Prompt
      <textarea ref={promptBox} rows={4} maxLength={3000} value={prompt} disabled={Boolean(pending)} onChange={e => setPrompt(e.target.value)}
        placeholder={kind === "video" ? "e.g. @image1 raps to the crowd at a packed house party wearing the chain from @image2, phone flashlights, haze, handheld camera"
          : "e.g. @image1 in a cream suit on a Nairobi rooftop at sunset, editorial photo"}/>
      {missing.length > 0 && <small className="error-text">@image{missing[0]} has no photo yet: add {missing[0] - photos.length} more photo{missing[0] - photos.length === 1 ? "" : "s"} or change the number.</small>}
    </label>

    <div className="quick-suggest">
      <small className="muted">Suggestions:</small>
      {data.presets.recipes.map(r => <button key={r.id} type="button" className="quick-chip" disabled={Boolean(pending)} title={r.shots[0]?.beat}
        onClick={() => suggest(r.shots[0]?.beat || r.label, r.aspect)}>{r.label.replace(/\s*\(.*\)$/, "")}</button>)}
      {styles.map(s => <button key={s.id} type="button" className="quick-chip quick-chip-style" disabled={Boolean(pending)} title={s.hint}
        onClick={() => suggest(s.prompt || "")}>{s.label}</button>)}
    </div>

    <div className="quick-photos">
      <strong>Photos</strong> <small className="muted">up to {MAX_PHOTOS}. Click a photo to put its @image tag in the prompt, e.g. &quot;@image1 wearing the jacket from @image2&quot;</small>
      <div className="quick-thumbs">
        {photos.map((p, n) => <span key={`${p.name}${n}`} className="quick-thumb">
          <button type="button" className="quick-thumb-pick" title={`Insert @image${n + 1}`} disabled={Boolean(pending)} onClick={() => mention(n + 1)}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={URL.createObjectURL(p)} alt={`Photo ${n + 1}`}/>
            <span className="quick-tag">@image{n + 1}{kind === "video" && firstFrame && n === 0 ? " · start" : ""}</span>
          </button>
          <button type="button" className="quick-thumb-remove" aria-label="Remove photo" disabled={Boolean(pending)} onClick={() => setPhotos(photos.filter((_, i) => i !== n))}>×</button>
        </span>)}
        {photos.length < MAX_PHOTOS && <label className="quick-add">+ Add<input type="file" accept="image/png,image/jpeg,image/webp" multiple hidden disabled={Boolean(pending)}
          onChange={e => {
            const all = [...photos, ...Array.from(e.target.files || [])];
            setPhotos(all.slice(0, MAX_PHOTOS));
            setError(all.length > MAX_PHOTOS ? `${all.length - MAX_PHOTOS} left out: the limit is ${MAX_PHOTOS} photos.` : "");
            e.target.value = "";
          }}/></label>}
      </div>
      {kind === "video" && photos.length > 0 && <label className="studio-check"><input type="checkbox" checked={firstFrame} disabled={Boolean(pending)}
        onChange={e => setFirstFrame(e.target.checked)}/> Start the video from the first photo</label>}
    </div>

    {kind === "video" && <div className="quick-audio">
      <strong>Audio to lip-sync</strong> <small className="muted">optional: your song, or a voice from the Voice tab; only the part the video lasts is sent</small>
      <div className="discovery-form">
        <label>Song or voice<input type="file" accept="audio/*,.wav,.mp3,.m4a" disabled={Boolean(pending)} onChange={e => setAudio(e.target.files?.[0] || null)}/>
          {audio && <small className="muted">{audio.name} <button type="button" className="quick-chip" disabled={Boolean(pending)} onClick={() => setAudio(null)}>Remove</button></small>}</label>
        {audio && <label>Start at (seconds)<input type="number" min={0} step={0.5} value={audioStart} disabled={Boolean(pending)}
          onChange={e => setAudioStart(Math.max(0, Number(e.target.value) || 0))}/>
          <small className="muted">Uses {audioStart}s to {audioStart + length}s of {audio.name}</small></label>}
      </div>
    </div>}

    <div className="discovery-form quick-settings">
      {kind === "video" ? <>
        <label>Model<select value={chosen?.id || ""} disabled={Boolean(pending)} onChange={e => setModel(e.target.value)}>
          {data.models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
        <label>Duration<select value={length} disabled={Boolean(pending)} onChange={e => setSeconds(Number(e.target.value))}>
          {lengths.map(n => <option key={n} value={n}>{n} s</option>)}</select></label>
        <label>Quality<select value={quality} disabled={Boolean(pending)} onChange={e => setResolution(e.target.value)}>
          {resolutions.map(r => <option key={r}>{r}</option>)}</select></label>
      </> : <label>Model<select value={imageModel} disabled={Boolean(pending)} onChange={e => setImageModel(e.target.value)}>
        {data.image_models.map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>}
      <label>Format<select value={aspect} disabled={Boolean(pending)} onChange={e => setAspect(e.target.value)}>
        {data.presets.aspects.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
      {kind === "video" && chosen?.audio && !audio && <label className="studio-check"><input type="checkbox" checked={sound} disabled={Boolean(pending)}
        onChange={e => setSound(e.target.checked)}/> With sound</label>}
    </div>

    {error && <div role="alert" className="error">{error}</div>}
    {note && <div role="status" className="proposal-success">{note}</div>}

    {pending ? <div className="approval-panel">
      <h3>Price: {usd(pending.quote.total_usd)}</h3>
      <ul>{pending.quote.lines.map(l => <li key={l.label}>{l.label}: {usd(l.usd)}</li>)}</ul>
      {pending.quote.note && <small className="muted">{pending.quote.note}</small>}
      <div className="proposal-actions">
        <button type="button" className="button-gold" disabled={busy || !data.setup.admin} onClick={() => void generate()}>
          {busy ? "Starting…" : `Generate for ${usd(pending.quote.total_usd)}`}</button>
        <button type="button" className="proposal-secondary" disabled={busy} onClick={() => void cancel()}>Cancel</button>
        {!data.setup.admin && <small className="muted">Only an owner or admin can spend.</small>}
      </div>
    </div> : <div className="opp-run-controls">
      <button type="button" className="button-gold" disabled={busy} onClick={() => void price()}>{busy ? "Preparing…" : "Generate"}</button>
      <small className="muted">You see the exact price before anything is made.</small>
    </div>}

    {projects.length > 0 && <div className="quick-results">
      {projects.map(p => {
        const shot = p.shots[0];
        const asset = p.settings.quick === "video" ? shot?.clip : shot?.still;
        return <figure key={p.id} className="quick-result">
          {asset?.state === "ready" && asset.file ? (p.settings.quick === "video"
            ? <video src={media(p.id, asset.file)} controls playsInline preload="metadata"/>
            // eslint-disable-next-line @next/next/no-img-element
            : <img src={media(p.id, asset.file)} alt={shot.beat.slice(0, 80)}/>)
            : <div className="quick-wait">{asset?.state === "making" ? "Generating…" : asset?.state === "failed" ? asset.error || "Failed" : "Not generated"}</div>}
          <figcaption>
            <span title={shot?.beat}>{shot?.beat.slice(0, 90)}</span>
            <small className="muted">{p.settings.quick === "video" ? `${shot?.seconds} s · ${p.settings.resolution} · ` : ""}{p.settings.aspect} · {usd(p.spent_usd)}</small>
            <span className="proposal-actions">
              {asset?.state === "ready" && <a className="proposal-secondary" href={media(p.id, asset.file)} download>Download</a>}
              <button type="button" className="proposal-secondary" disabled={p.busy}
                onClick={() => { if (window.confirm("Delete this for good? It also leaves the gallery.")) void discard(p.id).then(onChange); }}>Delete</button>
            </span>
          </figcaption>
        </figure>;
      })}
    </div>}
  </section>;
}
