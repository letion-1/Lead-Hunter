"use client";
// Video studio: ads and social videos made shot by shot. Pick a recipe or let the AI plan
// the shots, make a still picture per shot (cheap), animate each picture into a clip
// (Seedance), then join, caption, add music and upscale. Every paid step shows its price
// first and only runs after you confirm it.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MAX_CAPTION, quotedLyrics, shotCaption } from "../lib/video-captions";
import WorkspaceSidebar from "../components/workspace-sidebar";
import { MAX_PHOTOS } from "../lib/video-presets";
import Editor, { type EditProject } from "./editor";
import Gallery from "./gallery";
import VoiceStudio from "./voice";
import QuickCreate, { shrink, type QuickData, type QuickProject, type QuickSeed } from "./quick-create";

type AssetState = "none" | "making" | "ready" | "failed";
type Asset = { file: string; state: AssetState; error: string; cost: number; prompt: string };
type Shot = { id: string; beat: string; camera: string; seconds: number; caption: string; still_prompt: string; still: Asset; clip: Asset };
type Settings = { aspect: string; resolution: string; model: string; audio: boolean; style: string; sound: "clip" | "music" | "both" | "none" | "song";
  music: string; music_volume: number; captions: boolean; upscale: boolean;
  song: string; song_name: string; song_seconds: number; song_start: number; song_length: number; vocals: string; vocals_name: string; voice: string; voice_name: string; voice_seconds: number; faces: string[]; lipsync: boolean };
type Project = {
  id: number; batch: string; title: string; brief: string; source: string; settings: Settings; shots: Shot[]; spent_usd: number; created_at: string; busy: boolean;
  finish: { state: AssetState; error: string; file: string; cost: number; seconds: number; upscaled: boolean;
    up?: { state: AssetState; error: string; file: string; note: string; seconds: number; width: number; height: number; from: "final" | "own";
      own: { file: string; name: string; seconds: number; width: number; height: number } | null } };
  events: { id: number; action: string; actor: string; detail: string; cost_usd: number; created_at: string }[];
};
type Preset = { id: string; label: string; hint: string };
type Recipe = Preset & { aspect: string; shots: unknown[] };
type Model = { id: string; label: string; resolutions: string[]; min: number; max: number; audio: boolean };
type Payload = {
  projects: Project[]; models: Model[]; image_models: { id: string; label: string }[];
  presets: { camera: Preset[]; styles: Preset[]; recipes: Recipe[]; aspects: { id: string; label: string }[] };
  setup: { enabled: boolean; ai: boolean; live_prices: boolean; video_model: string; still_model: string; still_cost: number; max_spend: number; admin: boolean; lips: boolean; worker_jobs: number };
};
type Step = "stills" | "clips" | "finish" | "upscale";
type Quote = { action: Step; shots: string[]; lines: { label: string; usd: number }[]; total_usd: number; hash: string; blocker: string | null; note: string };

const headers = { "Content-Type": "application/json", "x-intrigue-local": "1" };
async function call(body: object) {
  const response = await fetch("/api/video", { method: "POST", headers, body: JSON.stringify(body) });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || "Request failed");
  return json;
}
const usd = (n: number) => `$${n.toFixed(2)}`;
const media = (project: Project, file: string) => `/api/video/media?id=${project.id}&file=${encodeURIComponent(file)}`;
const STEP_LABEL: Record<Step, string> = { stills: "Make pictures", clips: "Animate", finish: "Finish video", upscale: "Upscale" };
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

function editable(p: Project) {
  return { title: p.title, brief: p.brief, settings: { ...p.settings },
    shots: p.shots.map(s => ({ id: s.id, beat: s.beat, camera: s.camera, seconds: s.seconds, caption: s.caption, still_prompt: s.still_prompt })) };
}
type Edits = ReturnType<typeof editable>;

function PriceCheck({ quote, busy, admin, onConfirm, onCancel }: { quote: Quote; busy: boolean; admin: boolean; onConfirm: () => void; onCancel: () => void }) {
  return <div className="studio-quote" role="dialog" aria-label="Price check">
    <h4>{STEP_LABEL[quote.action]}: price check</h4>
    <table><tbody>{quote.lines.map((l, n) => <tr key={n}><td>{l.label}</td><td>{usd(l.usd)}</td></tr>)}
      <tr className="studio-quote-total"><td>Total, charged to your OpenRouter credit</td><td>{usd(quote.total_usd)}</td></tr></tbody></table>
    {quote.note && <small className="muted">{quote.note}</small>}
    {quote.blocker ? <p className="ads-warning">{quote.blocker}</p> : !admin && <p className="ads-warning">Only owners and admins can spend credit.</p>}
    <div className="proposal-actions">
      <button type="button" className="button-gold" disabled={busy || Boolean(quote.blocker) || !admin} onClick={onConfirm}>
        {busy ? "Starting…" : quote.total_usd > 0 ? `Confirm and spend ${usd(quote.total_usd)}` : "Confirm (free)"}</button>
      <button type="button" className="proposal-secondary" disabled={busy} onClick={onCancel}>Cancel</button>
    </div>
  </div>;
}

