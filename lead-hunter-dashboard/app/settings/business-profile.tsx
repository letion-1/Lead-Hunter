"use client";
// "My business": the AI reads your website and fills this in; you check it, pick the
// service to lead with, and save. Ranking and outreach drafts then follow it.
import { useEffect, useState } from "react";

type ServiceId = "ai_receptionist" | "ai_automation" | "ai_video_marketing" | "web_development" | "custom_app";
type Service = { id: ServiceId; offered: boolean; pitch_de: string; pitch_en: string; page_url: string };
type Profile = { website: string; name: string; summary: string; ideal_clients: string; tone: string; proof_points: string;
  focus_service: ServiceId | ""; only_service: ServiceId | ""; services: Service[]; analyzed_at: string; updated_at: string };

const LABELS: Record<ServiceId, string> = {
  ai_receptionist: "AI receptionist", ai_automation: "AI automation", ai_video_marketing: "AI video (generative video marketing)",
  web_development: "Websites", custom_app: "Custom apps",
};
const headers = { "Content-Type": "application/json", "x-intrigue-local": "1" };

export default function BusinessProfile() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [ai, setAi] = useState(false);
  const [canEdit, setCanEdit] = useState(false);
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [dirty, setDirty] = useState(false);

  useEffect(() => {
    fetch("/api/business", { cache: "no-store" }).then(r => r.json()).then(j => {
      if (j.error) throw new Error(j.error);
      setProfile(j.profile); setAi(j.aiConfigured); setCanEdit(j.canEdit);
    }).catch(e => setError((e as Error).message));
  }, []);

  const call = async (body: object, done: string, label: string) => {
    setBusy(label); setError(""); setNote("");
    try {
      const response = await fetch("/api/business", { method: "POST", headers, body: JSON.stringify(body) });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Something went wrong.");
      setProfile(json.profile); setNote(done); setDirty(label === "analyze");
    } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  };
  const set = (patch: Partial<Profile>) => { if (profile) { setProfile({ ...profile, ...patch }); setDirty(true); } };
  const setService = (id: ServiceId, patch: Partial<Service>) =>
    profile && set({ services: profile.services.map(s => s.id === id ? { ...s, ...patch } : s) });

  if (!profile) return <section className="opp-run"><h2>My business</h2>{error ? <p className="error">{error}</p> : <p className="muted">Loading…</p>}</section>;
  const ro = !canEdit;

  return <section className="opp-run">
    <h2>My business</h2>
    <p className="muted">Tell Lead Hunter what you sell. Prospects that fit your lead service are ranked first, and first emails pitch it in your own words. The AI reads your website to fill this in. Check it, change anything, then click Save.</p>
    {error && <div role="alert" className="error">{error}</div>}
    {note && <div role="status" className="proposal-success">{note}</div>}

    <div className="opp-run-controls">
      <input className="field-narrow" placeholder="https://intriguestudios.de" value={profile.website} disabled={ro}
        onChange={e => set({ website: e.target.value })} aria-label="Your website" />
      <button type="button" className="button-secondary" disabled={ro || !ai || !profile.website.trim() || Boolean(busy)}
        onClick={() => void call({ action: "analyze", website: profile.website }, "Here is what the AI found. Check it, then click Save.", "analyze")}>
        {busy === "analyze" ? "Reading your website… (up to a minute)" : "Analyze my website"}
      </button>
      {!ai && <small className="muted">Needs an OpenRouter key (OPENROUTER_API_KEY below). You can also fill it in by hand.</small>}
    </div>

    <div className="stack">
      <label>Business name<input value={profile.name} disabled={ro} onChange={e => set({ name: e.target.value })} /></label>
      <label>What you do<textarea rows={3} value={profile.summary} disabled={ro} onChange={e => set({ summary: e.target.value })} /></label>
      <label>Ideal clients<textarea rows={2} value={profile.ideal_clients} disabled={ro} onChange={e => set({ ideal_clients: e.target.value })} /></label>
      <label>Tone<input value={profile.tone} disabled={ro} onChange={e => set({ tone: e.target.value })} /></label>
      <label>Proof points (clients, results)<textarea rows={2} value={profile.proof_points} disabled={ro} onChange={e => set({ proof_points: e.target.value })} /></label>
    </div>

    <h3>Only pitch</h3>
    <p className="muted">Every first email and follow-up pitches only this service and links only its page, whatever else would fit the prospect. Each email still adapts the idea to the kind of business (for example listing films for realtors, client ad videos for agencies). Choose &quot;Any service that fits&quot; to let Lead Hunter pick again.</p>
    <div className="opp-run-controls">
      <select value={profile.only_service} disabled={ro} aria-label="Only pitch"
        onChange={e => set({ only_service: e.target.value as ServiceId | "" })}>
        {profile.services.map(s => <option key={s.id} value={s.id}>{LABELS[s.id]}</option>)}
        <option value="">Any service that fits (no lock)</option>
      </select>
      {profile.only_service && !profile.services.find(s => s.id === profile.only_service)?.page_url &&
        <small className="muted">Add the link to this service&apos;s page below so emails can show your examples.</small>}
    </div>

    <h3>Services</h3>
    <p className="muted">Pick the one to <strong>lead with</strong>. The sentence you write is used as the offer line in first emails (German and English). Add the link to each service&apos;s page on your website. Emails link only the page of the service you <strong>lead with</strong>, and your website address above goes in the signature.</p>
    <div className="stack">
      {profile.services.map(s => <div key={s.id} className={`sub-card${s.offered ? "" : " is-off"}`}>
        <div className="inline-row">
          <strong>{LABELS[s.id]}</strong>
          <label><input type="radio" name="focus" checked={profile.focus_service === s.id} disabled={ro || !s.offered}
            onChange={() => set({ focus_service: s.id })} /> Lead with this</label>
          <label><input type="checkbox" checked={s.offered} disabled={ro}
            onChange={e => set({ services: profile.services.map(x => x.id === s.id ? { ...x, offered: e.target.checked } : x),
              focus_service: !e.target.checked && profile.focus_service === s.id ? "" : profile.focus_service })} /> We offer this</label>
        </div>
        {s.offered && <div className="stack stack-tight">
          <input placeholder="Offer sentence in German (optional)" value={s.pitch_de} disabled={ro} onChange={e => setService(s.id, { pitch_de: e.target.value })} />
          <input placeholder="Offer sentence in English (optional)" value={s.pitch_en} disabled={ro} onChange={e => setService(s.id, { pitch_en: e.target.value })} />
          <input type="url" placeholder="Link to this service's page with examples, e.g. https://intriguestudios.de/ai-video" value={s.page_url || ""} disabled={ro}
            aria-label={`Page about ${LABELS[s.id]}`} onChange={e => setService(s.id, { page_url: e.target.value })} />
        </div>}
      </div>)}
      <label><input type="radio" name="focus" checked={!profile.focus_service} disabled={ro} onChange={() => set({ focus_service: "" })} /> No lead service: rank by overall fit</label>
    </div>

    {canEdit && <div className="opp-run-controls">
      <button type="button" disabled={!dirty || Boolean(busy)} onClick={() => void call({ action: "save", profile }, "Saved. Ranking and new drafts now follow this profile.", "save")}>
        {busy === "save" ? "Saving…" : "Save"}
      </button>
      {profile.updated_at && <small className="muted">Last saved {new Date(profile.updated_at).toLocaleString()}</small>}
    </div>}
  </section>;
}
