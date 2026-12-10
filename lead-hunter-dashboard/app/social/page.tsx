"use client";
// Social: turn one idea into posts for each platform, with an image card or a short
// video, then review, approve and publish each post yourself.
import { useCallback, useEffect, useState } from "react";
import WorkspaceSidebar from "../components/workspace-sidebar";

type Platform = "youtube" | "x" | "linkedin" | "instagram" | "facebook" | "tiktok";
type PlatformStatus = { platform: Platform; label: string; media: string[]; configured: boolean; connected: boolean; account: string };
type Post = {
  id: number; batch: string; platform: Platform; language: string; topic: string; title: string; text: string; media_kind: "none" | "image" | "video";
  status: "DRAFT" | "APPROVED" | "PUBLISHED"; approved_by: string; approved_at: string; published_at: string; remote_url: string; created_at: string;
  content_hash: string; media: { state: string; error?: string; voice?: boolean; stock?: boolean }; approval_blocker: string | null;
  publish_blocker: string | null; events: { id: number; action: string; detail: string; created_at: string; actor: string }[];
};
type Payload = { posts: Post[]; platforms: PlatformStatus[]; aiConfigured: boolean };

const SERVICES = [
  ["ai_receptionist", "AI Receptionist"], ["ai_automation", "AI Automation"], ["ai_video_marketing", "AI Video Marketing"],
  ["web_development", "Web Development"], ["custom_app", "Custom App"],
];
const headers = { "Content-Type": "application/json", "x-intrigue-local": "1" };
const inputStyle = { border: "1px solid #dee3e7", borderRadius: 10, padding: "10px 12px", fontSize: 12, width: "100%" };

async function call(url: string, body: object) {
  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || "Request failed");
  return json;
}

function PostCard({ post, onChange, setError }: { post: Post; onChange: () => Promise<void>; setError: (e: string) => void }) {
  const [title, setTitle] = useState(post.title);
  const [text, setText] = useState(post.text);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const dirty = title !== post.title || text !== post.text;
  const label = { youtube: "YouTube Shorts", x: "X", linkedin: "LinkedIn", instagram: "Instagram", facebook: "Facebook Page", tiktok: "TikTok" }[post.platform];

  async function act(body: object, done = "") {
    setBusy(true); setError(""); setNote("");
    try { const json = await call("/api/social", { id: post.id, ...body }); setNote(json.note || done); await onChange(); }
    catch (e) { setError(`${label}: ${(e as Error).message}`); await onChange(); }
    finally { setBusy(false); }
  }

  return <article className="approval-panel" style={{ marginTop: 14 }}>
    <h3>{label} <span className="status-pill status-evidence_only">{post.status === "PUBLISHED" ? "Published" : post.status === "APPROVED" ? "Approved" : "Draft"}</span></h3>
    {post.media_kind !== "none" && <div style={{ margin: "8px 0" }}>
      {post.media.state === "ready"
        ? post.media_kind === "image"
          // eslint-disable-next-line @next/next/no-img-element
          ? <img src={`/api/social/media?id=${post.id}&h=${post.content_hash.slice(0, 8)}`} alt="Post image" style={{ maxWidth: 260, borderRadius: 8 }} />
          : <video src={`/api/social/media?id=${post.id}&h=${post.content_hash.slice(0, 8)}`} controls style={{ maxWidth: 220, borderRadius: 8 }} />
        : <p className="approval-state">{post.media.state === "rendering" ? `Making the ${post.media_kind}… this takes a minute or two.` : `The ${post.media_kind} could not be made: ${post.media.error}`}</p>}
      {post.media_kind === "video" && post.media.state === "ready" && post.media.voice === false &&
        <small className="muted"> No voice for this language is installed in Windows, so the video has captions only. </small>}
    </div>}
    {post.platform === "youtube" && <label>Title<input style={inputStyle} maxLength={100} value={title} disabled={post.status === "PUBLISHED"} onChange={e => setTitle(e.target.value)} /></label>}
    <label>Text<textarea style={{ ...inputStyle, minHeight: 120 }} value={text} disabled={post.status === "PUBLISHED"} onChange={e => setText(e.target.value)} /></label>
    <small className="muted">{text.length} characters</small>
    {post.status !== "PUBLISHED" && <div className="proposal-actions">
      <button type="button" className="proposal-secondary" disabled={busy || !dirty} onClick={() => void act({ action: "save", title, text }, "Saved.")}>Save</button>
      {post.status === "APPROVED"
        ? <button type="button" className="proposal-secondary" disabled={busy} onClick={() => void act({ action: "revoke" }, "Approval withdrawn.")}>Withdraw approval</button>
        : <button type="button" className="proposal-secondary" disabled={busy || dirty || Boolean(post.approval_blocker)} onClick={() => {
          if (window.confirm(`Approve this exact ${label} post, with its ${post.media_kind === "none" ? "text" : post.media_kind}?`)) void act({ action: "approve", content_hash: post.content_hash, confirm: true }, "Approved.");
        }}>Approve</button>}
      <button type="button" className="proposal-primary" disabled={busy || dirty || Boolean(post.publish_blocker)} onClick={() => {
        if (window.confirm(`Publish this post on ${label} now? It will be public on your account.`)) void act({ action: "publish", content_hash: post.content_hash, confirm: true }, "Published.");
      }}>{busy ? "Working…" : `Publish on ${label}`}</button>
      {post.media_kind !== "none" && <button type="button" className="proposal-secondary" disabled={busy} onClick={() => void act({ action: "rerender" }, "Making it again.")}>Make {post.media_kind} again</button>}
      {post.status === "DRAFT" && <button type="button" className="proposal-secondary" disabled={busy} onClick={() => { if (window.confirm("Delete this draft?")) void act({ action: "delete" }); }}>Delete</button>}
    </div>}
    <p className="approval-state">{dirty ? "Save your changes, then approve them." : post.status === "PUBLISHED"
      ? <>Published {new Date(post.published_at).toLocaleString()}{post.remote_url && <> · <a href={post.remote_url} target="_blank" rel="noreferrer">Open</a></>}</>
      : post.approval_blocker || post.publish_blocker || "Approved. Ready to publish."}</p>
    {note && <p className="approval-state approval-ok">{note}</p>}
    {post.events.length > 0 && <ol className="approval-history">{post.events.map(e => <li key={e.id}><strong>{e.action}</strong> · {new Date(e.created_at).toLocaleString()} · {e.actor}{e.detail ? ` · ${e.detail}` : ""}</li>)}</ol>}
  </article>;
}

