"use client";
// Ads: from a website to a Meta campaign. The AI reads the site, looks at competitors'
// running ads, writes a campaign with three ads and three pictures each. You pick the
// pictures, edit, approve, create it in Meta (paused) and launch it yourself.
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import WorkspaceSidebar from "../components/workspace-sidebar";

type Cta = "LEARN_MORE" | "CONTACT_US" | "GET_QUOTE" | "SIGN_UP";
type Image = { file: string; prompt: string; selected: boolean; state: "making" | "ready" | "failed"; error: string; hash: string };
type Ad = { id: string; angle: string; primary_text: string; headline: string; description: string; cta: Cta; warning: string; images: Image[] };
type Plan = {
  patterns: string[]; name: string; objective: "OUTCOME_TRAFFIC" | "OUTCOME_AWARENESS"; link: string; countries: string[]; age_min: number; age_max: number;
  interests: string[]; daily_budget_eur: number; days: number; why: string; ads: Ad[];
};
type Example = { id: string; body: string; title: string; days: number; link: string };
type Competitor = { page_id: string; name: string; active_ads: number; longest_days: number; examples: Example[] };
type Campaign = {
  id: number; status: "BUILDING" | "FAILED" | "DRAFT" | "APPROVED" | "IN_META" | "LIVE" | "PAUSED"; step: string; website: string; brief: string; country: string;
  research: { offer: { name: string; offer: string; audience: string; usp: string } | null; competitors: Competitor[]; searched: string[]; note: string };
  plan: Plan | null; error: string; approved_by: string; approved_at: string; launched_at: string; created_at: string;
  content_hash: string; approval_blocker: string | null; meta_blocker: string | null; launch_blocker: string | null; manager_link: string;
  events: { id: number; action: string; actor: string; detail: string; created_at: string }[];
};
type Payload = {
  campaigns: Campaign[]; countries: Record<string, string>;
  setup: { ai: boolean; library: boolean; meta: boolean; gaps: string[]; image_model: string; max_budget: number; website: string; worker_jobs: number };
};

const CTA_LABEL: Record<Cta, string> = { LEARN_MORE: "Learn more", CONTACT_US: "Contact us", GET_QUOTE: "Get quote", SIGN_UP: "Sign up" };
const STATUS_LABEL: Record<Campaign["status"], string> = {
  BUILDING: "Being built", FAILED: "Could not be built", DRAFT: "Draft", APPROVED: "Approved", IN_META: "In Meta, paused", LIVE: "Running", PAUSED: "Paused",
};
const STEPS = ["Built", "Approved", "In Meta (paused)", "Running"];
const stepIndex = (status: Campaign["status"]) => ({ BUILDING: -1, FAILED: -1, DRAFT: 0, APPROVED: 1, IN_META: 2, PAUSED: 2, LIVE: 3 })[status];
const headers = { "Content-Type": "application/json", "x-intrigue-local": "1" };

async function call(body: object) {
  const response = await fetch("/api/ads", { method: "POST", headers, body: JSON.stringify(body) });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || "Request failed");
  return json;
}

function editable(plan: Plan) {
  return {
    name: plan.name, objective: plan.objective, link: plan.link, countries: plan.countries, age_min: plan.age_min, age_max: plan.age_max,
    interests: plan.interests, daily_budget_eur: plan.daily_budget_eur, days: plan.days,
    ads: plan.ads.map(ad => ({ id: ad.id, primary_text: ad.primary_text, headline: ad.headline, description: ad.description, cta: ad.cta,
      selected: ad.images.filter(i => i.selected).map(i => i.file) })),
  };
}
type Edits = ReturnType<typeof editable>;

