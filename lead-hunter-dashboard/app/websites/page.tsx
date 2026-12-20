"use client";

// Websites service, Phase 1: find local businesses that need a new website, and rank them.
// Separate from AI video: nothing on this page writes or sends an email.
import { useEffect, useMemo, useState } from "react";
import WorkspaceSidebar from "../components/workspace-sidebar";

type Problem = { id: string; label: string; points: number };
type Need = {
  score: number | null; level: "high" | "medium" | "low" | "unknown"; kind: string; problems: Problem[]; summary: string;
  pay: { level: "likely" | "maybe" | "unsure"; reason: string }; next: "" | "research" | "speed";
};
type Speed = { method: "pagespeed" | "basic"; status: "ok" | "failed"; mobile_score: number | null; load_seconds: number | null; detail: string; checked_at: string };
type Lead = {
  lead_number: string; company: string; website: string; phone: string; email: string; category: string; address: string;
  google_maps: string; review_count: string; review_rating: string; contacted: boolean; need: Need; speed: Speed | null;
  demo: { slug: string; status: "DRAFT" | "APPROVED"; source: "ai" | "template"; views: number; last_viewed_at: string; updated_at: string } | null;
};
type SearchState = { industry: string; city: string; state: string; found: number; added: number; message: string };
type Hunt = { status: string; step: string; added: number; message: string; searches: SearchState[]; startedAt: string };
type Payload = {
  leads: Lead[]; speedKey: boolean; trades: { de: string[]; en: string[] }; hunt: Hunt | null; huntActive: boolean; otherHunt: boolean;
  research: { status: string; total: number; done: number } | null; worker: boolean; workerSeen: string;
  workspace: string; aiConfigured: boolean; photosConfigured: boolean;
};
type Tab = "high" | "medium" | "unknown" | "all";

const ENGLISH = /united states|usa|united kingdom|uk|england|canada|australia|ireland|new zealand|singapore|uae|emirates/i;
const COUNTRIES = ["Germany", "Austria", "Switzerland", "Netherlands", "United Kingdom", "Ireland", "United States", "Canada", "Australia", "United Arab Emirates", "Singapore"];
const PAY_LABEL = { likely: "Can likely pay", maybe: "Might pay", unsure: "Unsure" } as const;
const LEVEL_LABEL = { high: "Needs one badly", medium: "Could use a better one", low: "Site looks OK", unknown: "Not checked yet" } as const;
const SHOW_STEP = 60;

function safeLink(raw: string): string | undefined {
  try { const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); return ["https:", "http:"].includes(url.protocol) ? url.href : undefined; }
  catch { return undefined; }
}
function cityOf(address: string): string {
  const match = address.match(/\b\d{4,5}\s+([^,]+)/);
  if (match) return match[1].trim();
  const parts = address.split(",").map(p => p.trim()).filter(Boolean);
  return parts.length >= 2 ? parts[parts.length - 2].replace(/\b[A-Z]{2}\s*\d{5}(-\d{4})?\b/, "").replace(/\s+[A-Z0-9]{2,4}\s?[A-Z0-9]{3}$/, "").trim() : "";
}
const post = async (body: object, url = "/api/websites") => {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-intrigue-local": "1" }, body: JSON.stringify(body) });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json.error || "Something went wrong.");
  return json;
};

