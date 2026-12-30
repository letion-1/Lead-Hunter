"use client";

// Your own hero videos for demo websites of one industry (real estate). Upload once; the
// worker makes a small, silent copy and a still; every real estate demo then plays one.
import { useEffect, useState } from "react";

type Video = { id: string; industry: string; name: string; status: "processing" | "ready" | "failed"; error: string;
  width: number; height: number; seconds: number; bytes: number; used: number; cut_end?: number; full?: boolean; version?: number };
type Library = { videos: Video[]; industries: { id: string; label: string }[] };
const local = { "x-intrigue-local": "1" };

/** `wanted`: real estate is being searched or shown, so a missing video is called out. */
export default function HeroVideos({ wanted = false }: { wanted?: boolean }) {
  const [library, setLibrary] = useState<Library | null>(null);
  const [industry, setIndustry] = useState("real_estate");
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");

  const load = () => fetch("/api/websites/hero-videos", { headers: local, cache: "no-store" })
    .then(async response => { if (response.ok) setLibrary(await response.json()); }).catch(() => undefined);
  useEffect(() => {
    let active = true;
    fetch("/api/websites/hero-videos", { headers: local, cache: "no-store" })
      .then(async response => { if (active && response.ok) setLibrary(await response.json()); }).catch(() => undefined);
    return () => { active = false; };
  }, []);
  // While a video is being made smaller on the worker, look again every 10 seconds.
  const waiting = Boolean(library?.videos.some(v => v.status === "processing"));
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void load(), 10_000);
    return () => clearInterval(timer);
  }, [waiting]);

  async function post(init: RequestInit) {
    const response = await fetch("/api/websites/hero-videos", { method: "POST", ...init });
    const json = await response.json().catch(() => ({ error: response.status === 413 ? "The video is too large." : "Upload failed" }));
    if (!response.ok) throw new Error(json.error || "Upload failed");
    return json;
  }
  async function upload(file: File | undefined) {
    if (!file) return;
    setBusy(true); setError(""); setNote("Uploading your video. Keep this page open…");
    try {
      const json = { "Content-Type": "application/json", ...local };
      const target = await post({ headers: json, body: JSON.stringify({ size: file.size }) });
      if (target.url) {
        const sent = await fetch(target.url, { method: "PUT", headers: { "Content-Type": file.type || "video/mp4" }, body: file });
        if (!sent.ok) throw new Error(`The video could not be uploaded (${sent.status}). Try again.`);
        setLibrary(await post({ headers: json, body: JSON.stringify({ id: target.id, industry, name: file.name }) }));
      } else {
        const form = new FormData();
        form.set("industry", industry);
        form.set("file", file);
        setLibrary(await post({ headers: local, body: form }));
      }
      setNote("Uploaded. Your PC worker now makes a small, silent copy for the web. This takes a minute or two.");
    } catch (e) { setNote(""); setError((e as Error).message); } finally { setBusy(false); }
  }
  async function remove(id: string) {
    setError("");
    try { setLibrary(await post({ headers: { "Content-Type": "application/json", ...local }, body: JSON.stringify({ action: "remove", id }) })); }
    catch (e) { setError((e as Error).message); }
  }

  async function remake(id: string, full: boolean) {
    setError("");
    try { setLibrary(await post({ headers: { "Content-Type": "application/json", ...local }, body: JSON.stringify({ action: "remake", id, full }) })); }
    catch (e) { setError((e as Error).message); }
  }

  const ready = library?.videos.filter(v => v.status === "ready").length || 0;
  const missing = wanted && library !== null && !library.videos.some(v => v.status !== "failed");
  const label = (id: string) => library?.industries.find(i => i.id === id)?.label.split(" (")[0] || id;
  return <details id="hero-videos" className={`web-hero-videos${missing ? " web-hero-missing" : ""}`} open={missing || undefined}>
    <summary>{missing ? "Add your hero video: your real estate demos don't have it yet" : `Hero videos${library?.videos.length ? ` (${ready} ready)` : ""}`}</summary>
    <p className="muted">Add your own video once and every real estate demo plays it full screen behind the headline (architects and home builders use your real estate video too, until you add one just for them), straight away, with no
      Rebuild and no AI picture. Add two or three and neighbouring agents get different ones. A logo or fade at the end of your video is cut off
      by itself. Remove a video and its demos switch to another of yours. Use footage you own or have the rights to. The homes in it are shown as
      examples, never as the agent&apos;s own listings. Phones, slow connections and people who turn off motion see a still from the video.</p>
    <div className="opp-run-controls">
      <label>Industry
        <select value={industry} onChange={e => setIndustry(e.target.value)}>
          {(library?.industries || [{ id: "real_estate", label: "Real estate" }]).map(i => <option key={i.id} value={i.id}>{i.label}</option>)}
        </select>
      </label>
      <label className="button-secondary">{busy ? "Uploading…" : "Add a video (MP4 or MOV, up to 50 MB)"}
        <input type="file" accept="video/mp4,video/quicktime,.mp4,.mov" hidden disabled={busy}
          onChange={e => { void upload(e.target.files?.[0]); e.target.value = ""; }}/></label>
    </div>
    {note && <p className="muted" role="status">{note}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {library && library.videos.length > 0 && <ul className="web-hero-list">
      {library.videos.map(v => <li key={v.id}>
        {v.bytes > 0 && /* eslint-disable-next-line @next/next/no-img-element */
          <img className="web-hero-still" src={`/api/websites/hero-videos?still=${v.id}&v=${v.version || 0}`} alt="" width={96} height={54}/>}
        <strong>{v.name}</strong> <span className="muted">· {label(v.industry)}</span>
        {v.status === "processing" && <span className="muted"> · {v.bytes > 0 ? "Being made again on your PC worker (demos keep playing the copy they have)…" : "Being made smaller on your PC worker…"}</span>}
        {v.status === "failed" && <span className="web-hero-issue"> {v.error}</span>}
        {v.status === "ready" && <span className="muted"> · {v.seconds} s, {v.width}x{v.height}, {(v.bytes / 1024 / 1024).toFixed(1)} MB · used by {v.used} demo{v.used === 1 ? "" : "s"}
          {v.cut_end ? ` · ${v.cut_end} s cut off the end (a logo or fade)` : ""}</span>}
        {v.status === "ready" && v.error && <span className="web-hero-issue"> {v.error}</span>}
        {v.status === "ready" && (v.cut_end
          ? <button type="button" className="button-quiet" onClick={() => void remake(v.id, true)}>Keep the whole video</button>
          : v.full ? <button type="button" className="button-quiet" onClick={() => void remake(v.id, false)}>Cut a logo or fade off the end</button> : null)}
        <button type="button" className="button-quiet" onClick={() => void remove(v.id)}>Remove</button>
      </li>)}
    </ul>}
  </details>;
}
