"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import PhoneFold from "../components/phone-fold";
import WorkspaceSidebar from "../components/workspace-sidebar";
import { statusLabel } from "../components/status-labels";

type Evidence = { signal: string; label: string; url: string; quote?: string; detail?: string };
type Opportunity = {
  id: number; service: string; fit: number; confidence: "high" | "medium" | "low"; title: string;
  hypothesis: string; insight_question: string; reasons: string[]; evidence: Evidence[]; source: string;
};
type Ranked = {
  rank: number; lead_number: string; company: string; website: string; category: string; address: string;
  review_count: string; review_rating: string; human_decision: string; has_proposal: boolean; score: number;
  breakdown: { fit: number; evidence: number; activity: number; reachability: number };
  reasons: string[]; top_service: string; research_status: string; scored_at: string; opportunities: Opportunity[];
};
type Job = { status: string; started_at: string; finished_at: string; total: number; done: number; current: string; errors: { company: string; error: string }[]; ai: boolean };
type Payload = {
  ranked: Ranked[]; coverage: { prospects: number; researched: number; unreadable: number; rejected: number };
  services: { id: string; en: string; summary: string }[]; job: Job | null; aiConfigured: boolean;
};

const BREAKDOWN: [keyof Ranked["breakdown"], string, number][] = [
  ["fit", "Service fit", 50], ["evidence", "Evidence", 20], ["activity", "Business activity", 20], ["reachability", "Reachability", 10],
];

function safeLink(raw: string): string | undefined {
  try { const url = new URL(raw); return ["https:", "http:"].includes(url.protocol) ? url.href : undefined; }
  catch { return undefined; }
}
function city(address: string): string {
  const match = address.match(/\b\d{5}\s+([^,]+)/);
  return match ? match[1].trim() : "";
}

