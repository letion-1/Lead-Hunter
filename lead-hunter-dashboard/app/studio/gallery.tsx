"use client";
// The studio gallery: every picture, clip and finished video made so far, like Higgsfield's
// asset library. Opening one shows what made it (prompt, model, settings, reference photos).
// "Make again" fills the quick create box with all of it; nothing is spent until the person
// generates there and confirms the price. Using something in a shot is free.
import { useCallback, useEffect, useRef, useState } from "react";
import { MAX_PHOTOS } from "../lib/video-presets";
import type { QuickSeed } from "./quick-create";

type Kind = "picture" | "clip" | "video";
export type GalleryItem = {
  id: number; project_id: number; project_title: string; shot_number: number; kind: Kind; file: string; prompt: string; cost_usd: number; exact: boolean; created_at: string;
  details: { quick: boolean; model: string; aspect: string; resolution: string; seconds: number; audio: boolean; upscaled: boolean; photos: string[]; first_frame: boolean;
    sound: string; sound_name: string; sound_start: number };
};
export type GalleryTarget = { id: number; title: string; busy: boolean; shots: { id: string; seconds: number }[] };

const KINDS: { id: "" | Kind; label: string }[] = [{ id: "", label: "All" }, { id: "picture", label: "Pictures" }, { id: "clip", label: "Clips" }, { id: "video", label: "Finished videos" }];
const KIND_LABEL: Record<Kind, string> = { picture: "Picture", clip: "Clip", video: "Finished video" };
const src = (item: GalleryItem, file = "", extra = "") => `/api/video/gallery/media?asset=${item.id}${file ? `&file=${encodeURIComponent(file)}` : ""}${extra}`;

async function fetchPage(kind: string, search: string, offset: number): Promise<{ assets: GalleryItem[]; total: number }> {
  const response = await fetch(`/api/video/gallery?${new URLSearchParams({ kind, search, offset: String(offset) })}`, { cache: "no-store" });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json.error || "The gallery could not be loaded.");
  return json;
}
async function post(body: object): Promise<{ note?: string }> {
  const response = await fetch("/api/video/gallery", { method: "POST", headers: { "Content-Type": "application/json", "x-intrigue-local": "1" }, body: JSON.stringify(body) });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json.error || "Request failed");
  return json;
}
/** A stored photo or sound as a file, so quick create can treat it like an upload. */
async function fileFrom(item: GalleryItem, file: string, name: string): Promise<File | null> {
  const response = await fetch(src(item, file, "&direct=1"));
  if (!response.ok) return null;
  const blob = await response.blob();
  return new File([blob], name, { type: blob.type });
}

function Preview({ item, large = false }: { item: GalleryItem; large?: boolean }) {
  const [gone, setGone] = useState(false);
  if (gone) return <div className="quick-wait">This file was not kept. Its prompt and settings are still here.</div>;
  if (item.kind === "picture") {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={src(item)} alt={item.prompt.slice(0, 120) || "Picture"} loading="lazy" onError={() => setGone(true)}/>;
  }
  return <video src={`${src(item)}#t=0.1`} controls={large} autoPlay={large} muted={!large} playsInline preload="metadata" onError={() => setGone(true)}/>;
}