function Research({ campaign }: { campaign: Campaign }) {
  const { offer, competitors, searched, note } = campaign.research;
  return <details className="approval-panel" open={campaign.status === "DRAFT"}>
    <summary><strong>What the AI found</strong> · {competitors.length} competitors running ads</summary>
    {offer && <p><strong>{offer.name || "The business"}</strong>: {offer.offer} <span className="muted">For: {offer.audience}</span></p>}
    {note && <p className="approval-state">{note}</p>}
    {searched.length > 0 && <small className="muted">Searched the Meta Ad Library in {campaign.country} for: {searched.join(", ")}</small>}
    {competitors.map(c => <div className="ads-competitor" key={c.page_id}>
      <strong>{c.name}</strong> · {c.active_ads} running ads · longest running {c.longest_days} days
      {c.examples.map(e => <blockquote key={e.id}>{e.title && <b>{e.title}<br/></b>}{e.body.slice(0, 280)}{e.body.length > 280 ? "…" : ""}
        <br/><small className="muted">Running {e.days} days · <a href={e.link} target="_blank" rel="noreferrer">See it in the Ad Library</a></small></blockquote>)}
    </div>)}
    {campaign.plan && campaign.plan.patterns.length > 0 && <>
      <h4>What works in these ads</h4>
      <ul>{campaign.plan.patterns.map(p => <li key={p}>{p}</li>)}</ul>
    </>}
  </details>;
}