export default function OpportunitiesPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [service, setService] = useState("ALL");
  const [open, setOpen] = useState<string>("");
  const [batchSize, setBatchSize] = useState(10);
  const [useAi, setUseAi] = useState(false);
  const [starting, setStarting] = useState(false);
  const [tick, setTick] = useState(0);

  useEffect(() => {
    let active = true;
    fetch("/api/opportunities?limit=30", { cache: "no-store" })
      .then(async response => {
        const json = await response.json();
        if (!response.ok) throw new Error(json.error || "Could not load opportunities");
        if (active) { setData(json); setError(""); }
      })
      .catch(e => { if (active) setError(e instanceof Error ? e.message : String(e)); });
    return () => { active = false; };
  }, [tick]);

  const running = data?.job?.status === "running";
  useEffect(() => {
    if (!running) return;
    const timer = window.setInterval(() => setTick(value => value + 1), 4000);
    return () => window.clearInterval(timer);
  }, [running]);

  const names = useMemo(() => Object.fromEntries((data?.services || []).map(s => [s.id, s.en])), [data]);
  const shown = useMemo(() => (data?.ranked || []).filter(row =>
    service === "ALL" || row.opportunities.some(o => o.service === service)), [data, service]);
  const unresearched = data ? data.coverage.prospects - data.coverage.researched : 0;

  // Phase 4: write first-email drafts for the best-ranked prospects that have none yet.
  const [draftCount, setDraftCount] = useState(10);
  const [drafting, setDrafting] = useState(false);
  const [draftNote, setDraftNote] = useState("");
  async function writeDrafts() {
    setDrafting(true); setError(""); setDraftNote("");
    try {
      const response = await fetch("/api/outreach", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-intrigue-local": "1" },
        body: JSON.stringify({ limit: draftCount, ai: useAi }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Could not write drafts");
      setDraftNote(`${json.created.length} draft${json.created.length === 1 ? "" : "s"} written` +
        (json.skipped.length ? `, ${json.skipped.length} skipped for lack of verified evidence` : "") +
        ". Review them in Outreach. Nothing was sent.");
      setTick(value => value + 1);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not write drafts"); }
    finally { setDrafting(false); }
  }

  async function startRun() {
    setStarting(true); setError("");
    try {
      const response = await fetch("/api/opportunities", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-intrigue-local": "1" },
        body: JSON.stringify({ limit: batchSize, ai: useAi }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Could not start research");
      window.setTimeout(() => setTick(value => value + 1), 1500);
    } catch (e) { setError(e instanceof Error ? e.message : "Could not start research"); }
    finally { setStarting(false); }
  }

  return <div className="shell">
    <WorkspaceSidebar />
    <main className="main opportunities-main">
      <header className="topbar compact-topbar"><div>
        <p className="eyebrow">Find</p>
        <h1>Top opportunities</h1>
        <p className="subtitle">The strongest researched prospects, ranked, with the reasons and the website evidence behind each one.</p>
      </div><span className="mode-label">Research only</span></header>

      <section className="compact-metrics">
        <div><strong>{data?.coverage.prospects ?? "…"}</strong><span>Prospects</span></div>
        <div><strong>{data?.coverage.researched ?? "…"}</strong><span>Researched and scored</span></div>
        <div><strong>{data ? unresearched : "…"}</strong><span>Not researched yet{data?.coverage.unreadable ? ` (${data.coverage.unreadable} sites could not be read; retried later)` : ""}</span></div>
        <div><strong>{data?.ranked.length ?? "…"}</strong><span>Ranked below</span></div>
      </section>
      {error && <div className="error" role="alert">{error}</div>}

      <section className="opp-run">
        <div>
          <h2>Research more prospects</h2>
          <p className="muted">Reads up to six public pages per website, one site at a time, and respects robots.txt. Rejected prospects and prospects with a proposal draft are skipped.</p>
        </div>
        {running && data?.job ? <div className="opp-progress" role="status">
          <strong>Researching {Math.min(data.job.done + 1, data.job.total)} of {data.job.total}</strong>
          <span>{data.job.current}</span>
          <div className="opp-bar"><span style={{ width: `${data.job.total ? (100 * data.job.done) / data.job.total : 0}%` }}/></div>
        </div> : <div className="opp-run-controls">
          <label>Prospects
            <select value={batchSize} onChange={e => setBatchSize(Number(e.target.value))}>
              {[5, 10, 20, 30, 50, 100].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label className="opp-check"><input type="checkbox" checked={useAi} disabled={!data?.aiConfigured} onChange={e => setUseAi(e.target.checked)}/> AI review</label>
          <button type="button" className="button-gold" disabled={starting || !data || unresearched === 0} onClick={() => void startRun()}>{starting ? "Starting…" : "Start research"}</button>
        </div>}
        {!data?.aiConfigured && <small className="muted">AI review is off: add OPENROUTER_API_KEY to lead-hunter-dashboard/.env.local and restart the dashboard. Rule-based research works without it.</small>}
        {data?.job && !running && data.job.status !== "running" && <small className="muted">Last run {statusLabel(data.job.status).toLowerCase()} {data.job.finished_at ? new Date(data.job.finished_at).toLocaleString() : ""}: {data.job.done} researched{data.job.errors.length ? `, ${data.job.errors.length} failed (${data.job.errors.slice(0, 3).map(e => e.company).join(", ")})` : ""}.</small>}
      </section>

      <section className="opp-run">
        <div>
          <h2>Write first emails</h2>
          <p className="muted">Drafts a short, personal email for the highest-ranked prospects that don't have one yet. Each opens with verified evidence and asks one question. You read, edit and approve every draft; nothing is sent until you click Send on it.</p>
        </div>
        <div className="opp-run-controls">
          <label>Drafts
            <select value={draftCount} onChange={e => setDraftCount(Number(e.target.value))}>
              {[5, 10, 20, 30].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <button type="button" className="button-gold" disabled={drafting || !data?.ranked.length} onClick={() => void writeDrafts()}>{drafting ? "Writing…" : "Write drafts"}</button>
          <a className="button-secondary" href="/proposals">Open Outreach</a>
        </div>
        {draftNote && <small className="muted" role="status">{draftNote}</small>}
      </section>

      <div className="opp-filters" role="toolbar" aria-label="Filter by service">
        <button type="button" className={service === "ALL" ? "active" : ""} onClick={() => setService("ALL")}>All services</button>
        {(data?.services || []).map(s => <button type="button" key={s.id} className={service === s.id ? "active" : ""} onClick={() => setService(s.id)}>{s.en}</button>)}
      </div>

      {!data ? <p className="empty">Loading opportunities…</p> : shown.length === 0 ? <p className="empty">
        {data.coverage.researched ? "No researched prospect matches this service yet." : "No prospect has been researched yet. Start a research run above."}
      </p> : <ol className="opp-list">
        {shown.map(row => {
          const top = (service === "ALL" ? row.opportunities[0] : row.opportunities.find(o => o.service === service)) || null;
          const expanded = open === row.lead_number;
          const quoted = top?.evidence.find(e => e.quote);
          return <li key={row.lead_number} className="opp-card">
            <div className="opp-rank">{row.rank}</div>
            <div className="opp-body">
              <div className="opp-head">
                <div>
                  <h3>{row.company}</h3>
                  <p className="muted">{[row.category, city(row.address), row.review_count ? `${row.review_count} reviews${row.review_rating ? `, ${Number(row.review_rating).toFixed(1)}★` : ""}` : ""].filter(Boolean).join(" · ")}</p>
                </div>
                <div className="opp-score" title="Score out of 100"><strong>{row.score}</strong><small>/100</small></div>
              </div>
              {top ? <>
                <div className="opp-service">
                  <span className="opp-chip">{names[top.service] || top.service}</span>
                  <span className={`opp-confidence opp-${top.confidence}`}>{top.confidence} confidence</span>
                  {top.source !== "rules" && <span className="opp-chip opp-chip-ai">AI-verified</span>}
                  {row.opportunities.length > 1 && <span className="muted">+ {row.opportunities.filter(o => o !== top).map(o => names[o.service] || o.service).join(", ")}</span>}
                </div>
                <p className="opp-title">{top.title}</p>
                <ul className="opp-reasons">{top.reasons.slice(0, 3).map(reason => <li key={reason}>{reason}</li>)}</ul>
                {quoted && <blockquote className="opp-quote">“{quoted.quote}” {safeLink(quoted.url) && <a href={safeLink(quoted.url)} target="_blank" rel="noopener noreferrer">source</a>}</blockquote>}
                <p className="opp-question"><span>Insight question</span>{top.insight_question}</p>
              </> : <p className="muted">No clear opportunity found on the website.</p>}
              <div className="opp-actions">
                <button type="button" className="button-quiet" onClick={() => setOpen(expanded ? "" : row.lead_number)}>{expanded ? "Hide details" : "Why this score"}</button>
                <PhoneFold label="More" small>
                <Link className="button-secondary" href={`/research?lead=${encodeURIComponent(row.lead_number)}`}>Research</Link>
                <Link className="button-secondary" href={`/?lead=${encodeURIComponent(row.lead_number)}`}>Review</Link>
                </PhoneFold>
                <Link className="button-secondary" href={`/proposals?lead=${encodeURIComponent(row.lead_number)}`}>{row.has_proposal ? "Open proposal" : "Proposal"}</Link>
                <span className="muted opp-decision">{statusLabel(row.human_decision)}</span>
              </div>
              {expanded && <div className="opp-details">
                <div className="opp-breakdown">{BREAKDOWN.map(([key, label, max]) => <div key={key}>
                  <span>{label}</span><div className="opp-bar"><span style={{ width: `${(100 * row.breakdown[key]) / max}%` }}/></div><small>{row.breakdown[key]}/{max}</small>
                </div>)}</div>
                <ul className="opp-reasons">{row.reasons.map(reason => <li key={reason}>{reason}</li>)}</ul>
                {row.opportunities.map(o => <details key={o.id} className="research-evidence">
                  <summary>{names[o.service] || o.service}: fit {o.fit}/100 · {o.confidence}</summary>
                  <p>{o.hypothesis}</p>
                  <ul className="opp-evidence">{o.evidence.map((e, i) => <li key={i}>
                    <strong>{e.label}</strong>{e.quote ? <>: “{e.quote}”</> : e.detail ? <>: {e.detail}</> : null}
                    {safeLink(e.url) && <> · <a href={safeLink(e.url)} target="_blank" rel="noopener noreferrer">page</a></>}
                  </li>)}</ul>
                </details>)}
                <small className="muted">Scored {new Date(row.scored_at).toLocaleString()}. Signals and AI findings are hypotheses to check, not facts about the business.</small>
              </div>}
            </div>
          </li>;
        })}
      </ol>}
      <p className="disclaimer">Research only. Nothing on this page contacts a business.</p>
    </main>
  </div>;
}