export default function WebsitesPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<Tab>("high");
  const [hideContacted, setHideContacted] = useState(true);
  const [shown, setShown] = useState(SHOW_STEP);
  const [industry, setIndustry] = useState("");

  // Search form
  const [countries, setCountries] = useState<string[]>(["Germany"]);
  const [city, setCity] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const [perSearch, setPerSearch] = useState(20);
  const [emailOnly, setEmailOnly] = useState(false);
  const [starting, setStarting] = useState(false);

  // Speed checks run one business at a time from this page.
  const [speedQueue, setSpeedQueue] = useState<string[]>([]);
  const [speedDone, setSpeedDone] = useState(0);
  const [speedTotal, setSpeedTotal] = useState(0);

  // Demo websites: made one at a time (each takes 10 to 30 seconds).
  const [demoQueue, setDemoQueue] = useState<{ lead: string; note: string }[]>([]);
  const [demoDone, setDemoDone] = useState(0);
  const [demoTotal, setDemoTotal] = useState(0);
  const [demoCount, setDemoCount] = useState(5);
  const [noteFor, setNoteFor] = useState("");
  const [noteText, setNoteText] = useState("");
  const [copied, setCopied] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/websites", { cache: "no-store" })
      .then(async response => {
        const json = await response.json();
        if (!response.ok) throw new Error(json.error || "Could not load the Websites list.");
        if (active) { setData(json); setError(""); }
      })
      .catch(e => { if (active) setError(e instanceof Error ? e.message : String(e)); });
    return () => { active = false; };
  }, [tick]);

  const busy = Boolean(data?.huntActive || data?.research?.status === "running");
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => setTick(value => value + 1), 5000);
    return () => window.clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    if (!speedQueue.length) return;
    let cancelled = false;
    const [lead, ...rest] = speedQueue;
    post({ action: "speed", leads: [lead] })
      .then(() => "", e => e instanceof Error ? e.message : String(e))
      .then(failure => {
        if (cancelled) return;
        if (failure) setNote(failure);
        setSpeedDone(value => value + 1);
        // A refused key or a used-up daily limit stops the run instead of failing every business.
        setSpeedQueue(/key|limit/i.test(failure) ? [] : rest);
        if (!rest.length || rest.length % 3 === 0) setTick(value => value + 1);
      });
    return () => { cancelled = true; };
  }, [speedQueue]);

  useEffect(() => {
    if (!demoQueue.length) return;
    let cancelled = false;
    const [job, ...rest] = demoQueue;
    post({ action: "build", lead: job.lead, note: job.note }, "/api/websites/demos")
      .then(() => "", e => e instanceof Error ? e.message : String(e))
      .then(failure => {
        if (cancelled) return;
        if (failure) setNote(failure);
        setDemoDone(value => value + 1);
        setDemoQueue(rest);
        setTick(value => value + 1);
      });
    return () => { cancelled = true; };
  }, [demoQueue]);

  const english = ENGLISH.test(countries[0] || "");
  const several = countries.length > 1;
  const suggestions = data ? (english ? data.trades.en : data.trades.de) : [];
  const industries = useMemo(() => {
    const count = new Map<string, number>();
    for (const lead of data?.leads || []) if (lead.category) count.set(lead.category, (count.get(lead.category) || 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [data]);
  const leads = useMemo(() => (data?.leads || []).filter(lead => !(hideContacted && lead.contacted) && (!industry || lead.category === industry)),
    [data, hideContacted, industry]);
  const counts = useMemo(() => ({
    high: leads.filter(l => l.need.level === "high").length,
    medium: leads.filter(l => l.need.level === "medium").length,
    low: leads.filter(l => l.need.level === "low").length,
    unknown: leads.filter(l => l.need.level === "unknown").length,
  }), [leads]);
  const list = useMemo(() => tab === "all" ? leads : leads.filter(l => l.need.level === tab), [leads, tab]);
  const toResearch = useMemo(() => leads.filter(l => l.need.next === "research").map(l => l.lead_number), [leads]);
  const toSpeed = useMemo(() => leads.filter(l => l.need.next === "speed" && l.need.level !== "high").slice(0, 30).map(l => l.lead_number), [leads]);
  const speedRunning = speedQueue.length > 0;
  const demoRunning = demoQueue.length > 0;
  const building = demoQueue[0]?.lead || "";
  const demoCandidates = useMemo(() => leads.filter(l => l.need.level === "high" && !l.demo).map(l => l.lead_number), [leads]);
  const publicLink = (slug: string) => `${typeof window === "undefined" ? "" : window.location.origin}/s/${data?.workspace || "default"}/${slug}`;

  function toggleCountry(name: string) {
    setCountries(list => list.includes(name) ? (list.length > 1 ? list.filter(c => c !== name) : list) : list.length >= 4 ? list : [...list, name]);
  }
  function toggleTrade(trade: string) {
    setPicked(list => list.includes(trade) ? list.filter(t => t !== trade) : list.length >= 6 ? list : [...list, trade]);
  }
  async function startSearch() {
    const trades = [...picked, ...custom.split(",").map(t => t.trim()).filter(Boolean)].slice(0, 6);
    setStarting(true); setError(""); setNote("");
    try {
      await post({ action: "search", trades, city: several ? "" : city, countries, perSearch, emailOnly });
      setNote(data?.worker ? "Search started. Your PC worker runs it; this page updates by itself." : "Search started. This page updates by itself.");
      setTick(value => value + 1);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setStarting(false); }
  }
  async function checkWebsites() {
    setError(""); setNote("");
    try {
      const result = await post({ action: "research", leads: toResearch.slice(0, 200) });
      setNote(result.result === "queued" ? "Queued: it starts as soon as the current check finishes." : `Checking ${Math.min(200, toResearch.length)} websites. This page updates by itself.`);
      window.setTimeout(() => setTick(value => value + 1), 1500);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  function makeDemos(list: string[], note = "") {
    setNote(""); setDemoDone(0); setDemoTotal(list.length); setDemoQueue(list.map(lead => ({ lead, note })));
  }
  async function demoAction(lead: string, action: "approve" | "unpublish" | "delete") {
    setError(""); setNote("");
    try {
      await post({ action, lead }, "/api/websites/demos");
      if (action === "approve") setNote("Published. Copy the link to use it; nothing was sent to the business.");
      setTick(value => value + 1);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  async function copyLink(slug: string) {
    try { await navigator.clipboard.writeText(publicLink(slug)); setCopied(slug); window.setTimeout(() => setCopied(""), 2000); }
    catch { setNote(publicLink(slug)); }
  }
  function checkSpeed(leadsToCheck: string[]) {
    setNote(""); setSpeedDone(0); setSpeedTotal(leadsToCheck.length); setSpeedQueue(leadsToCheck);
  }

  const hunt = data?.hunt;
  return <div className="shell">
    <WorkspaceSidebar />
    <main className="main opportunities-main">
      <header className="topbar compact-topbar"><div>
        <p className="eyebrow">New service</p>
        <h1>Websites</h1>
        <p className="subtitle">Local businesses with no website, only a Facebook page, or an old or slow one, ranked by how much they need a new one. Separate from your AI video outreach: nothing here writes or sends an email.</p>
      </div><span className="mode-label">Finding only</span></header>

      <section className="compact-metrics">
        <button type="button" className={`metric-button${tab === "high" ? " active" : ""}`} onClick={() => setTab("high")}><strong>{data ? counts.high : "…"}</strong><span>Need one badly</span></button>
        <button type="button" className={`metric-button${tab === "medium" ? " active" : ""}`} onClick={() => setTab("medium")}><strong>{data ? counts.medium : "…"}</strong><span>Could use a better one</span></button>
        <button type="button" className={`metric-button${tab === "unknown" ? " active" : ""}`} onClick={() => setTab("unknown")}><strong>{data ? counts.unknown : "…"}</strong><span>Not checked yet</span></button>
        <button type="button" className={`metric-button${tab === "all" ? " active" : ""}`} onClick={() => setTab("all")}><strong>{data ? leads.length : "…"}</strong><span>All businesses</span></button>
      </section>
      {error && <div className="error" role="alert">{error}</div>}
      {note && <div className="notice" role="status">{note}</div>}

      <section className="opp-run">
        <div>
          <h2>Find businesses that need a website</h2>
          <p className="muted">Pick kinds of business, one or more countries, and cities (separate them with commas). Leave the city empty, or pick several countries, to search the biggest cities. Up to 6 searches run, mixing kinds and cities. Lead Hunter searches Google Maps, adds the ones not in your list yet, then checks their websites.</p>
        </div>
        {hunt && (data?.huntActive ? <div className="opp-progress" role="status">
          <strong>{hunt.step || "Working"}</strong>
          <span>{hunt.searches.map(s => `${s.industry}: ${s.state === "done" ? `${s.added} added` : s.state}`).join(" · ")}</span>
        </div> : <p className="muted" role="status">Last search: {hunt.message || hunt.status}</p>)}
        {data?.otherHunt && <p className="muted">A client search from the Ask box is running. You can start this one when it has finished.</p>}
        <div className="web-trades" role="group" aria-label="Kinds of business">
          {suggestions.map(trade => <button key={trade} type="button" className={`web-trade${picked.includes(trade) ? " active" : ""}`} aria-pressed={picked.includes(trade)} onClick={() => toggleTrade(trade)}>{trade}</button>)}
        </div>
        <div className="opp-run-controls">
          <label>Other kinds <input value={custom} onChange={e => setCustom(e.target.value)} placeholder={english ? "e.g. dog groomer, florist" : "z. B. Hundesalon, Florist"} maxLength={140}/></label>
        </div>
        <div className="web-trades" role="group" aria-label="Countries (pick up to 4)">
          <span className="muted web-group-label">Countries</span>
          {COUNTRIES.map(c => <button key={c} type="button" className={`web-trade${countries.includes(c) ? " active" : ""}`} aria-pressed={countries.includes(c)} onClick={() => toggleCountry(c)}>{c}</button>)}
        </div>
        <div className="opp-run-controls">
          {several ? <small className="muted">With several countries, Lead Hunter searches the biggest cities of each one, taking turns. The kinds of business you picked are searched in each country&apos;s own words (Friseur in Germany, hair salon in the UK).</small>
            : <label>Cities <input value={city} onChange={e => setCity(e.target.value)} placeholder={english ? "e.g. Manchester, Leeds (empty = biggest cities)" : "z. B. Düsseldorf, Köln (leer = größte Städte)"} maxLength={300}/></label>}
          <label>Per kind
            <select value={perSearch} onChange={e => setPerSearch(Number(e.target.value))}>
              {[10, 20, 30, 50].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="opp-check"><input type="checkbox" checked={emailOnly} onChange={e => setEmailOnly(e.target.checked)}/> Only businesses with an email</label>
          <button type="button" className="button-gold" disabled={starting || busy || (!picked.length && !custom.trim())} onClick={() => void startSearch()}>{starting ? "Starting…" : "Find businesses"}</button>
        </div>
        <small className="muted">Businesses without a website often have no email either, so they are kept: you can call or message them. Tick the box to keep only those with an email.</small>
      </section>

      <section className="opp-run">
        <div>
          <h2>Check their websites</h2>
          <p className="muted">Reads each website (a few pages, politely) to see if it works on phones, how old it is and whether it is secure. The phone speed check uses Google PageSpeed.</p>
        </div>
        {data?.research?.status === "running" && <div className="opp-progress" role="status">
          <strong>Checking websites: {data.research.done} of {data.research.total}</strong>
          <div className="opp-bar"><span style={{ width: `${data.research.total ? (100 * data.research.done) / data.research.total : 0}%` }}/></div>
        </div>}
        {speedRunning && <div className="opp-progress" role="status">
          <strong>Phone speed: {speedDone} of {speedTotal} checked</strong>
          <div className="opp-bar"><span style={{ width: `${speedTotal ? (100 * speedDone) / speedTotal : 0}%` }}/></div>
          <button type="button" className="button-quiet" onClick={() => setSpeedQueue([])}>Stop</button>
        </div>}
        <div className="opp-run-controls">
          <button type="button" className="button-gold" disabled={!toResearch.length || data?.research?.status === "running"} onClick={() => void checkWebsites()}>
            {toResearch.length ? `Check ${Math.min(200, toResearch.length)} websites` : "All websites checked"}
          </button>
          <button type="button" className="button-secondary" disabled={!toSpeed.length || speedRunning} onClick={() => checkSpeed(toSpeed)}>
            {toSpeed.length ? `Check phone speed (${toSpeed.length})` : "Phone speed checked"}
          </button>
        </div>
        {data && !data.speedKey && <details className="web-help">
          <summary>Phone speed check: add a free Google key for real phone results</summary>
          <p className="muted">Without a key, Lead Hunter only times how long the homepage takes to arrive. With a key, Google tests the site like a phone and says how many seconds it takes to show. The key is free (about 25,000 checks a day).</p>
          <ol>
            <li>Open <a href="https://console.cloud.google.com/apis/library/pagespeedonline.googleapis.com" target="_blank" rel="noreferrer">PageSpeed Insights API in Google Cloud</a> and sign in.</li>
            <li>If asked, create a project (any name), then press <b>Enable</b>.</li>
            <li>Go to <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">Credentials</a>, press <b>Create credentials</b>, then <b>API key</b>, and copy it.</li>
            <li>In Lead Hunter open <a href="/settings">Settings</a>, find <b>Google PageSpeed key</b>, paste it and save.</li>
          </ol>
        </details>}
      </section>

      <section className="opp-run">
        <div>
          <h2>Demo websites</h2>
          <p className="muted">Lead Hunter builds a one-page website for a business from its Google listing{data?.aiConfigured ? ", with AI writing the words" : ""}. You preview it, then publish it to get a link you can send. It stays private until you publish, and nothing is sent to the business.</p>
        </div>
        {demoRunning && <div className="opp-progress" role="status">
          <strong>Making demo {Math.min(demoDone + 1, demoTotal)} of {demoTotal}</strong>
          <div className="opp-bar"><span style={{ width: `${demoTotal ? (100 * demoDone) / demoTotal : 0}%` }}/></div>
          <button type="button" className="button-quiet" onClick={() => setDemoQueue([])}>Stop after this one</button>
        </div>}
        <div className="opp-run-controls">
          <label>Make demos for the top
            <select value={demoCount} onChange={e => setDemoCount(Number(e.target.value))}>
              {[1, 3, 5, 10, 20].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <button type="button" className="button-gold" disabled={demoRunning || !demoCandidates.length} onClick={() => makeDemos(demoCandidates.slice(0, demoCount))}>
            {demoCandidates.length ? `Make ${Math.min(demoCount, demoCandidates.length)} demo${Math.min(demoCount, demoCandidates.length) === 1 ? "" : "s"}` : "Every top business has a demo"}
          </button>
        </div>
        {data && (!data.aiConfigured || !data.photosConfigured) && <small className="muted">
          {!data.aiConfigured && "Without an OpenRouter key the words come from a template for the trade. "}
          {!data.photosConfigured && <>For photos, add a free <a href="https://www.pexels.com/api/" target="_blank" rel="noreferrer">Pexels API key</a> in <a href="/settings">Settings</a> (Pexels API key). Without it the demos use colour panels instead of photos.</>}
        </small>}
      </section>

      <div className="opp-filters" role="toolbar" aria-label="Filter">
        {(["high", "medium", "unknown", "all"] as Tab[]).map(value => <button key={value} type="button" className={tab === value ? "active" : ""} onClick={() => { setTab(value); setShown(SHOW_STEP); }}>
          {value === "all" ? "All" : LEVEL_LABEL[value]}
        </button>)}
        <label className="opp-check web-hide">Industry
          <select value={industry} onChange={e => { setIndustry(e.target.value); setShown(SHOW_STEP); }}>
            <option value="">All industries</option>
            {industries.map(([name, n]) => <option key={name} value={name}>{name} ({n})</option>)}
          </select>
        </label>
        <label className="opp-check web-hide"><input type="checkbox" checked={hideContacted} onChange={e => setHideContacted(e.target.checked)}/> Hide businesses you already emailed</label>
      </div>

      {!data ? <p className="empty">Loading…</p> : list.length === 0 ? <p className="empty">
        {tab === "high" ? "No business in this group yet. Find businesses above, or check the websites you already have." : "No business in this group."}
      </p> : <ol className="opp-list">
        {list.slice(0, shown).map((lead, index) => {
          const site = safeLink(lead.website);
          const maps = safeLink(lead.google_maps);
          const reviews = lead.review_count ? `${lead.review_count} reviews${lead.review_rating ? `, ${Number(lead.review_rating.replace(",", ".")).toFixed(1)}★` : ""}` : "";
          return <li key={lead.lead_number} className="opp-card">
            <div className="opp-rank">{index + 1}</div>
            <div className="opp-body">
              <div className="opp-head">
                <div>
                  <h3>{lead.company}{lead.contacted && <span className="opp-chip web-contacted">Emailed before</span>}</h3>
                  <p className="muted">{lead.category && <span className="opp-chip web-industry">{lead.category}</span>}{[cityOf(lead.address), reviews].filter(Boolean).join(" · ")}</p>
                </div>
                <div className={`opp-score web-score web-${lead.need.level}`} title="How much they need a new website, out of 100">
                  {lead.need.score === null ? <small>Not checked</small> : <><strong>{lead.need.score}</strong><small>/100</small></>}
                </div>
              </div>
              <div className="opp-service">
                <span className={`web-level web-${lead.need.level}`}>{LEVEL_LABEL[lead.need.level]}</span>
                {lead.need.problems.map(p => <span key={p.id} className="opp-chip web-problem">{p.label}</span>)}
              </div>
              <p className="opp-title">{lead.need.summary}</p>
              <p className="muted web-pay"><b className={`web-pay-${lead.need.pay.level}`}>{PAY_LABEL[lead.need.pay.level]}</b> · {lead.need.pay.reason}</p>
              {lead.speed && lead.speed.status === "failed" && <p className="muted">Speed check: {lead.speed.detail}</p>}
              <div className="web-demo">
                {building === lead.lead_number ? <span className="muted">Making the demo website…</span>
                  : !lead.demo ? <button type="button" className="button-secondary" disabled={demoRunning} onClick={() => makeDemos([lead.lead_number])}>Make demo website</button>
                  : <>
                    <span className={`web-level ${lead.demo.status === "APPROVED" ? "web-low" : "web-medium"}`}>{lead.demo.status === "APPROVED" ? "Demo published" : "Demo ready to check"}</span>
                    <a className="button-quiet" href={`/api/websites/demos?preview=${encodeURIComponent(lead.lead_number)}`} target="_blank" rel="noopener noreferrer">Preview</a>
                    {lead.demo.status === "APPROVED" ? <>
                      <button type="button" className="button-quiet" onClick={() => void copyLink(lead.demo!.slug)}>{copied === lead.demo.slug ? "Copied" : "Copy link"}</button>
                      <button type="button" className="button-quiet" onClick={() => void demoAction(lead.lead_number, "unpublish")}>Unpublish</button>
                      <span className="muted web-views">{lead.demo.views ? `Opened ${lead.demo.views} time${lead.demo.views === 1 ? "" : "s"}, last ${new Date(lead.demo.last_viewed_at).toLocaleString()}` : "Not opened yet"}</span>
                    </> : <button type="button" className="button-gold" onClick={() => void demoAction(lead.lead_number, "approve")}>Publish</button>}
                    <button type="button" className="button-quiet" disabled={demoRunning} onClick={() => { setNoteFor(noteFor === lead.lead_number ? "" : lead.lead_number); setNoteText(""); }}>Rebuild</button>
                    <button type="button" className="button-quiet" onClick={() => void demoAction(lead.lead_number, "delete")}>Delete demo</button>
                  </>}
                {noteFor === lead.lead_number && <div className="opp-run-controls web-note">
                  <label>What should change? <input value={noteText} onChange={e => setNoteText(e.target.value)} maxLength={400} placeholder={english ? "e.g. focus on wedding hair, friendlier tone" : "z. B. Fokus auf Brautfrisuren, lockerer Ton"}/></label>
                  <button type="button" className="button-secondary" onClick={() => { makeDemos([lead.lead_number], noteText); setNoteFor(""); }}>Rebuild demo</button>
                </div>}
                {lead.demo?.status === "APPROVED" && <code className="web-link">{publicLink(lead.demo.slug)}</code>}
              </div>
              <div className="opp-actions web-contact">
                {lead.phone && <a className="button-quiet" href={`tel:${lead.phone.replace(/[^\d+]/g, "")}`}>{lead.phone}</a>}
                {lead.email && <a className="button-quiet" href={`mailto:${lead.email}`}>{lead.email}</a>}
                {site && <a className="button-quiet" href={site} target="_blank" rel="noopener noreferrer">Open their site</a>}
                {maps && <a className="button-quiet" href={maps} target="_blank" rel="noopener noreferrer">Google Maps</a>}
                {lead.need.next === "speed" && <button type="button" className="button-quiet" disabled={speedRunning} onClick={() => checkSpeed([lead.lead_number])}>Check phone speed</button>}
              </div>
            </div>
          </li>;
        })}
      </ol>}
      {list.length > shown && <p className="empty"><button type="button" className="button-secondary" onClick={() => setShown(value => value + SHOW_STEP)}>Show more ({list.length - shown} left)</button></p>}
    </main>
  </div>;
}