function stateText(asset: Asset, what: string) {
  if (asset.state === "making") return `Making the ${what}…`;
  if (asset.state === "failed") return `The ${what} could not be made: ${asset.error}`;
  return "";
}

function ProjectCard({ project, data, onChange, onEdit, setError }: { project: Project; data: Payload; onChange: () => Promise<void>; onEdit: () => void; setError: (e: string) => void }) {
  const original = useMemo(() => editable(project), [project]);
  const [edits, setEdits] = useState<Edits>(original);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [quote, setQuote] = useState<Quote | null>(null);
  const dirty = JSON.stringify(edits) !== JSON.stringify(original);
  const set = (patch: Partial<Settings>) => setEdits(e => ({ ...e, settings: { ...e.settings, ...patch } }));
  const setShot = (id: string, patch: Partial<Edits["shots"][number]>) => setEdits(e => ({ ...e, shots: e.shots.map(s => s.id === id ? { ...s, ...patch } : s) }));
  const move = (index: number, by: number) => setEdits(e => {
    const shots = [...e.shots];
    const [shot] = shots.splice(index, 1);
    shots.splice(Math.min(shots.length, Math.max(0, index + by)), 0, shot);
    return { ...e, shots };
  });
  const model = data.models.find(m => m.id === (edits.settings.model || data.setup.video_model));
  const shotsWithStill = project.shots.filter(s => s.still.state === "ready").length;
  const shotsWithClip = project.shots.filter(s => s.clip.state === "ready").length;
  const totalSeconds = edits.shots.reduce((n, s) => n + Number(s.seconds || 0), 0);

  async function act(body: object, done = "") {
    setBusy(true); setError(""); setNote("");
    try { const json = await call({ id: project.id, ...body }); setNote(json.note || done); await onChange(); }
    catch (e) { setError((e as Error).message); await onChange(); }
    finally { setBusy(false); }
  }
  async function save() {
    if (!dirty) return;
    await call({ id: project.id, action: "save", project: edits });
  }
  async function price(step: Step, shots: string[] = []) {
    setBusy(true); setError(""); setNote(""); setQuote(null);
    try {
      await save();
      const json = await call({ id: project.id, action: "quote", step, shots });
      setQuote(json.quote);
      if (dirty) await onChange();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function confirm() {
    if (!quote) return;
    await act({ action: "run", step: quote.action, shots: quote.shots, quote_hash: quote.hash, confirm: true });
    setQuote(null);
  }
  async function upload(file: File | undefined, to: "music" | "song" | "vocals" = "music") {
    if (!file) return;
    setBusy(true); setError(""); setNote(to === "song" ? "Uploading the song…" : to === "vocals" ? "Uploading the vocals…" : "");
    try {
      await save();
      const form = new FormData();
      form.set("id", String(project.id));
      form.set("file", file);
      if (to === "vocals") form.set("part", "vocals");
      const response = await fetch(`/api/video/${to === "vocals" ? "song" : to}`, { method: "POST", headers: { "x-intrigue-local": "1" }, body: form });
      const json = await response.json().catch(() => ({ error: response.status === 413 ? "The file is too large." : "Upload failed" }));
      if (!response.ok) throw new Error(json.error || "Upload failed");
      setNote(json.note || "Added.");
      await onChange();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function uploadPhotos(files: File[]) {
    const room = MAX_PHOTOS - project.settings.faces.length;
    if (!files.length) return;
    setBusy(true); setError(""); setNote("");
    let added = 0;
    try {
      await save();
      for (const file of files.slice(0, room)) {
        setNote(`Uploading photo ${added + 1} of ${Math.min(files.length, room)}…`);
        const form = new FormData();
        form.set("id", String(project.id));
        form.set("file", await shrink(file), "photo.jpg");
        const response = await fetch("/api/video/face", { method: "POST", headers: { "x-intrigue-local": "1" }, body: form });
        const json = await response.json().catch(() => ({ error: response.status === 413 ? "The photo is too large." : "Upload failed" }));
        if (!response.ok) throw new Error(json.error || "Upload failed");
        added++;
      }
      // Shown at the top of the page: this card is drawn afresh once its photos change.
      if (files.length > room) setError(`${added} photo${added === 1 ? "" : "s"} added, ${files.length - room} left out: the limit is ${MAX_PHOTOS}.`);
    } catch (e) { setError(`${(e as Error).message}${added ? ` (${added} photo${added === 1 ? "" : "s"} added before that.)` : ""}`); }
    finally { await onChange().catch(() => undefined); setBusy(false); }
  }
  async function uploadPicture(shotId: string, file: File | undefined) {
    if (!file) return;
    setBusy(true); setError(""); setNote("Uploading the picture…");
    try {
      await save();
      const form = new FormData();
      form.set("id", String(project.id));
      form.set("shot", shotId);
      form.set("file", await shrink(file), "picture.jpg");
      const response = await fetch("/api/video/picture", { method: "POST", headers: { "x-intrigue-local": "1" }, body: form });
      const json = await response.json().catch(() => ({ error: response.status === 413 ? "The picture is too large." : "Upload failed" }));
      if (!response.ok) throw new Error(json.error || "Upload failed");
      setNote(json.note || "Added.");
      await onChange();
    } catch (e) { setNote(""); setError((e as Error).message); } finally { setBusy(false); }
  }
  /** Your own finished video, to upscale. Large files go straight to storage; the dashboard then checks what arrived. */
  async function uploadOwn(file: File | undefined) {
    if (!file) return;
    setBusy(true); setError(""); setQuote(null); setNote("Uploading your video. Keep this page open…");
    try {
      const post = async (init: RequestInit) => {
        const response = await fetch("/api/video/upscale", { method: "POST", ...init });
        const json = await response.json().catch(() => ({ error: response.status === 413 ? "The video is too large." : "Upload failed" }));
        if (!response.ok) throw new Error(json.error || "Upload failed");
        return json;
      };
      const target = await post({ headers, body: JSON.stringify({ id: project.id, size: file.size }) });
      if (target.url) {
        const sent = await fetch(target.url, { method: "PUT", headers: { "Content-Type": "video/mp4" }, body: file });
        if (!sent.ok) throw new Error(`The video could not be uploaded (${sent.status}). Try again.`);
        await post({ headers, body: JSON.stringify({ id: project.id, file: target.file, name: file.name }) });
      } else {
        const form = new FormData();
        form.set("id", String(project.id));
        form.set("file", file);
        await post({ headers: { "x-intrigue-local": "1" }, body: form });
      }
      // Straight on to the price: adding the video is only the first half of the click.
      const json = await call({ id: project.id, action: "quote", step: "upscale", shots: ["own"] });
      setNote(""); setQuote(json.quote);
    } catch (e) { setNote(""); setError((e as Error).message); }
    finally { await onChange().catch(() => undefined); setBusy(false); }
  }
  const up = project.finish.up;
  const music = Boolean(project.settings.song);
  const withoutCaption = edits.shots.flatMap((s, n) => shotCaption(s, music) ? [] : [n + 1]);
  const songStart = Number(edits.settings.song_start) || 0;
  const spans = edits.shots.map((_, n) => {
    const start = songStart + edits.shots.slice(0, n).reduce((sum, s) => sum + Number(s.seconds || 0), 0);
    return { start, end: start + Number(edits.shots[n].seconds || 0) };
  });

  const adLink = project.source.startsWith("ad:") ? "/ads" : "";
  return <section className="opp-run studio-project" id={`video-${project.id}`}>
    <div>
      <h2>{project.title} {project.busy && <span className="status-pill status-evidence_only">Working…</span>}
        {project.finish.state === "ready" && <span className="status-pill status-evidence_only">Finished</span>}</h2>
      <small className="muted">{project.shots.length} shots · {totalSeconds} s · pictures {shotsWithStill}/{project.shots.length} · clips {shotsWithClip}/{project.shots.length} · spent {usd(project.spent_usd)}
        {adLink && <> · made from an ad (<a href={adLink}>Ads</a>)</>}</small>
      <ol className="ads-steps">
        <li className={shotsWithStill === project.shots.length ? "ads-step-on" : ""}>{shotsWithStill === project.shots.length ? "✓ " : ""}1 Pictures</li>
        <li className={shotsWithClip === project.shots.length ? "ads-step-on" : ""}>{shotsWithClip === project.shots.length ? "✓ " : ""}2 Animate</li>
        <li className={project.finish.state === "ready" ? "ads-step-on" : ""}>{project.finish.state === "ready" ? "✓ " : ""}3 Finish</li>
      </ol>
    </div>

    <div className="approval-panel">
      <h3>Look and format</h3>
      <div className="discovery-form">
        <label className="span-all">Title<input maxLength={100} value={edits.title} onChange={e => setEdits({ ...edits, title: e.target.value })}/></label>
        <label className="span-all">{music ? "Lyrics and ideas (paste the lyrics; add settings, outfits, the vibe)" : "Brief (what the video is about, for whom, what they should do)"}
          <textarea maxLength={6000} style={{ minHeight: music ? 140 : 70 }} value={edits.brief}
          onChange={e => setEdits({ ...edits, brief: e.target.value })}/></label>
        <label>Format<select value={edits.settings.aspect} onChange={e => set({ aspect: e.target.value })}>
          {data.presets.aspects.map(a => <option key={a.id} value={a.id}>{a.label}</option>)}</select></label>
        <label>Style<select value={edits.settings.style} onChange={e => set({ style: e.target.value })}>
          {data.presets.styles.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select>
          <small className="muted">{data.presets.styles.find(s => s.id === edits.settings.style)?.hint}</small></label>
        <label>Video model<select value={edits.settings.model || data.setup.video_model} onChange={e => set({ model: e.target.value })}>
          {(data.models.length ? data.models : [{ id: data.setup.video_model, label: data.setup.video_model } as Model]).map(m => <option key={m.id} value={m.id}>{m.label}</option>)}</select></label>
        <label>Quality<select value={edits.settings.resolution} onChange={e => set({ resolution: e.target.value })}>
          {(model?.resolutions || ["480p", "720p", "1080p"]).map(r => <option key={r} value={r}>{r}{r === "480p" ? " (cheap drafts)" : r === "1080p" ? " (best)" : ""}</option>)}</select></label>
        <label className="studio-check"><input type="checkbox" checked={edits.settings.audio} disabled={model && !model.audio}
          onChange={e => set({ audio: e.target.checked })}/> Clips with their own sound (ambience, effects)</label>
      </div>
      <div className="opp-run-controls">
        <button type="button" className="proposal-secondary" disabled={busy || project.busy || !data.setup.ai || !edits.brief.trim()}
          onClick={() => { if (project.shots.some(s => s.still.file) && !window.confirm("Replace all shots (and their pictures and clips) with a new AI plan?")) return;
            void (async () => { await save().catch(() => undefined); await act({ action: "storyboard" }); })(); }}>Plan the shots with AI</button>
        <small className="muted">Uses the brief and the style. Costs less than a cent.</small>
      </div>
    </div>

    <div className="approval-panel">
      <h3>Music video {music ? "" : <small className="muted">(optional: add your song to make this a lip-synced music video)</small>}</h3>
      <div className="discovery-form">
        <label>Your song (WAV, MP3 or M4A; only music you have the rights to)<input type="file" accept=".wav,.mp3,.m4a,audio/*" disabled={busy || project.busy}
          onChange={e => void upload(e.target.files?.[0], "song")}/>
          {music && <small className="muted">{project.settings.song_name}{project.settings.song_seconds ? ` · ${clock(project.settings.song_seconds)}` : ""}{" "}
            <audio src={media(project, project.settings.song)} controls preload="none"/></small>}</label>
        {music && <>
          <label>Start in the song at (seconds)<input type="number" min={0} step={0.1} max={Math.max(0, project.settings.song_seconds - 4) || undefined}
            value={edits.settings.song_start} onChange={e => set({ song_start: Number(e.target.value) })}/>
            <small className="muted">{clock(Number(edits.settings.song_start) || 0)}. For a 30 s promo, start where the hook begins.</small></label>
          <label>Seconds of the song to use (0 = to the end)<input type="number" min={0} value={edits.settings.song_length}
            onChange={e => set({ song_length: Number(e.target.value) })}/>
            <small className="muted">The AI plans shots for exactly this much. Your shots now: {totalSeconds} s.</small></label>
          <label className="studio-check"><input type="checkbox" checked={edits.settings.lipsync} onChange={e => set({ lipsync: e.target.checked })}/> Lip-sync every clip to its part of the song</label>
          {edits.settings.lipsync && <label>Vocals only (optional, for closer lip sync)<input type="file" accept=".wav,.mp3,.m4a,audio/*" disabled={busy || project.busy}
            onChange={e => void upload(e.target.files?.[0], "vocals")}/>
            <small className="muted">The same song with only the voice. The lips follow it, and the finished video plays the full song.</small>
            {project.settings.vocals && <small className="muted">{project.settings.vocals_name}{" "}
              <audio src={media(project, project.settings.vocals)} controls preload="none"/>
              <button type="button" className="proposal-secondary" disabled={busy || project.busy}
                onClick={e => { e.preventDefault(); void act({ action: "save", project: { ...edits, settings: { ...edits.settings, vocals: "" } } }, "Vocals removed."); }}>Remove</button></small>}</label>}
        </>}
        <div className="span-all">
          <strong>Face and reference photos</strong> <small className="muted">({project.settings.faces.length}/{MAX_PHOTOS}) Start with 2 or 3 clear photos of the face: front-on and slightly turned, good light, no sunglasses. Then clothes, shoes, chains, logos or a car. Every picture and clip gets all of them.</small>
          <div className="proposal-actions">
            {project.settings.faces.map(f => <span key={f} style={{ display: "inline-flex", flexDirection: "column", gap: 4 }}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={media(project, f)} alt="Reference photo" style={{ width: 72, height: 72, objectFit: "cover", borderRadius: 8 }}/>
              <button type="button" className="proposal-secondary" disabled={busy || project.busy}
                onClick={() => void act({ action: "save", project: { ...edits, settings: { ...edits.settings, faces: project.settings.faces.filter(x => x !== f) } } }, "Photo removed.")}>Remove</button>
            </span>)}
            {project.settings.faces.length < MAX_PHOTOS && <label className="proposal-secondary">Add photos<input type="file" accept="image/png,image/jpeg,image/webp" multiple hidden disabled={busy}
              onChange={e => { void uploadPhotos(Array.from(e.target.files || [])); e.target.value = ""; }}/></label>}
          </div>
        </div>
      </div>
      {music && <small className="muted">Plan the shots with AI after pasting the lyrics: it splits the song into shots of 5 to 10 s, back to back. Each clip is lip-synced to its own part of the song, and the finished video plays your original track.</small>}
    </div>

    {edits.shots.map((shot, index) => {
      const saved = project.shots.find(s => s.id === shot.id);
      const cam = data.presets.camera.find(c => c.id === shot.camera);
      return <article className="approval-panel studio-shot" key={shot.id}>
        <div className="studio-shot-media">
          {saved?.still.state === "ready"
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={media(project, saved.still.file)} alt={`Picture for shot ${index + 1}`} style={{ aspectRatio: project.settings.aspect.replace(":", "/") }}/>
            : <div className="ads-pic-empty" style={{ aspectRatio: project.settings.aspect.replace(":", "/") }}>{saved ? stateText(saved.still, "picture") || "No picture yet" : "Save to add this shot"}</div>}
          {saved?.clip.state === "ready" && <video src={media(project, saved.clip.file)} controls muted loop playsInline preload="metadata"
            style={{ aspectRatio: project.settings.aspect.replace(":", "/") }}/>}
          {saved && saved.clip.state !== "ready" && saved.clip.state !== "none" && <div className="ads-pic-empty">{stateText(saved.clip, "clip")}</div>}
          {saved?.clip.state === "ready" && saved.clip.error && <small className="ads-warning">{saved.clip.error}</small>}
        </div>
        <div>
          <h3>Shot {index + 1}{music && spans[index] && <small className="muted"> · song {clock(spans[index].start)}–{clock(spans[index].end)}</small>}</h3>
          <div className="discovery-form">
            <label className="span-all">What happens<textarea maxLength={600} style={{ minHeight: 60 }} value={shot.beat} onChange={e => setShot(shot.id, { beat: e.target.value })}/></label>
            <label>Camera<select value={shot.camera} onChange={e => setShot(shot.id, { camera: e.target.value })}>
              {data.presets.camera.map(c => <option key={c.id} value={c.id}>{c.label}</option>)}</select>
              <small className="muted">{cam?.hint}</small></label>
            <label>Seconds{model ? ` (${model.min}–${model.max})` : ""}<input type="number" min={model?.min || 3} max={model?.max || 30} value={shot.seconds}
              onChange={e => setShot(shot.id, { seconds: Number(e.target.value) })}/></label>
            {music ? <label className="span-all">Lyrics on screen (one line per row, shown one after the other)
              <textarea maxLength={MAX_CAPTION} style={{ minHeight: 90 }} value={shot.caption} placeholder={quotedLyrics(shot.beat) || "Type the words sung in this shot"}
                onChange={e => setShot(shot.id, { caption: e.target.value })}/>
              {!shot.caption.trim() && quotedLyrics(shot.beat) && <small className="muted">Left empty, it shows the lyrics from &quot;What happens&quot;, as in grey above.</small>}</label>
              : <label className="span-all">Caption on screen (optional)<input maxLength={120} value={shot.caption} onChange={e => setShot(shot.id, { caption: e.target.value })}/></label>}
          </div>
          <details><summary className="muted">Picture prompt (advanced)</summary>
            <textarea maxLength={1500} style={{ minHeight: 70, width: "100%" }} placeholder="Leave empty to build it from 'What happens' and the style." value={shot.still_prompt}
              onChange={e => setShot(shot.id, { still_prompt: e.target.value })}/></details>
          <div className="proposal-actions">
            {saved && <button type="button" className="proposal-secondary" disabled={busy || project.busy} onClick={() => void price("stills", [shot.id])}>
              {saved.still.state === "ready" ? "New picture" : "Make picture"}</button>}
            {saved && !project.busy && <label className="proposal-secondary">Use my own picture<input type="file" accept="image/png,image/jpeg,image/webp" hidden disabled={busy}
              onChange={e => { void uploadPicture(shot.id, e.target.files?.[0]); e.target.value = ""; }}/></label>}
            {saved?.still.state === "ready" && <button type="button" className="proposal-secondary" disabled={busy || project.busy} onClick={() => void price("clips", [shot.id])}>
              {saved.clip.state === "ready" ? "Animate again" : "Animate this shot"}</button>}
            <button type="button" className="proposal-secondary" disabled={index === 0} onClick={() => move(index, -1)} aria-label="Move shot up">↑</button>
            <button type="button" className="proposal-secondary" disabled={index === edits.shots.length - 1} onClick={() => move(index, 1)} aria-label="Move shot down">↓</button>
            <button type="button" className="proposal-secondary" disabled={edits.shots.length < 2} onClick={() => setEdits(e => ({ ...e, shots: e.shots.filter(s => s.id !== shot.id) }))}>Remove</button>
          </div>
        </div>
      </article>;
    })}
    {edits.shots.length < 30 && <div><button type="button" className="proposal-secondary" onClick={() => setEdits(e => ({ ...e,
      shots: [...e.shots, { id: `new${Date.now()}`, beat: "", camera: "push_in", seconds: 5, caption: "", still_prompt: "" }] }))}>Add a shot</button></div>}

    <div className="approval-panel">
      <h3>Finish</h3>
      <div className="discovery-form">
        <label>Sound<select value={edits.settings.sound} onChange={e => set({ sound: e.target.value as Settings["sound"] })}>
          <option value="clip">The clips&apos; own sound</option><option value="music">Music only</option>
          <option value="both">Music under the clips&apos; sound</option><option value="none">Silent</option>
          {music && <option value="song">Your song (music video)</option>}</select></label>
        <label>Music track (MP3, M4A or WAV, up to 4 MB; only music you may use)<input type="file" accept=".mp3,.m4a,.wav,audio/*" disabled={busy}
          onChange={e => void upload(e.target.files?.[0])}/>
          {project.settings.music && <small className="muted">Added. <audio src={media(project, project.settings.music)} controls preload="none"/></small>}</label>
        {project.settings.music && <label>Music volume<input type="range" min={0.05} max={1} step={0.05} value={edits.settings.music_volume}
          onChange={e => set({ music_volume: Number(e.target.value) })}/></label>}
        {!music && <label>Voice-over{project.settings.voice ? <small className="muted">{project.settings.voice_name} · {project.settings.voice_seconds} s{" "}
          <audio src={media(project, project.settings.voice)} controls preload="none"/>
          <button type="button" className="proposal-secondary" disabled={busy || project.busy}
            onClick={e => { e.preventDefault(); void act({ action: "save", project: { ...edits, settings: { ...edits.settings, voice: "" } } }, "Voice-over removed."); }}>Remove</button></small>
          : <small className="muted">Make one in the Voice tab at the top, in the accent you want, and pick this video under it.</small>}</label>}
        <label className="studio-check"><input type="checkbox" checked={edits.settings.captions} onChange={e => set({ captions: e.target.checked })}/> {music ? "Show the lyrics on screen" : "Show the captions"}</label>
        {edits.settings.captions && withoutCaption.length > 0 && <p className="ads-warning span-all">{withoutCaption.length === edits.shots.length
          ? "No words will show: the caption box of every shot is empty. Fill it in under each shot above."
          : `No words will show on shot ${withoutCaption.join(", ")}: the caption box is empty.`}</p>}
        <label className="studio-check"><input type="checkbox" checked={edits.settings.upscale} onChange={e => set({ upscale: e.target.checked })}/> Upscale 2x (sharper, e.g. 720p to 1440p; costs extra)</label>
      </div>
      {project.finish.state === "ready" && <div className="studio-final">
        <video src={media(project, project.finish.file)} controls playsInline preload="metadata" style={{ aspectRatio: project.settings.aspect.replace(":", "/") }}/>
        <p><a className="proposal-secondary" href={`${media(project, project.finish.file)}&download=1`}>Download MP4</a>{" "}
          <button type="button" className="proposal-secondary" disabled={project.busy} onClick={onEdit}>Edit or fix lips</button>{" "}
          <span className="muted">{project.finish.seconds} s{project.finish.upscaled ? ", upscaled" : ""}. Ready for ads and, soon, for social posting.</span></p>
      </div>}
      {project.finish.state === "making" && <p className="approval-state">Putting the video together on your PC worker…</p>}
      {project.finish.state === "failed" && <p role="alert" className="error">{project.finish.error}</p>}
    </div>

    <div className="approval-panel">
      <h3>Upscale a finished video</h3>
      <p className="muted">Makes a video twice as sharp, e.g. 720p to 1440p. Use the one finished here, or your own (MP4 or MOV, up to 60 s and 50 MB). You see the price first.</p>
      <div className="proposal-actions">
        <button type="button" className="proposal-secondary" disabled={busy || project.busy || project.finish.state !== "ready" || project.finish.upscaled}
          onClick={() => void price("upscale", ["final"])}>Upscale</button>
        {busy || project.busy ? <button type="button" className="proposal-secondary" disabled>Use my own</button>
          : <label className="proposal-secondary">Use my own<input type="file" accept="video/mp4,video/quicktime,.mp4,.mov" hidden
            onChange={e => { void uploadOwn(e.target.files?.[0]); e.target.value = ""; }}/></label>}
        {up?.own && <button type="button" className="proposal-secondary" disabled={busy || project.busy}
          onClick={() => void price("upscale", ["own"])}>Upscale “{up.own.name}”</button>}
      </div>
      {project.finish.state !== "ready" && <small className="muted">“Upscale” works once this video is finished. “Use my own” works any time.</small>}
      {quote?.action === "upscale" && <PriceCheck quote={quote} busy={busy} admin={data.setup.admin} onConfirm={() => void confirm()} onCancel={() => setQuote(null)}/>}
      {up?.state === "making" && <p className="approval-state">Upscaling. This takes a few minutes…</p>}
      {up?.state === "failed" && <p role="alert" className="error">{up.error}</p>}
      {up?.file && <div className="studio-final">
        <video src={media(project, up.file)} controls playsInline preload="metadata" style={{ aspectRatio: `${up.width}/${up.height}` }}/>
        <p><a className="proposal-secondary" href={`${media(project, up.file)}&download=1`}>Download upscaled MP4</a>{" "}
          <span className="muted">{up.width}x{up.height}, {up.seconds} s. {up.note}</span></p>
      </div>}
    </div>

    <div className="proposal-actions studio-steps">
      <button type="button" className="proposal-secondary" disabled={busy || !dirty} onClick={() => void act({ action: "save", project: edits }, "Saved.")}>Save changes</button>
      <button type="button" className="proposal-secondary" disabled={busy || project.busy} onClick={() => void price("stills")}>1 · Make pictures</button>
      <button type="button" className="proposal-secondary" disabled={busy || project.busy || shotsWithStill === 0} onClick={() => void price("clips")}>2 · Animate</button>
      <button type="button" className="proposal-primary" disabled={busy || project.busy || shotsWithClip < project.shots.length} onClick={() => void price("finish")}>3 · Finish video</button>
    </div>
    {quote && quote.action !== "upscale" && <PriceCheck quote={quote} busy={busy} admin={data.setup.admin} onConfirm={() => void confirm()} onCancel={() => setQuote(null)}/>}
    {note && <p className="approval-state approval-ok">{note}</p>}
    <div><button type="button" className="proposal-secondary" disabled={busy || project.busy}
      onClick={() => { if (window.confirm("Delete this video? Its pictures and clips stay in the Gallery, where you can delete them one by one.")) void act({ action: "delete", keep: true }); }}>Delete video</button></div>
    {project.events.length > 0 && <details><summary className="muted">History and costs</summary><ol className="approval-history">{project.events.map(e =>
      <li key={e.id}><strong>{e.action}</strong> · {new Date(e.created_at).toLocaleString()} · {e.actor} · {e.detail}{e.cost_usd ? ` · ${usd(e.cost_usd)}` : ""}</li>)}</ol></details>}
  </section>;
}

export default function StudioPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [recipe, setRecipe] = useState("product_hero");
  const [title, setTitle] = useState("");
  const [brief, setBrief] = useState("");
  const [style, setStyle] = useState("cinematic");
  const [view, setView] = useState<"create" | "voice" | "edit" | "gallery">("create");
  const [editing, setEditing] = useState(0);
  const [seed, setSeed] = useState<QuickSeed | null>(null);
  const advanced = useRef<HTMLDetailsElement>(null);

  const load = useCallback(async () => {
    const response = await fetch("/api/video", { cache: "no-store" });
    if (response.ok) setData(await response.json() as Payload);
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- first load from the server
  useEffect(() => { void load().catch(e => setError(String(e))); }, [load]);
  const working = data?.projects.some(p => p.busy);
  const isQuick = (p: Project) => p.source.startsWith("quick:");
  const isEdit = (p: Project) => p.source.startsWith("edit:");
  const isShots = (p: Project) => !isQuick(p) && !isEdit(p);
  useEffect(() => {
    if (!working) return;
    const timer = window.setTimeout(() => void load(), 6000);
    return () => window.clearTimeout(timer);
  }, [data, working, load]);

  async function create() {
    setBusy(true); setError(""); setNote("");
    try {
      const chosen = data?.presets.recipes.find(r => r.id === recipe);
      await call({ action: "create", recipe, title, brief, style, aspect: chosen?.aspect });
      setNote("Video created below. Change the shots, then make the pictures.");
      setTitle(""); setBrief("");
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  /** From the gallery: fill quick create with everything a past generation was made with. */
  function reuse(from: Omit<QuickSeed, "key">) {
    setSeed(old => ({ ...from, key: (old?.key || 0) + 1 }));
    setView("create");
    window.scrollTo({ top: 0 });
  }
  /** Open a gallery item or a project's finished video in the Editing studio. */
  async function openEditor(from: { asset?: number; project?: number }) {
    setError(""); setNote("Opening the Editing studio…");
    try {
      const { project } = await call({ action: "edit", ...from });
      await load();
      setEditing(project.id); setView("edit"); window.scrollTo({ top: 0 });
    } catch (e) { setError((e as Error).message); window.scrollTo({ top: 0 }); } finally { setNote(""); }
  }
  function openProject(id: number) {
    setView("create");
    if (advanced.current) advanced.current.open = true;
    requestAnimationFrame(() => document.getElementById(`video-${id}`)?.scrollIntoView({ block: "start" }));
  }

  const setup = data?.setup;
  return <div className="shell">
    <WorkspaceSidebar/>
    <main className="main">
      <header className="topbar compact-topbar"><div>
        <p className="eyebrow">Create</p>
        <h1>Video studio</h1>
        <p className="subtitle">Make a picture or a video from a prompt and your photos. For longer videos, build them shot by shot further down.</p>
      </div><span className="mode-label">Nothing is made until you confirm the price</span></header>
      {error && <div role="alert" className="error">{error}</div>}
      {note && <div role="status" className="proposal-success">{note}</div>}

      {setup && !setup.enabled && <section className="opp-run studio-off">
        <div><h2>The Video studio is switched off</h2>
          <p>While it is off you can plan videos here, but nothing is generated and nothing is spent.</p>
          <p className="muted">To switch it on again: <a href="/settings">Settings</a> › Video studio › clear “Video studio on” or set it to 1.</p></div>
      </section>}

      <div className="quick-tabs studio-views" role="tablist" aria-label="Video studio">
        {(["create", "voice", "edit", "gallery"] as const).map(v => <button key={v} type="button" role="tab" aria-selected={view === v} className={view === v ? "button-gold" : "proposal-secondary"}
          onClick={() => setView(v)}>{v === "create" ? "Create" : v === "voice" ? "Voice" : v === "edit" ? "Edit" : "Gallery"}</button>)}
      </div>
      {view === "gallery" && data && <Gallery targets={data.projects.filter(isShots)} models={data.models} imageModels={data.image_models}
        onReuse={reuse} onOpenProject={openProject} onEdit={asset => void openEditor({ asset })} onChange={load}/>}
      {view === "voice" && data && setup && <VoiceStudio setup={{ admin: setup.admin, max_seconds: data.models.find(m => m.id === setup.video_model)?.max || 10 }}
        targets={data.projects.filter(p => isShots(p) && !p.settings.song)} onReuse={reuse} onChange={load}/>}
      {view === "edit" && data && setup && <Editor projects={data.projects.filter(isEdit) as unknown as EditProject[]} openId={editing} setup={setup} onOpen={setEditing} onChange={load}/>}

      {/* Hidden, not removed, while the gallery is open: edits that are not saved yet stay. */}
      <div hidden={view !== "create"}>
      {data && setup && <QuickCreate key={seed?.key || 0} seed={seed} data={data as unknown as QuickData} projects={data.projects.filter(isQuick) as unknown as QuickProject[]} onChange={load}/>}

      <details className="studio-advanced" ref={advanced}>
      <summary>Shot-by-shot videos (storyboard, music videos, joining clips)</summary>
      {setup && <section className="opp-run">
        <div><h2>How it works</h2></div>
        <ol className="approval-history">
          <li><strong>1 · Pictures</strong> · each shot starts as a still picture ({setup.still_model}, about {usd(setup.still_cost)} each). Make them again until they look right.</li>
          <li><strong>2 · Animate</strong> · the picture becomes the first frame of a clip ({setup.video_model}). Prices are {setup.live_prices ? "live from OpenRouter" : "OpenRouter's list prices (live prices could not be read)"}; a 5 s clip at 720p is about $1.15.</li>
          <li><strong>3 · Finish</strong> · your PC worker joins the clips with ffmpeg, adds captions and music, and can upscale it.</li>
          <li><strong>Spending limit</strong> · one click never spends more than {usd(setup.max_spend)} (Settings › Video studio).{!setup.ai && " Add the OpenRouter key in Settings › AI first."}</li>
        </ol>
      </section>}

      {data && <section className="opp-run">
        <div><h2>New video</h2><p className="muted">Start from a tested recipe. You can change every shot.</p></div>
        <div className="studio-recipes">{data.presets.recipes.map(r => <button type="button" key={r.id} className={`studio-recipe${recipe === r.id ? " studio-recipe-on" : ""}`}
          onClick={() => setRecipe(r.id)}><strong>{r.label}</strong><span>{r.hint}</span><small>{data.presets.aspects.find(a => a.id === r.aspect)?.label}</small></button>)}
          <button type="button" className={`studio-recipe${recipe === "" ? " studio-recipe-on" : ""}`} onClick={() => setRecipe("")}>
            <strong>Blank</strong><span>One empty shot. Write your own, or let the AI plan it from the brief.</span></button></div>
        <div className="discovery-form">
          <label>Title (optional)<input maxLength={100} value={title} onChange={e => setTitle(e.target.value)}/></label>
          <label>Style<select value={style} onChange={e => setStyle(e.target.value)}>{data.presets.styles.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
          <label className="span-all">Brief (optional)<input maxLength={6000} value={brief} placeholder="e.g. 15 second Instagram ad for a Cologne real estate agent, luxury flats, call to book a viewing"
            onChange={e => setBrief(e.target.value)}/></label>
        </div>
        <div className="opp-run-controls"><button type="button" className="button-gold" disabled={busy} onClick={() => void create()}>{busy ? "Creating…" : "Create video"}</button>
          <small className="muted">Creating is free. Prices appear before anything is made.</small></div>
      </section>}

      {(data?.projects || []).filter(isShots).map(p => <ProjectCard key={`${p.id}:${JSON.stringify(editable(p))}`} project={p} data={data!} onChange={load} onEdit={() => void openEditor({ project: p.id })} setError={setError}/>)}
      </details>
      </div>
    </main>
  </div>;
}
