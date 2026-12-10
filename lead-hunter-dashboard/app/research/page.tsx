"use client";

import { useEffect, useMemo, useState } from "react";
import WorkspaceSidebar from "../components/workspace-sidebar";
import { statusLabel, statusTone } from "../components/status-labels";

type Lead = Record<string, string>;
type EvidencePage = { url: string; excerpt: string };
type Result = {
  company: string; updated_at: string; evidence_status: string; pages_read: number;
  pages: EvidencePage[]; ai_status: string; source_url: string; source_quote: string;
  fit_hypothesis: string; observed: string; potential_opportunity: string;
  discovery_question: string; draft_for_manual_review: string;
};
type Payload = { leads: Lead[]; results: Record<string, Result>; aiConfigured: boolean };

function safeLink(raw: string): string | undefined {
  try { const url = new URL(raw); return ["https:", "http:"].includes(url.protocol) ? url.href : undefined; }
  catch { return undefined; }
}

export default function ResearchPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [leadId, setLeadId] = useState("");
  const [search, setSearch] = useState("");
  const [showOnly, setShowOnly] = useState("ALL");
  const [view, setView] = useState<"summary" | "evidence">("summary");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  async function refresh() {
    const response = await fetch("/api/research", { cache: "no-store" });
    const json = await response.json();
    if (!response.ok) throw new Error(json.error || "Failed to read research data");
    setData(json);
    setLeadId(previous => {
      if (previous && json.leads.some((lead: Lead) => lead.lead_number === previous)) return previous;
      const fromUrl = new URLSearchParams(window.location.search).get("lead");
      return json.leads.find((lead: Lead) => lead.lead_number === fromUrl)?.lead_number || json.leads[0]?.lead_number || "";
    });
  }
  useEffect(() => { void refresh().catch(err => setError(String(err))); }, []);
  const filtered = useMemo(() => (data?.leads || []).filter(lead => {
    const match = (lead.company || "").toLowerCase().includes(search.trim().toLowerCase());
    const status = data?.results[lead.lead_number]?.ai_status || lead.ai_status || "not_analyzed";
    return match && (showOnly === "ALL" || (showOnly === "NEEDS" ? ["not_analyzed", "insufficient_evidence", "source_quote_unverified", "evidence_only"].includes(status) : status === showOnly));
  }), [data, search, showOnly]);
  const selected = data?.leads.find(lead => lead.lead_number === leadId);
  const result = leadId ? data?.results[leadId] : undefined;

  async function run(ai: boolean) {
    if (!leadId) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/research", {
        method: "POST", headers: { "Content-Type": "application/json", "x-intrigue-local": "1" },
        body: JSON.stringify({ lead_number: leadId, ai }),
      });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Research failed");
      await refresh();
      setView(ai ? "summary" : "evidence");
      setMessage(ai ? "AI assessment saved for manual review." : "Website evidence saved.");
    } catch (err) { setError(err instanceof Error ? err.message : "Research failed"); }
    finally { setBusy(false); }
  }

  return <div className="shell">
    <WorkspaceSidebar />
    <main className="main research-main">
      <header className="topbar compact-topbar"><div><p className="eyebrow">INTRIGUE / EVIDENCE INTELLIGENCE</p>
        <h1>AI Research</h1><p className="subtitle">Collect website facts, verify citations and explore opportunities before proposing solutions.</p>
      </div><span className="mode-label">MANUAL REVIEW</span></header>
      {error && <div className="error" role="alert">{error}</div>}
      {message && <p className="research-success" role="status">{message}</p>}
      <section className="work-area research-work-area">
        <div className="leads-panel"><div className="queue-title"><h2>Research queue</h2><span className="queue-count">{filtered.length} shown</span></div>
          <p className="subtitle">{data?.leads.length ?? 0} leads available. Imported businesses appear after import.</p>
          <input className="research-search" aria-label="Search companies" placeholder="Search companies..."
            value={search} onChange={event => setSearch(event.target.value)} />
          <select className="research-filter" aria-label="Filter research queue" value={showOnly} onChange={event => setShowOnly(event.target.value)}>
            <option value="ALL">All prospects</option>
            <option value="NEEDS">Needs attention</option>
            <option value="ai_review_required">AI review required</option>
            <option value="evidence_only">Evidence collected</option>
          </select>
          <div className="lead-list">{filtered.map(lead => <button className={"lead-item " + (leadId === lead.lead_number ? "selected" : "")}
            type="button" key={lead.lead_number} onClick={() => { setLeadId(lead.lead_number); setView("summary"); setError(""); setMessage(""); }}>
              <span className="lead-name">{lead.company}</span>
              <span className="lead-meta">{lead.website || "No website listed"}</span>
              <span className={`status-pill status-${statusTone(data?.results[lead.lead_number]?.ai_status || lead.ai_status)}`}>{statusLabel(data?.results[lead.lead_number]?.ai_status || lead.ai_status)}</span>
            </button>)}</div>
        </div>
        <aside className="detail-panel research-detail-panel">
          {selected ? <>
            <p className="eyebrow">SELECTED BUSINESS</p><h2>{selected.company}</h2>
            <p className="muted">{selected.website || "No website listed"}</p>
            <div className="profile-actions"><a className="button-secondary" href={`/proposals?lead=${encodeURIComponent(leadId)}`}>Open proposal workspace →</a><a className="button-quiet" href={`/?lead=${encodeURIComponent(leadId)}`}>Prospect profile</a></div>
            <div className="research-buttons">
              <button type="button" disabled={busy || !selected.website} onClick={() => void run(false)}>
                {busy ? "Researching..." : "Collect website evidence"}
              </button>
              <button type="button" disabled={busy || !selected.website || !data?.aiConfigured} onClick={() => void run(true)}>
                {busy ? "Researching..." : "Analyze with AI"}
              </button>
            </div>
            {!data?.aiConfigured && <p className="muted research-ai-note">AI mode is optional. An OpenRouter key must be available to the running dashboard server; evidence-only research is free.</p>}
            {result ? <>
              <div className="drawer-tabs research-tabs" role="tablist" aria-label="Research results">
                <button type="button" role="tab" aria-selected={view === "summary"} className={view === "summary" ? "active" : ""} onClick={() => setView("summary")}>Assessment</button>
                <button type="button" role="tab" aria-selected={view === "evidence"} className={view === "evidence" ? "active" : ""} onClick={() => setView("evidence")}>Website evidence ({result.pages_read})</button>
              </div>
              {view === "summary" ? <>
              <div className="detail-line"><span>Evidence</span><strong>{result.evidence_status} ({result.pages_read} pages)</strong></div>
              <div className="detail-line"><span>AI status</span><strong>{statusLabel(result.ai_status)}</strong></div>
              {result.source_quote && <><h3>Verified source quotation</h3><blockquote>{result.source_quote}</blockquote>
                {safeLink(result.source_url) && <a className="source-link" href={safeLink(result.source_url)} target="_blank" rel="noopener noreferrer">Open source</a>}</>}
              {result.observed && <><h3>Observed</h3><p>{result.observed}</p></>}
              {result.potential_opportunity && <><h3>Potential opportunity</h3><p>{result.potential_opportunity}</p></>}
              {result.discovery_question && <><h3>Discovery question</h3><p>{result.discovery_question}</p></>}
              {result.draft_for_manual_review && <><h3>Draft for manual review</h3><div className="draft">{result.draft_for_manual_review}</div></>}
              </> : <><h3>Collected website pages</h3>
              {result.pages.length ? result.pages.map((page, index) => <details key={index} className="research-evidence">
                <summary>Page {index + 1}: {page.url}</summary>
                <p>{page.excerpt.slice(0, 1200)}</p>
                {safeLink(page.url) && <a href={safeLink(page.url)} target="_blank" rel="noopener noreferrer">View website</a>}
              </details>) : <p className="muted">No readable website pages. Research manually.</p>}
              </>}
            </> : <p className="muted">No new research run for this prospect. Previous AI findings, if any, remain in Lead Intelligence.</p>}
            <p className="disclaimer">Website claims and AI hypotheses require verification. Contact permission is not assessed. Nothing is sent automatically.</p>
          </> : <p className="muted">Select a business to start.</p>}
        </aside>
      </section>
    </main>
  </div>;
}