export default function SocialPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [topic, setTopic] = useState("");
  const [service, setService] = useState("ai_automation");
  const [language, setLanguage] = useState("de");
  const [media, setMedia] = useState("image");
  const [ai, setAi] = useState(false);
  const [chosen, setChosen] = useState<Platform[]>(["linkedin", "instagram", "facebook"]);
  const [device, setDevice] = useState<{ user_code: string; verification_url: string; device_code: string; interval: number } | null>(null);

  const load = useCallback(async () => {
    const response = await fetch("/api/social", { cache: "no-store" });
    if (response.ok) setData(await response.json());
  }, []);
  useEffect(() => {
    const connectedMessage = new URLSearchParams(window.location.search).get("connected");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- show the sign-in result once
    if (connectedMessage) { if (connectedMessage === "ok") setNote("Connected."); else setError(connectedMessage); }
    void load().catch(e => setError(String(e)));
  }, [load]);
  // Refresh while media is being made.
  useEffect(() => {
    if (!data?.posts.some(post => post.media.state === "rendering")) return;
    const timer = window.setTimeout(() => void load(), 5000);
    return () => window.clearTimeout(timer);
  }, [data, load]);
  useEffect(() => {
    if (!device) return;
    const timer = window.setInterval(async () => {
      try {
        const json = await call("/api/social/connect", { platform: "youtube", action: "poll", device_code: device.device_code });
        if (json.result === "pending") return;
        setDevice(null);
        if (json.result === "connected") setNote("YouTube connected."); else setError("The YouTube sign-in code expired. Start again.");
        await load();
      } catch (e) { setDevice(null); setError((e as Error).message); }
    }, Math.max(5, device.interval) * 1000);
    return () => window.clearInterval(timer);
  }, [device, load]);

  async function create() {
    setBusy(true); setError(""); setNote("");
    try {
      const json = await call("/api/social", { action: "create", topic, service, language, media, ai, platforms: chosen });
      setNote(`${json.created.length} drafts created. Review and approve each one; nothing is published until you click Publish.`);
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  async function connect(platform: Platform, action: "start" | "disconnect") {
    setError(""); setNote("");
    try {
      const json = await call("/api/social/connect", { platform, action });
      if (action === "disconnect") { await load(); return; }
      if (json.kind === "redirect") window.location.assign(json.url);
      else setDevice(json);
    } catch (e) { setError((e as Error).message); }
  }

  const batches = [...new Set((data?.posts || []).map(post => post.batch))];
  return <div className="shell">
    <WorkspaceSidebar />
    <main className="main">
      <header className="topbar compact-topbar"><div>
        <p className="eyebrow">INTRIGUE / SOCIAL</p>
        <h1>Social posts and videos</h1>
        <p className="subtitle">One idea becomes a post for each platform, with an image card or a short video. You approve and publish every post yourself.</p>
      </div><span className="mode-label">APPROVAL BEFORE EVERY POST</span></header>
      {error && <div role="alert" className="error">{error}</div>}
      {note && <div role="status" className="proposal-success">{note}</div>}

      <section className="opp-run">
        <div>
          <h2>New posts</h2>
          <p className="muted">Write the idea in your own words, or leave it empty to use the service&apos;s standard angle.</p>
        </div>
        <div style={{ display: "grid", gap: 10, gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", width: "100%" }}>
          <label style={{ gridColumn: "1 / -1" }}>Idea or headline
            <input style={inputStyle} maxLength={300} value={topic} placeholder="e.g. Wie viele Anrufe verpasst Ihre Werkstatt pro Woche?" onChange={e => setTopic(e.target.value)} />
          </label>
          <label>Service<select style={inputStyle} value={service} onChange={e => setService(e.target.value)}>
            {SERVICES.map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
          <label>Language<select style={inputStyle} value={language} onChange={e => setLanguage(e.target.value)}>
            <option value="de">German</option><option value="en">English</option></select></label>
          <label>Media<select style={inputStyle} value={media} onChange={e => setMedia(e.target.value)}>
            <option value="image">Image card</option><option value="video">Short video</option><option value="none">Text only</option></select></label>
          {data?.aiConfigured && <label><input type="checkbox" checked={ai} onChange={e => setAi(e.target.checked)} /> AI wording</label>}
        </div>
        <div className="opp-run-controls" style={{ flexWrap: "wrap" }}>
          {(data?.platforms || []).map(p => <label key={p.platform} style={{ marginRight: 12 }}>
            <input type="checkbox" checked={chosen.includes(p.platform)}
              onChange={e => setChosen(e.target.checked ? [...chosen, p.platform] : chosen.filter(c => c !== p.platform))} /> {p.label}
          </label>)}
          <button type="button" className="button-gold" disabled={busy || !chosen.length} onClick={() => void create()}>{busy ? "Writing…" : "Create drafts"}</button>
        </div>
        <small className="muted">YouTube and TikTok always get the video; LinkedIn gets the image if you choose a video. Videos take one to three minutes to make.</small>
      </section>

      <section className="opp-run">
        <div><h2>Accounts</h2><p className="muted">Each platform stays off until you connect it. You sign in on the platform&apos;s own page; Lead Hunter never sees your password.</p></div>
        {device && <p>Open <a href={device.verification_url} target="_blank" rel="noreferrer">{device.verification_url}</a> and enter <strong style={{ fontSize: 18, letterSpacing: 2 }}>{device.user_code}</strong>. This page updates when you are done.</p>}
        <ol className="approval-history">{(data?.platforms || []).map(p => <li key={p.platform}>
          <strong>{p.label}</strong> · {!p.configured ? "not set up (see the README)" : p.connected ? `connected${p.account ? ` as ${p.account}` : ""}` : "not connected"}{" "}
          {p.configured && !p.connected && !["facebook", "instagram"].includes(p.platform) &&
            <button type="button" className="button-secondary" onClick={() => void connect(p.platform, "start")}>Connect</button>}
          {p.connected && !["facebook", "instagram"].includes(p.platform) &&
            <button type="button" className="button-secondary" onClick={() => void connect(p.platform, "disconnect")}>Disconnect</button>}
        </li>)}</ol>
      </section>

      {batches.map(batch => {
        const posts = (data?.posts || []).filter(post => post.batch === batch);
        return <section key={batch} className="opp-run" style={{ display: "block" }}>
          <h2>{posts[0].topic || "Standard angle"}</h2>
          <small className="muted">Created {new Date(posts[0].created_at).toLocaleString()}</small>
          {posts.map(post => <PostCard key={`${post.id}:${post.content_hash}:${post.status}`} post={post} onChange={load} setError={setError} />)}
        </section>;
      })}
    </main>
  </div>;
}
