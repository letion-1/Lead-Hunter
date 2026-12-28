"use client";
// The Editing studio: open a finished video (or your own), pick a part and fix its lips, cut
// it out or keep only it; auto-correct it; or give it a mood (colour grading), chosen by hand or
// suggested by the AI after it watched the video, with a live preview. Every change is a new version, so
// Undo always works. Only fixing lips costs money, and it shows its price first.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { MOODS, painter, type Grade, type Look } from "../lib/video-grade";
import type { GalleryItem } from "./gallery";

type Version = { file: string; label: string; seconds: number; width: number; height: number; cost: number; voice: { name: string } | null };
export type EditProject = {
  id: number; title: string; busy: boolean; spent_usd: number; updated_at: string;
  finish: { edit?: { state: "none" | "making" | "ready" | "failed"; error: string; note: string; versions: Version[]; current: number; looks?: Look[]; seen?: string } };
};
type Step = "lips" | "cut" | "keep" | "auto" | "grade" | "scan";
type Quote = { action: Step; shots: string[]; lines: { label: string; usd: number }[]; total_usd: number; hash: string; blocker: string | null; note: string };
type Setup = { lips: boolean; admin: boolean };

const headers = { "Content-Type": "application/json", "x-intrigue-local": "1" };
async function send(url: string, init: RequestInit) {
  const response = await fetch(url, { method: "POST", ...init });
  const json = await response.json().catch(() => ({ error: response.status === 413 ? "The file is too large." : "Request failed" }));
  if (!response.ok) throw new Error(json.error || "Request failed");
  return json;
}
const call = (body: object) => send("/api/video", { headers, body: JSON.stringify(body) });
/** Straight to storage when hosted (the dashboard itself takes only a few MB), else through the dashboard. */
async function upload(kind: "video" | "voice", id: number, file: File, onId?: (id: number) => void): Promise<{ project: EditProject; note?: string }> {
  const target = await send("/api/video/edit", { headers, body: JSON.stringify({ kind, id, name: file.name, size: file.size }) });
  onId?.(target.id);
  if (target.url) {
    const sent = await fetch(target.url, { method: "PUT", headers: { "Content-Type": kind === "video" ? "video/mp4" : file.type || "audio/mpeg" }, body: file });
    if (!sent.ok) throw new Error(`The file could not be uploaded (${sent.status}). Try again.`);
    return send("/api/video/edit", { headers, body: JSON.stringify({ id: target.id, file: target.file, name: file.name }) });
  }
  const form = new FormData();
  form.set("id", String(target.id)); form.set("as", target.file); form.set("file", file);
  return send("/api/video/edit", { headers: { "x-intrigue-local": "1" }, body: form });
}

const tenth = (n: number) => Math.round(n * 10) / 10;
const clock = (s: number) => `${Math.floor(tenth(s) / 60)}:${(tenth(s) % 60).toFixed(1).padStart(4, "0")}`;
const media = (id: number, file: string, extra = "") => `/api/video/media?id=${id}&file=${encodeURIComponent(file)}${extra}`;
/** The shortest part that can be picked. */
const SHORTEST = 0.2;