function CampaignCard({ campaign, countries, maxBudget, onChange, setError }: {
  campaign: Campaign; countries: Record<string, string>; maxBudget: number; onChange: () => Promise<void>; setError: (e: string) => void;
}) {
  const plan = campaign.plan;
  const router = useRouter();
  const original = useMemo(() => plan ? editable(plan) : null, [plan]);
  const [edits, setEdits] = useState<Edits | null>(original);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  const dirty = JSON.stringify(edits) !== JSON.stringify(original);
  const canEdit = campaign.status === "DRAFT" || campaign.status === "APPROVED";
  const set = (patch: Partial<Edits>) => setEdits(e => e ? { ...e, ...patch } : e);
  const setAd = (id: string, patch: Partial<Edits["ads"][number]>) => setEdits(e => e ? { ...e, ads: e.ads.map(a => a.id === id ? { ...a, ...patch } : a) } : e);

  async function act(body: object, done = "") {
    setBusy(true); setError(""); setNote("");
    try { const json = await call({ id: campaign.id, ...body }); setNote(json.note || done); await onChange(); }
    catch (e) { setError((e as Error).message); await onChange(); }
    finally { setBusy(false); }
  }

  const step = stepIndex(campaign.status);
  const picked = edits ? edits.ads.reduce((n, a) => n + a.selected.length, 0) : 0;
  return <section className="opp-run">
    <div>
      <h2>{plan?.name || campaign.website} <span className="status-pill status-evidence_only">{STATUS_LABEL[campaign.status]}</span></h2>
      <small className="muted">{campaign.website} · {countries[campaign.country] || campaign.country} · started {new Date(campaign.created_at).toLocaleString()}</small>
      {step >= 0 && <ol className="ads-steps">{STEPS.map((s, n) => <li key={s} className={n <= step ? "ads-step-on" : ""}>{n <= step ? "✓ " : ""}{s}</li>)}</ol>}
    </div>
    {campaign.status === "BUILDING" && <p className="approval-state">{campaign.step || "Starting"}… This takes a few minutes (pictures take longest). This page updates by itself.</p>}
    {campaign.status === "FAILED" && <p role="alert" className="error">{campaign.error}</p>}

    {(campaign.research.offer || campaign.research.competitors.length > 0) && <Research campaign={campaign}/>}

    {plan && edits && <>
      <div className="approval-panel">
        <h3>Campaign</h3>
        {plan.why && <p className="muted">{plan.why}</p>}
        <div className="discovery-form">
          <label className="span-all">Name<input maxLength={80} value={edits.name} disabled={!canEdit} onChange={e => set({ name: e.target.value })}/></label>
          <label className="span-all">Ads link to<input value={edits.link} disabled={!canEdit} onChange={e => set({ link: e.target.value })}/></label>
          <label>Goal<select value={edits.objective} disabled={!canEdit} onChange={e => set({ objective: e.target.value as Plan["objective"] })}>
            <option value="OUTCOME_TRAFFIC">Visits to the website</option><option value="OUTCOME_AWARENESS">Reach many people</option></select></label>
          <label>Countries<select multiple value={edits.countries} disabled={!canEdit} style={{ minHeight: 90 }}
            onChange={e => set({ countries: [...e.target.selectedOptions].map(o => o.value) })}>
            {Object.entries(countries).map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
          <label>Age from<input type="number" min={18} max={65} value={edits.age_min} disabled={!canEdit} onChange={e => set({ age_min: Number(e.target.value) })}/></label>
          <label>Age to (65 = 65+)<input type="number" min={18} max={65} value={edits.age_max} disabled={!canEdit} onChange={e => set({ age_max: Number(e.target.value) })}/></label>
          <label className="span-all">Interests (comma between them)<input value={edits.interests.join(", ")} disabled={!canEdit}
            onChange={e => set({ interests: e.target.value.split(",").map(s => s.trimStart()) })}/></label>
          <label>Daily budget (€, at most {maxBudget})<input type="number" min={1} max={maxBudget} value={edits.daily_budget_eur} disabled={!canEdit}
            onChange={e => set({ daily_budget_eur: Number(e.target.value) })}/></label>
          <label>Days<input type="number" min={1} max={30} value={edits.days} disabled={!canEdit} onChange={e => set({ days: Number(e.target.value) })}/></label>
        </div>
        <p><strong>Total if it runs every day: €{(edits.daily_budget_eur * edits.days).toLocaleString()}</strong> <span className="muted">(€{edits.daily_budget_eur} a day for {edits.days} days)</span></p>
      </div>

      {plan.ads.map(ad => {
        const e = edits.ads.find(a => a.id === ad.id)!;
        const firstPicked = ad.images.find(i => e.selected.includes(i.file) && i.state === "ready");
        return <article className="approval-panel" key={ad.id}>
          <h3>Ad: {ad.angle || ad.headline}</h3>
          {ad.warning && <p className="ads-warning">{ad.warning}</p>}
          <div className="discovery-form">
            <label className="span-all">Main text<textarea style={{ minHeight: 110 }} maxLength={600} value={e.primary_text} disabled={!canEdit} onChange={ev => setAd(ad.id, { primary_text: ev.target.value })}/></label>
            <label>Headline<input maxLength={80} value={e.headline} disabled={!canEdit} onChange={ev => setAd(ad.id, { headline: ev.target.value })}/></label>
            <label>Description<input maxLength={90} value={e.description} disabled={!canEdit} onChange={ev => setAd(ad.id, { description: ev.target.value })}/></label>
            <label>Button<select value={e.cta} disabled={!canEdit} onChange={ev => setAd(ad.id, { cta: ev.target.value as Cta })}>
              {Object.entries(CTA_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></label>
          </div>
          <h4>Pictures <span className="muted">(click to choose; each chosen picture becomes its own ad, and Meta shows the best one more)</span></h4>
          <div className="ads-grid">{ad.images.map(image => {
            const on = e.selected.includes(image.file);
            if (image.state !== "ready") return <div key={image.file} className="ads-pic"><div className="ads-pic-empty">{image.state === "making" ? "Making this picture…" : `Could not be made: ${image.error}`}</div></div>;
            return <button type="button" key={image.file} className={`ads-pic${on ? " ads-pic-on" : ""}`} disabled={!canEdit} title={image.prompt}
              onClick={() => setAd(ad.id, { selected: on ? e.selected.filter(f => f !== image.file) : [...e.selected, image.file] })}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={`/api/ads/image?id=${campaign.id}&file=${encodeURIComponent(image.file)}`} alt={image.prompt.slice(0, 120)}/>
              <span className="ads-pic-tick">{on ? "✓ Chosen" : "Choose"}</span>
            </button>;
          })}</div>
          {canEdit && <button type="button" className="proposal-secondary" disabled={busy || ad.images.some(i => i.state === "making")}
            onClick={() => void act({ action: "pictures", ad: ad.id }, "Making 3 more pictures. They appear here in a minute or two.")}>Make 3 more pictures</button>}
          {ad.images.some(i => i.state === "ready") && <p><button type="button" className="proposal-secondary" disabled={busy} onClick={() => void (async () => {
            setBusy(true); setError("");
            try {
              const response = await fetch("/api/video", { method: "POST", headers, body: JSON.stringify({ action: "from_ad", campaign: campaign.id, ad: ad.id }) });
              const json = await response.json();
              if (!response.ok) throw new Error(json.error || "Request failed");
              router.push(`/studio#video-${json.project.id}`);
            } catch (e) { setError((e as Error).message); setBusy(false); }
          })()}>Make a video ad from this</button> <small className="muted">Opens the Video studio with the chosen pictures as the first frames. Nothing is made until you confirm a price.</small></p>}
          <h4>Preview</h4>
          <div className="ads-preview">
            <p>{e.primary_text}</p>
            {firstPicked
              // eslint-disable-next-line @next/next/no-img-element
              ? <img src={`/api/ads/image?id=${campaign.id}&file=${encodeURIComponent(firstPicked.file)}`} alt=""/>
              : <div className="ads-pic-empty">Choose a picture</div>}
            <footer><div><span>{(() => { try { return new URL(edits.link).hostname; } catch { return ""; } })()}</span><br/><b>{e.headline}</b>
              {e.description && <><br/><span>{e.description}</span></>}</div><em>{CTA_LABEL[e.cta]}</em></footer>
          </div>
        </article>;
      })}

      <div className="proposal-actions">
        {canEdit && <button type="button" className="proposal-secondary" disabled={busy || !dirty} onClick={() => void act({ action: "save", plan: edits }, "Saved.")}>Save changes</button>}
        {campaign.status === "DRAFT" && <button type="button" className="proposal-secondary" disabled={busy || dirty || Boolean(campaign.approval_blocker)} onClick={() => {
          if (window.confirm(`Approve this exact campaign: ${picked} ads, €${edits.daily_budget_eur} a day for ${edits.days} days (up to €${edits.daily_budget_eur * edits.days})?`)) {
            void act({ action: "approve", content_hash: campaign.content_hash, confirm: true });
          }
        }}>Approve</button>}
        {campaign.status === "APPROVED" && <>
          <button type="button" className="proposal-secondary" disabled={busy} onClick={() => void act({ action: "revoke" })}>Withdraw approval</button>
          <button type="button" className="proposal-primary" disabled={busy || dirty || Boolean(campaign.meta_blocker)} onClick={() => {
            if (window.confirm("Create this campaign in your Meta ad account now? Everything is created paused: nothing runs and nothing is spent until you click Launch.")) {
              void act({ action: "create", content_hash: campaign.content_hash, confirm: true });
            }
          }}>{busy ? "Sending to Meta…" : "Create in Meta (paused)"}</button>
        </>}
        {(campaign.status === "IN_META" || campaign.status === "PAUSED") && <button type="button" className="button-gold" disabled={busy || Boolean(campaign.launch_blocker)} onClick={() => {
          if (window.confirm(`Launch now? Meta will spend up to €${plan.daily_budget_eur} a day for ${plan.days} days (up to €${plan.daily_budget_eur * plan.days}) from your payment method.`)) {
            void act({ action: "launch", content_hash: campaign.content_hash, confirm: true });
          }
        }}>{busy ? "Launching…" : `Launch (€${plan.daily_budget_eur}/day)`}</button>}
        {campaign.status === "LIVE" && <button type="button" className="proposal-secondary" disabled={busy} onClick={() => void act({ action: "pause" })}>Pause</button>}
        {campaign.manager_link && <a className="proposal-secondary" href={campaign.manager_link} target="_blank" rel="noreferrer">Open in Ads Manager</a>}
      </div>
      <p className="approval-state">{dirty ? "Save your changes, then approve." : campaign.status === "DRAFT" ? campaign.approval_blocker || "Check everything, then approve."
        : campaign.status === "APPROVED" ? campaign.meta_blocker || `Approved by ${campaign.approved_by}. Ready to create in Meta (paused).`
          : campaign.status === "LIVE" ? `Running since ${new Date(campaign.launched_at).toLocaleString()}.` : campaign.launch_blocker || "In Meta and paused. Nothing is spent until you launch."}</p>
    </>}
    {note && <p className="approval-state approval-ok">{note}</p>}
    {["DRAFT", "APPROVED", "FAILED", "BUILDING"].includes(campaign.status) && <div><button type="button" className="proposal-secondary" disabled={busy}
      onClick={() => { if (window.confirm("Delete this campaign and its pictures?")) void act({ action: "delete" }); }}>Delete</button></div>}
    {campaign.events.length > 0 && <ol className="approval-history">{campaign.events.map(e => <li key={e.id}><strong>{e.action}</strong> · {new Date(e.created_at).toLocaleString()} · {e.actor}{e.detail ? ` · ${e.detail}` : ""}</li>)}</ol>}
  </section>;
}

export default function AdsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [website, setWebsite] = useState("");
  const [brief, setBrief] = useState("");
  const [country, setCountry] = useState("DE");
  const [language, setLanguage] = useState("de");

  const load = useCallback(async () => {
    const response = await fetch("/api/ads", { cache: "no-store" });
    if (response.ok) {
      const json = await response.json() as Payload;
      setData(json);
      setWebsite(current => current || json.setup.website || "");
    }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- first load from the server
  useEffect(() => { void load().catch(e => setError(String(e))); }, [load]);
  const working = data?.campaigns.some(c => c.status === "BUILDING" || c.plan?.ads.some(a => a.images.some(i => i.state === "making")));
  useEffect(() => {
    if (!working) return;
    const timer = window.setTimeout(() => void load(), 5000);
    return () => window.clearTimeout(timer);
  }, [data, working, load]);

  async function build() {
    setBusy(true); setError(""); setNote("");
    try {
      await call({ action: "build", website, brief, country, language });
      setNote("Building the campaign. It appears below and updates by itself; it takes a few minutes.");
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const setup = data?.setup;
  return <div className="shell">
    <WorkspaceSidebar/>
    <main className="main">
      <header className="topbar compact-topbar"><div>
        <p className="eyebrow">Win</p>
        <h1>Ads</h1>
        <p className="subtitle">The AI reads the website, studies the ads competitors keep running on Facebook and Instagram, and writes a campaign with pictures. You choose, approve and launch.</p>
      </div><span className="mode-label">Nothing runs until you launch</span></header>
      {error && <div role="alert" className="error">{error}</div>}
      {note && <div role="status" className="proposal-success">{note}</div>}

      {setup && <section className="opp-run">
        <div><h2>Connections</h2></div>
        <ol className="approval-history">
          <li><strong>AI (OpenRouter)</strong> · {setup.ai ? `ready, pictures with ${setup.image_model}` : "add the OpenRouter key in Settings > AI"}</li>
          <li><strong>Competitor ads (Meta Ad Library)</strong> · {setup.library ? "ready" : "add the Meta Ad Library token in Settings > Ads (campaigns still work without it)"}</li>
          <li><strong>Meta ad account</strong> · {setup.meta ? "Ready to create campaigns" : `add the ${setup.gaps.join(", ")} in Settings`}</li>
        </ol>
        {(!setup.meta || !setup.library) && <small className="muted">The step-by-step Meta setup is in the project files (meta-ads-setup-steps.md). <a href="/settings">Open Settings</a></small>}
      </section>}

      <section className="opp-run">
        <div><h2>New campaign</h2><p className="muted">Usually your own website. Say what to promote if the site offers several things.</p></div>
        <div className="discovery-form">
          <label className="span-all">Website<input value={website} placeholder="https://intriguestudios.de/ai" onChange={e => setWebsite(e.target.value)}/></label>
          <label className="span-all">What to promote (optional)<input maxLength={600} value={brief} placeholder="e.g. AI generated videos for real estate agents, before Christmas"
            onChange={e => setBrief(e.target.value)}/></label>
          <label>Country<select value={country} onChange={e => setCountry(e.target.value)}>
            {Object.entries(data?.countries || { DE: "Germany" }).map(([code, name]) => <option key={code} value={code}>{name}</option>)}</select></label>
          <label>Ad language<select value={language} onChange={e => setLanguage(e.target.value)}>
            <option value="de">German</option><option value="en">English</option></select></label>
        </div>
        <div className="opp-run-controls">
          <button type="button" className="button-gold" disabled={busy || !setup?.ai || !website.trim()} onClick={() => void build()}>{busy ? "Starting…" : "Build campaign"}</button>
        </div>
        <small className="muted">Makes 3 ads with 3 pictures each. Pictures cost a few cents each on OpenRouter. Online, your PC worker does the building, so keep it running.</small>
      </section>

      {(data?.campaigns || []).map(c => <CampaignCard key={`${c.id}:${c.content_hash}:${c.status}:${c.plan?.ads.map(a => a.images.length).join("")}`} campaign={c}
        countries={data?.countries || {}} maxBudget={setup?.max_budget || 50} onChange={load} setError={setError}/>)}
    </main>
  </div>;
}