export default function Gallery({ targets, models, imageModels, onReuse, onOpenProject, onEdit, onChange }: {
  targets: GalleryTarget[]; models: { id: string; label: string }[]; imageModels: { id: string; label: string }[];
  onReuse: (seed: Omit<QuickSeed, "key">) => void; onOpenProject: (id: number) => void; onEdit: (asset: number) => void; onChange: () => Promise<void>;
}) {
  const [kind, setKind] = useState<"" | Kind>("");
  const [typed, setTyped] = useState("");
  const [search, setSearch] = useState("");
  const [items, setItems] = useState<GalleryItem[] | null>(null);
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState<GalleryItem | null>(null);
  const [target, setTarget] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const latest = useRef(0);

  const load = useCallback(async (offset: number) => {
    const mine = ++latest.current;
    try {
      const page = await fetchPage(kind, search, offset);
      if (mine !== latest.current) return; // a newer filter or search is on its way
      // New work can shift the pages, so an item already shown is not added twice.
      setItems(old => offset && old ? [...old, ...page.assets.filter(a => !old.some(o => o.id === a.id))] : page.assets);
      setTotal(page.total);
      setError("");
    } catch (e) { if (mine === latest.current) setError((e as Error).message); }
  }, [kind, search]);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- loads from the server when the filter changes
  useEffect(() => { void load(0); }, [load]);
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(typed.trim()), 350);
    return () => window.clearTimeout(timer);
  }, [typed]);

  function show(item: GalleryItem) {
    setOpen(item); setError(""); setNote(""); setTarget("");
    dialog.current?.showModal();
  }
  const close = () => dialog.current?.close();

  async function again(item: GalleryItem) {
    const d = item.details;
    setBusy("Getting the photos and settings…"); setError("");
    try {
      const wanted = d.photos.slice(0, MAX_PHOTOS);
      const photos = await Promise.all(wanted.map((f, n) => fileFrom(item, f, `photo-${n + 1}.${f.split(".").pop()}`)));
      const sound = d.sound ? await fileFrom(item, d.sound, `${d.sound_name || "song"}.${d.sound.split(".").pop()}`) : null;
      const lost = photos.flatMap((p, n) => p ? [] : [n + 1]);
      const known = (item.kind === "picture" ? imageModels : models).some(m => m.id === d.model);
      const warnings = [
        lost.length ? `Photo ${lost.join(", ")} was not kept, so add it again and check the @image numbers in the prompt.` : "",
        d.photos.length > MAX_PHOTOS ? `Only the first ${MAX_PHOTOS} of ${d.photos.length} photos fit; check the @image numbers in the prompt.` : "",
        d.sound && !sound ? "The song was not kept, so add it again." : "",
        known ? "" : `The model it was made with (${d.model || "unknown"}) is not in the list, so check the model.`,
      ].filter(Boolean);
      close();
      onReuse({ kind: item.kind === "picture" ? "image" : "video", prompt: item.prompt.slice(0, 3000), photos: photos.filter(p => p !== null), firstFrame: d.first_frame,
        audio: sound, audioStart: d.sound_start, model: known ? d.model : "", seconds: d.seconds, resolution: d.resolution, aspect: d.aspect, sound: d.audio,
        note: ["Everything is filled in again. Change what you like, then press Generate to see the price.", ...warnings].join(" ") });
    } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  }
  async function use(item: GalleryItem) {
    const [project, shot] = target.split("|");
    setBusy("Putting it in the shot…"); setError(""); setNote("");
    try { setNote((await post({ action: "use", asset: item.id, project: Number(project), shot })).note || "Done."); await onChange(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  }
  async function remove(item: GalleryItem) {
    if (!window.confirm(`Delete this ${KIND_LABEL[item.kind].toLowerCase()} for good? It cannot be brought back.`)) return;
    setBusy("Deleting…"); setError(""); setNote("");
    try {
      await post({ action: "delete", asset: item.id });
      close();
      setItems(old => old?.filter(i => i.id !== item.id) || null);
      setTotal(n => Math.max(0, n - 1));
      await onChange();
    } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  }
  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setNote("Prompt copied."); } catch { setError("The browser did not allow copying. Select the text instead."); }
  }

  const label = (id: string) => [...models, ...imageModels].find(m => m.id === id)?.label || id;
  const from = (item: GalleryItem) => item.details.quick ? "Quick create" : `${item.project_title}${item.shot_number ? ` · shot ${item.shot_number}` : ""}`;
  const project = open && targets.find(t => t.id === open.project_id);
  return <section className="opp-run studio-gallery">
    <div className="gallery-bar">
      <div className="quick-tabs" role="group" aria-label="Show">
        {KINDS.map(k => <button key={k.id} type="button" aria-pressed={kind === k.id} className={kind === k.id ? "button-gold" : "proposal-secondary"} onClick={() => setKind(k.id)}>{k.label}</button>)}
      </div>
      <input type="search" aria-label="Search the gallery" placeholder="Search prompts and video titles" value={typed} onChange={e => setTyped(e.target.value)}/>
      <button type="button" className="proposal-secondary" onClick={() => void load(0)}>Refresh</button>
    </div>
    {error && !open && <div role="alert" className="error">{error}</div>}
    {!items ? !error && <p className="muted">Loading…</p> : !items.length
      ? <p className="muted">{kind || search ? "Nothing matches." : "Nothing here yet. Everything you make in the studio appears here by itself."}</p>
      : <>
        <small className="muted">{items.length} of {total}, newest first. Click one to see how it was made, or to make it again.</small>
        <div className="gallery-grid">{items.map(item => <button type="button" key={item.id} className="gallery-tile" onClick={() => show(item)}>
          <Preview item={item}/>
          <span className="gallery-kind">{KIND_LABEL[item.kind]}{item.details.seconds ? ` · ${item.details.seconds} s` : ""}</span>
          <span className="gallery-text"><strong>{from(item)}</strong><small className="muted">{new Date(item.created_at).toLocaleDateString()}</small></span>
        </button>)}</div>
        {items.length < total && <div><button type="button" className="proposal-secondary" onClick={() => void load(items.length)}>Show more</button></div>}
      </>}

    <dialog ref={dialog} className="gallery-dialog" aria-label="How this was made" onClose={() => setOpen(null)} onClick={e => { if (e.target === dialog.current) close(); }}>
      {open && <div className="gallery-detail">
        <div className="gallery-media"><Preview key={open.id} item={open} large/></div>
        <div className="gallery-info">
          <header><h2>{KIND_LABEL[open.kind]}</h2><button type="button" className="proposal-secondary" onClick={close}>Close</button></header>
          <small className="muted">{from(open)} · {new Date(open.created_at).toLocaleString()}</small>
          {open.prompt && <div><strong>Prompt</strong><p className="gallery-prompt">{open.prompt}</p>
            <button type="button" className="proposal-secondary" onClick={() => void copy(open.prompt)}>Copy prompt</button></div>}
          <dl>
            {open.details.model && <><dt>Model</dt><dd>{label(open.details.model)}</dd></>}
            <dt>Format</dt><dd>{open.details.aspect}{open.details.resolution ? ` · ${open.details.resolution}` : ""}{open.details.upscaled ? " · upscaled 2x" : ""}</dd>
            {open.details.seconds > 0 && <><dt>Length</dt><dd>{open.details.seconds} s</dd></>}
            {open.details.sound && <><dt>Lip-synced to</dt><dd>{open.details.sound_name || "your audio"}, from {open.details.sound_start} s</dd></>}
            {open.cost_usd > 0 && <><dt>Cost</dt><dd>${open.cost_usd.toFixed(2)}</dd></>}
          </dl>
          {open.details.photos.length > 0 && <div><strong>Reference photos</strong><div className="gallery-photos">{open.details.photos.map((f, n) =>
            // eslint-disable-next-line @next/next/no-img-element
            <img key={f} src={src(open, f)} alt={`Reference photo ${n + 1}`} title={`@image${n + 1}`} loading="lazy"/>)}</div></div>}
          {!open.exact && <small className="muted">Made before the gallery existed. The settings shown are the ones its video had when it was added here, so they can differ if you changed the video after making this.</small>}
          {error && <div role="alert" className="error">{error}</div>}
          {(busy || note) && <div role="status" className="proposal-success">{busy || note}</div>}
          <div className="proposal-actions">
            {open.kind !== "video" && <button type="button" className="button-gold" disabled={Boolean(busy)} onClick={() => void again(open)}>Make again</button>}
            {open.kind !== "picture" && <button type="button" className={open.kind === "video" ? "button-gold" : "proposal-secondary"} disabled={Boolean(busy)} onClick={() => { const { id } = open; close(); onEdit(id); }}>Edit</button>}
            {project && <button type="button" className="proposal-secondary" onClick={() => { close(); onOpenProject(project.id); }}>Open its video</button>}
            <a className="proposal-secondary" href={src(open, "", "&download=1")} download>Download</a>
            <button type="button" className="proposal-secondary" disabled={Boolean(busy)} onClick={() => void remove(open)}>Delete</button>
          </div>
          {open.kind !== "video" && <small className="muted">Make again fills in the prompt, photos and settings. You see the price before anything is made.</small>}
          {open.kind !== "video" && targets.length > 0 && <div className="gallery-use">
            <label>Use it in a video (free)<select value={target} onChange={e => setTarget(e.target.value)}>
              <option value="">Choose a shot…</option>
              {targets.map(t => <optgroup key={t.id} label={t.title}>{t.shots.map((s, n) => <option key={s.id} value={`${t.id}|${s.id}`} disabled={t.busy}>{`Shot ${n + 1} (${s.seconds} s)`}</option>)}</optgroup>)}
            </select></label>
            <button type="button" className="proposal-secondary" disabled={!target || Boolean(busy)} onClick={() => void use(open)}>Put in this shot</button>
          </div>}
        </div>
      </div>}
    </dialog>
  </section>;
}