function Bench({ project, setup, onChange, onClose }: { project: EditProject; setup: Setup; onChange: () => Promise<void>; onClose: () => void }) {
  const edit = project.finish.edit!;
  const version = edit.versions[edit.current];
  const before = edit.versions[edit.current - 1];
  const length = tenth(Math.floor(version.seconds * 10) / 10);
  const player = useRef<HTMLVideoElement>(null);
  const stopAt = useRef<number | null>(null);
  const resume = useRef(0);
  const [now, setNow] = useState(0);
  const [part, setPart] = useState<{ start: number; end: number } | null>(null);
  const [old, setOld] = useState(false);
  const [tab, setTab] = useState<"part" | "colour">("part");
  const [look, setLook] = useState<{ name: string; grade: Grade } | null>(null);
  const [strength, setStrength] = useState(80);
  const [onlyPart, setOnlyPart] = useState(false);
  const [wish, setWish] = useState("");
  const [paused, setPaused] = useState(true);
  // Reading the video's pixels for the preview needs storage to allow it; without, the video still plays.
  const [open, setOpen] = useState(true);
  const [blind, setBlind] = useState(false);
  const canvas = useRef<HTMLCanvasElement>(null);
  const preview = tab === "colour" && look && !old && !blind && open;
  const grade = look && { ...look.grade, strength: strength / 100 };
  const gradeKey = preview ? JSON.stringify([grade, onlyPart && part]) : "";
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const locked = Boolean(busy) || project.busy;
  const shown = old && before ? before : version;
  // Cutting moves everything after it, so old and new can only be compared at the same length.
  const comparable = Boolean(before) && Math.abs(before.seconds - version.seconds) < 0.1;

  useEffect(() => {
    let frame = 0;
    const tick = () => {
      const video = player.current;
      if (video) {
        setNow(tenth(video.currentTime));
        if (stopAt.current !== null && video.currentTime >= stopAt.current) { stopAt.current = null; video.pause(); }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, []);

  // The live preview: the video's own frames, coloured the way the worker will do it.
  useEffect(() => {
    const surface = canvas.current;
    if (!gradeKey || !surface) return;
    const [wanted, only] = JSON.parse(gradeKey) as [Grade, { start: number; end: number } | false | null];
    const context = surface.getContext("2d", { willReadFrequently: true });
    let paint: ((pixels: Uint8ClampedArray) => void) | null = null;
    let drawn = -1;
    let frame = 0;
    const draw = () => {
      frame = requestAnimationFrame(draw);
      const video = player.current;
      if (!video || !context || video.readyState < 2 || !video.videoWidth || video.currentTime === drawn) return;
      if (!paint) {
        const scale = Math.min(1, 420 / Math.min(video.videoWidth, video.videoHeight));
        surface.width = Math.round(video.videoWidth * scale); surface.height = Math.round(video.videoHeight * scale);
        paint = painter(wanted, surface.width, surface.height);
      }
      drawn = video.currentTime;
      context.drawImage(video, 0, 0, surface.width, surface.height);
      if (only && (drawn < only.start || drawn >= only.end)) return;
      try {
        const picture = context.getImageData(0, 0, surface.width, surface.height);
        paint(picture.data);
        context.putImageData(picture, 0, 0);
      } catch { setBlind(true); }
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, [gradeKey, shown.file]);

  const seek = (to: number) => { stopAt.current = null; if (player.current) player.current.currentTime = Math.min(length, Math.max(0, to)); };
  function choose(start: number, end: number) {
    const from = tenth(Math.min(length - SHORTEST, Math.max(0, start)));
    setPart({ start: from, end: tenth(Math.min(length, Math.max(from + SHORTEST, end))) });
    setQuote(null);
  }
  /** One second, with the moment on screen in its middle. */
  const thisSecond = () => { player.current?.pause(); const start = Math.min(Math.max(0, now - 0.5), Math.max(0, length - 1)); choose(start, start + 1); };
  const setStart = (start: number) => part && choose(Math.min(start, part.end - SHORTEST), part.end);
  const setEnd = (end: number) => part && choose(part.start, Math.max(end, part.start + SHORTEST));
  function playPart() {
    const video = player.current;
    if (!video || !part) return;
    video.currentTime = Math.max(0, part.start - 0.5);
    stopAt.current = Math.min(length, part.end + 0.5);
    void video.play();
  }
  function compare() { resume.current = part ? Math.max(0, part.start - 0.5) : player.current?.currentTime || 0; setOld(o => !o); }

  async function act(label: string, work: () => Promise<{ note?: string }>) {
    setBusy(label); setError(""); setNote("");
    try { setNote((await work()).note || ""); await onChange(); }
    catch (e) { setError((e as Error).message); await onChange().catch(() => undefined); }
    finally { setBusy(""); }
  }
  const start = (q: Quote) => act("Starting…", async () => {
    resume.current = part ? Math.max(0, part.start - 0.5) : 0;
    await call({ id: project.id, action: "run", step: q.action, shots: q.shots, quote_hash: q.hash, confirm: true });
    setQuote(null); setOld(false);
    if (q.action === "grade") setLook(null);
    // After a cut the picked times mean something else.
    if (q.action === "cut" || q.action === "keep") { setPart(null); resume.current = 0; }
    return {}; // The result has its own note, once it is there.
  });
  async function ask(step: Step) {
    setBusy("Checking…"); setError(""); setNote(""); setQuote(null);
    try {
      const times = part ? [String(part.start), String(part.end)] : [];
      const shots = step === "auto" ? [] : step === "scan" ? [wish] : step === "grade" ? [JSON.stringify({ name: look?.name, grade }), ...(onlyPart ? times : [])] : times;
      const { quote: q } = await call({ id: project.id, action: "quote", step, shots }) as { quote: Quote };
      // Free steps can be undone, so they start at once.
      if (q.total_usd > 0) setQuote(q);
      else if (q.blocker) setError(q.blocker);
      else await start(q);
    } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  }

  const stepper = (name: string, value: number, change: (to: number) => void): ReactNode => <div className="edit-time">
    <span>{name}</span>
    <button type="button" className="proposal-secondary" aria-label={`${name} 0.1 s earlier`} disabled={locked} onClick={() => { change(value - 0.1); seek(value - 0.1); }}>−</button>
    <strong>{clock(value)}</strong>
    <button type="button" className="proposal-secondary" aria-label={`${name} 0.1 s later`} disabled={locked} onClick={() => { change(value + 0.1); seek(value + 0.1); }}>+</button>
    <button type="button" className="proposal-secondary" disabled={locked} onClick={() => change(now)}>Set to {clock(now)}</button>
  </div>;

  return <section className="opp-run edit-bench">
    <header className="edit-head"><div><h2>{project.title}</h2>
      <small className="muted">{shown.label} · {clock(shown.seconds)}{project.spent_usd > 0 ? ` · spent $${project.spent_usd.toFixed(2)}` : ""}</small></div>
      <button type="button" className="proposal-secondary" onClick={onClose}>All videos</button></header>

    <div className="edit-grid">
      <div className="edit-stage">
        <div className="edit-screen">
          <video ref={player} key={`${shown.file}${open}`} src={media(project.id, shown.file)} crossOrigin={open ? "anonymous" : undefined} controls={!preview} playsInline preload="auto"
            style={{ aspectRatio: `${shown.width}/${shown.height}` }} onError={() => setOpen(false)} onPlay={() => setPaused(false)} onPause={() => setPaused(true)}
            onLoadedMetadata={e => { e.currentTarget.currentTime = resume.current; }}/>
          {preview && <canvas ref={canvas} aria-label={`Preview: ${look.name}`}/>}
        </div>
        <div className="edit-line" style={{ "--from": `${(part ? part.start / length : 0) * 100}%`, "--to": `${(part ? part.end / length : 0) * 100}%` } as React.CSSProperties}>
          <span aria-hidden="true"/>
          <input type="range" aria-label="Position in the video" min={0} max={length} step={0.1} value={Math.min(now, length)} onChange={e => { player.current?.pause(); seek(Number(e.target.value)); }}/>
        </div>
        <div className="edit-row">
          <button type="button" className="proposal-secondary" onClick={() => { const video = player.current; stopAt.current = null; if (video?.paused) void video.play(); else video?.pause(); }}>{paused ? "Play" : "Pause"}</button>
          <button type="button" className="proposal-secondary" disabled={locked || edit.current === 0} onClick={() => void act("Undoing…", () => call({ id: project.id, action: "undo" }))}>Undo</button>
          <button type="button" className="proposal-secondary" disabled={locked || edit.current >= edit.versions.length - 1} onClick={() => void act("Redoing…", () => call({ id: project.id, action: "redo" }))}>Redo</button>
          {comparable && <button type="button" className="proposal-secondary" aria-pressed={old} onClick={compare}>{old ? "Show new" : "Show before"}</button>}
          <a className="proposal-secondary" href={media(project.id, version.file, "&download=1")}>Download</a>
        </div>
      </div>

      <div className="edit-tools">
        {project.busy && <p role="status" className="approval-state">Working on it. This takes a minute or two for free changes and a few minutes for lips. You can leave this page.</p>}
        {!project.busy && edit.state === "failed" && <p role="alert" className="error">{edit.error}</p>}
        {error && <p role="alert" className="error">{error}</p>}
        {!project.busy && (note || edit.note) && !error && <p role="status" className="proposal-success">{note || edit.note}</p>}

        <div className="quick-tabs" role="tablist" aria-label="What to change">
          {(["part", "colour"] as const).map(t => <button key={t} type="button" role="tab" aria-selected={tab === t} className={tab === t ? "button-gold" : "proposal-secondary"}
            onClick={() => { setTab(t); setQuote(null); setOld(false); }}>{t === "part" ? "Lips and cuts" : "Colors and sound"}</button>)}
        </div>

        {tab === "part" && <><div className="edit-card">
          <h3>1 · Pick the part</h3>
          {!part ? <>
            <p className="muted">Stop the video where the lips are off, then:</p>
            <div className="edit-row"><button type="button" className="button-gold" disabled={locked} onClick={thisSecond}>Pick this second ({clock(now)})</button>
              <button type="button" className="proposal-secondary" disabled={locked} onClick={() => choose(0, length)}>Whole video</button></div>
          </> : <>
            {stepper("From", part.start, setStart)}
            {stepper("To", part.end, setEnd)}
            <div className="edit-row"><button type="button" className="proposal-secondary" onClick={playPart}>Play this part</button>
              <button type="button" className="proposal-secondary" disabled={locked} onClick={thisSecond}>Pick another second</button>
              <span className="muted">{(part.end - part.start).toFixed(1)} s</span></div>
          </>}
        </div>

        <div className="edit-card">
          <h3>2 · Change it</h3>
          <div className="edit-row">
            <button type="button" className="button-gold" disabled={locked || !part} onClick={() => void ask("lips")}>Fix the lips</button>
            <button type="button" className="proposal-secondary" disabled={locked || !part} onClick={() => void ask("cut")}>Cut it out</button>
            <button type="button" className="proposal-secondary" disabled={locked || !part} onClick={() => void ask("keep")}>Keep only this</button>
          </div>
          {quote && <div className="studio-quote" role="dialog" aria-label="Price check">
            <p><strong>{quote.lines[0].label}: about ${quote.total_usd.toFixed(2)}</strong></p>
            <small className="muted">{quote.note}</small>
            {quote.blocker ? <p className="ads-warning">{quote.blocker}{!setup.lips && <> <a href="/settings">Open Settings</a></>}</p>
              : !setup.admin && <p className="ads-warning">Only owners and admins can spend credit.</p>}
            <div className="edit-row"><button type="button" className="button-gold" disabled={locked || Boolean(quote.blocker) || !setup.admin} onClick={() => void start(quote)}>Confirm, about ${quote.total_usd.toFixed(2)}</button>
              <button type="button" className="proposal-secondary" disabled={locked} onClick={() => setQuote(null)}>Cancel</button></div>
          </div>}
          <div className="edit-voice">
            {version.voice ? <small className="muted">The lips follow: {version.voice.name} (voice only).</small>
              : <small className="muted">Is there music in this video? Add the voice on its own, as long as the video, so the lips follow the words and not the beat.</small>}
            <label className="proposal-secondary">{version.voice ? "Change the voice" : "Add voice only"}<input type="file" accept=".mp3,.m4a,.wav,audio/*" hidden disabled={locked}
              onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void act("Uploading the voice…", () => upload("voice", project.id, file)); }}/></label>
          </div>
        </div>

        </>}

        {tab === "colour" && <><div className="edit-card">
          <h3>Pick a mood</h3>
          <p className="muted">Tap one to see it on your video. Nothing changes until you press Apply.</p>
          <div className="edit-moods">{MOODS.map(m => <button key={m.id} type="button" aria-pressed={look?.name === m.name} disabled={locked} onClick={() => { setLook(m); setOld(false); }}>
            <strong>{m.name}</strong><small>{m.hint}</small></button>)}</div>
          <label className="edit-wish">Or tell the AI what you want
            <input maxLength={400} value={wish} placeholder="e.g. warm and expensive, like a late summer evening" onChange={e => setWish(e.target.value)}/></label>
          <div className="edit-row"><button type="button" className="proposal-secondary" disabled={locked} onClick={() => void ask("scan")}>{wish.trim() ? "Make this look" : "Let the AI watch it and suggest"}</button>
            <small className="muted">Less than a cent.</small></div>
          {edit.looks && edit.looks.length > 0 && <>
            {edit.seen && <p className="muted">{edit.seen}</p>}
            <div className="edit-moods">{edit.looks.map((l, n) => <button key={n} type="button" aria-pressed={look?.name === l.name} disabled={locked} onClick={() => { setLook(l); setOld(false); }}>
              <strong>{l.name}</strong><small>{l.why}</small></button>)}</div></>}
          {look && <div className="edit-apply">
            {(blind || !open) && <p className="muted">This browser cannot show it live. Apply it to see it; Undo brings the old colors back.</p>}
            <label>Strength: {strength}%<input type="range" min={10} max={100} step={5} value={strength} onChange={e => setStrength(Number(e.target.value))}/></label>
            {part && <label className="studio-check"><input type="checkbox" checked={onlyPart} onChange={e => setOnlyPart(e.target.checked)}/> Only from {clock(part.start)} to {clock(part.end)}</label>}
            {version.label.startsWith("Color:") && <small className="muted">This video already has a mood. To swap it instead of adding to it, press Undo first.</small>}
            <div className="edit-row"><button type="button" className="button-gold" disabled={locked} onClick={() => void ask("grade")}>Apply {look.name}</button>
              <button type="button" className="proposal-secondary" onClick={() => setLook(null)}>Cancel</button></div>
          </div>}
        </div>

        <div className="edit-card">
          <h3>Auto-correct</h3>
          <div className="edit-row"><button type="button" className="proposal-secondary" disabled={locked} onClick={() => void ask("auto")}>Auto-correct</button>
            <small className="muted">Evens out light, colors and loudness, only where needed. Free.</small></div>
        </div></>}
        {busy && <p role="status" className="muted">{busy}</p>}
        <button type="button" className="edit-remove" disabled={locked} onClick={() => {
          if (window.confirm("Close this edit? The version you see now stays in the Gallery. Undo will no longer be possible."))
            void act("Closing…", async () => { const done = await call({ id: project.id, action: "delete", keep: true }); onClose(); return done; });
        }}>Close and remove from this list</button>
      </div>
    </div>
  </section>;
}

export default function Editor({ projects, openId, setup, onOpen, onChange }: { projects: EditProject[]; openId: number; setup: Setup; onOpen: (id: number) => void; onChange: () => Promise<void> }) {
  const [videos, setVideos] = useState<GalleryItem[] | null>(null);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const open = projects.find(p => p.id === openId && p.finish.edit?.versions.length);
  const started = projects.filter(p => p.finish.edit?.versions.length);

  useEffect(() => {
    if (open) return;
    let gone = false;
    void (async () => {
      const response = await fetch("/api/video/gallery?kind=video", { cache: "no-store" }).catch(() => null);
      const json = response?.ok ? await response.json() as { assets: GalleryItem[] } : { assets: [] };
      if (!gone) setVideos(json.assets.slice(0, 8));
    })();
    return () => { gone = true; };
  }, [open]);

  async function edit(item: GalleryItem) {
    setBusy("Opening the video…"); setError("");
    try { const { project } = await call({ action: "edit", asset: item.id }); await onChange(); onOpen(project.id); }
    catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  }
  async function own(file: File) {
    setBusy("Uploading your video. Keep this page open…"); setError("");
    let id = 0;
    try { const { project } = await upload("video", 0, file, made => { id = made; }); await onChange(); onOpen(project.id); }
    catch (e) { setError((e as Error).message); if (id) await call({ id, action: "delete" }).catch(() => undefined); }
    finally { setBusy(""); }
  }

  if (open) return <Bench key={open.id} project={open} setup={setup} onChange={onChange} onClose={() => onOpen(0)}/>;
  return <section className="opp-run edit-start">
    <div><h2>Which video do you want to edit?</h2>
      <p className="muted">Fix the lips in one exact second, cut parts out, or give it a new mood with colors. Your original is always kept.</p></div>
    {error && <p role="alert" className="error">{error}</p>}
    {busy ? <p role="status" className="proposal-success">{busy}</p> : <div className="edit-row">
      <label className="button-gold">Use my own video<input type="file" accept="video/mp4,video/quicktime,.mp4,.mov" hidden onChange={e => { const file = e.target.files?.[0]; e.target.value = ""; if (file) void own(file); }}/></label>
      <small className="muted">MP4 or MOV, up to 3 minutes and 50 MB.</small></div>}
    {started.length > 0 && <div><h3>Continue</h3><div className="gallery-grid">{started.map(p => { const e = p.finish.edit!; const v = e.versions[e.current];
      return <button type="button" key={p.id} className="gallery-tile" disabled={Boolean(busy)} onClick={() => onOpen(p.id)}>
        <video src={`${media(p.id, v.file)}#t=0.1`} muted playsInline preload="metadata"/>
        {p.busy && <span className="gallery-kind">Working…</span>}
        <span className="gallery-text"><strong>{p.title}</strong><small className="muted">{v.label}</small></span></button>; })}</div></div>}
    {videos && videos.length > 0 && <div><h3>Finished in the studio</h3><div className="gallery-grid">{videos.map(item =>
      <button type="button" key={item.id} className="gallery-tile" disabled={Boolean(busy)} onClick={() => void edit(item)}>
        <video src={`/api/video/gallery/media?asset=${item.id}#t=0.1`} muted playsInline preload="metadata"/>
        <span className="gallery-text"><strong>{item.project_title}</strong><small className="muted">{item.details.seconds} s</small></span></button>)}</div>
      <small className="muted">Older videos and single clips: open them in the Gallery and press Edit.</small></div>}
  </section>;
}
