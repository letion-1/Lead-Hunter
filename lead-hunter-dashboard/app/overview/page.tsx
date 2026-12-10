"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import WorkspaceSidebar from "../components/workspace-sidebar";
import { useMode } from "../components/use-mode";
import { statusLabel } from "../components/status-labels";

type ProposalItem = { lead_number: string; company: string; eligible: boolean; stale: boolean; ai_status: string; draft: { updated_at: string } | null };
type ProposalsPayload = { records: ProposalItem[] };
type ResearchPayload = { leads: { lead_number: string; company: string }[]; results: Record<string, { ai_status: string }> ; aiConfigured: boolean };
type DiscoveryPayload = { job: { status: string; industry: string; city: string; found?: number; exported?: number } | null };

type OverviewData = { proposals: ProposalsPayload | null; research: ResearchPayload | null; discovery: DiscoveryPayload | null; errors: string[] };

export default function OverviewPage() {
  const [data, setData] = useState<OverviewData | null>(null);
  const mode = useMode();
  const [loading, setLoading] = useState(true);
  const refresh = useCallback(async () => {
    setLoading(true);
    const paths = ["/api/proposals", "/api/research", "/api/discovery"] as const;
    const results = await Promise.all(paths.map(async (endpoint) => {
      try {
        const response = await fetch(endpoint, { cache: "no-store" });
        if (!response.ok) throw new Error(`${endpoint}: HTTP ${response.status}`);
        return { value: await response.json(), error: "" };
      } catch (error) { return { value: null, error: error instanceof Error ? error.message : String(error) }; }
    }));
    setData({
      proposals: results[0].value as ProposalsPayload | null,
      research: results[1].value as ResearchPayload | null,
      discovery: results[2].value as DiscoveryPayload | null,
      errors: results.map(result => result.error).filter(Boolean),
    });
    setLoading(false);
  }, []);
  useEffect(() => { void refresh(); }, [refresh]);

  const records = data?.proposals?.records || [];
  const stats = useMemo(() => ({
    total: records.length,
    verified: records.filter(record => record.eligible).length,
    drafts: records.filter(record => record.draft).length,
    researchNeeded: records.filter(record => !record.eligible).length,
  }), [records]);
  const priorities = useMemo(() => {
    const saved = records.filter(row => row.draft).slice(0, 2).map(row => ({ key: row.lead_number, heading: row.company, label: "Review saved proposal", href: `/proposals?lead=${encodeURIComponent(row.lead_number)}` }));
    const ready = records.filter(row => row.eligible && !row.draft).slice(0, 2).map(row => ({ key: row.lead_number, heading: row.company, label: "Ready to draft", href: `/proposals?lead=${encodeURIComponent(row.lead_number)}` }));
    const research = records.filter(row => !row.eligible && !row.draft).slice(0, 3).map(row => ({ key: row.lead_number, heading: row.company, label: `Next: ${statusLabel(row.ai_status)}`, href: `/research?lead=${encodeURIComponent(row.lead_number)}` }));
    return [...saved, ...ready, ...research].slice(0, 5);
  }, [records]);

  return <div className="shell">
    <WorkspaceSidebar />
    <main className="main overview-main">
      <header className="topbar">
        <div><p className="eyebrow">INTRIGUE / MISSION CONTROL</p><h1>Overview<span className="title-period">.</span></h1><p className="subtitle">A clear view of your pipeline, from newly discovered leads to proposal drafts.</p></div>
        <div className="header-actions"><button className="button-secondary" type="button" onClick={() => void refresh()} disabled={loading}>{loading ? "Updating…" : "Refresh data"}</button><span className="mode-label">{mode === "hosted" ? "ONLINE" : "LOCAL"}</span></div>
      </header>
      {data?.errors.length ? <div className="error" role="alert">Some information could not be loaded: {data.errors.join(" · ")}. The other sections can still be used.</div> : null}
      <section className="metrics overview-metrics" aria-label="Pipeline statistics">
        <div className="metric"><span>Prospects in database</span><strong>{loading && !data ? "…" : data?.proposals ? stats.total : "—"}</strong><small>Across existing and imported leads</small></div>
        <div className="metric"><span>Evidence ready</span><strong>{loading && !data ? "…" : data?.proposals ? stats.verified : "—"}</strong><small>Verified for internal drafting</small></div>
        <div className="metric"><span>Draft proposals</span><strong>{loading && !data ? "…" : data?.proposals ? stats.drafts : "—"}</strong><small>Saved, not sent</small></div>
        <div className="metric"><span>Needs research</span><strong>{loading && !data ? "…" : data?.proposals ? stats.researchNeeded : "—"}</strong><small>Insufficient evidence for drafting</small></div>
      </section>
      <section className="overview-hero">
        <div><div className="hero-kicker">YOUR ACQUISITION WORKSPACE</div><h2>Find your next client.<br/><em>Start with evidence.</em></h2><p>Your next actions are below. Find prospects, verify website facts and prepare drafts for review. No messages are sent.</p><div className="hero-actions"><Link className="button-gold" href="/discovery">Start new discovery <span aria-hidden="true">↗</span></Link><Link className="button-ghost" href="/opportunities">Top opportunities <span aria-hidden="true">→</span></Link><Link className="button-ghost" href="/">Browse prospects <span aria-hidden="true">→</span></Link></div></div>
        <div className="overview-hero-note" aria-hidden="true"><strong>01</strong><span>Discover → Research → Propose</span></div>
      </section>
      <div className="overview-grid">
        <section className="overview-panel"><div className="section-head"><div><p className="eyebrow">WORKFLOW</p><h2>Acquisition workflow</h2></div><span className="section-meta">Manual workflow</span></div>
          <div className="process-list">
            <Link href="/discovery" className="process-step"><span className="process-num">01</span><span className="process-copy"><strong>Discover</strong><small>Find companies in a market</small></span><span className="process-state">ACTIVE</span><span className="process-arrow">↗</span></Link>
            <Link href="/discovery/import" className="process-step"><span className="process-num">02</span><span className="process-copy"><strong>Import</strong><small>Review new leads and duplicates</small></span><span className="process-state">ACTIVE</span><span className="process-arrow">↗</span></Link>
            <Link href="/research" className="process-step"><span className="process-num">03</span><span className="process-copy"><strong>Research & rank</strong><small>Website signals, service fit and a ranked shortlist</small></span><span className="process-state">ACTIVE</span><span className="process-arrow">↗</span></Link>
            <Link href="/proposals" className="process-step"><span className="process-num">04</span><span className="process-copy"><strong>Prepare proposal</strong><small>Save an editable internal draft</small></span><span className="process-state">ACTIVE</span><span className="process-arrow">↗</span></Link>
            <Link href="/proposals" className="process-step"><span className="process-num">05</span><span className="process-copy"><strong>Approve for outreach</strong><small>Human approval of the exact proposal. Sending is not built yet</small></span><span className="process-state">ACTIVE</span><span className="process-arrow">↗</span></Link>
          </div>
        </section>
        <section className="overview-panel"><div className="section-head"><div><p className="eyebrow">NEXT ACTIONS</p><h2>Your work queue</h2></div><Link href="/" className="text-action">View all →</Link></div>
          {!data?.proposals ? <div className="empty">{loading ? "Loading current pipeline…" : "Proposal API is unavailable."}</div> : priorities.length ? <div className="priority-list">{priorities.map(row => <Link href={row.href} key={row.key} className="priority-item"><span className="priority-indicator"/><span><strong>{row.heading}</strong><small>{row.label}</small></span><span className="process-arrow">↗</span></Link>)}</div> : <div className="empty">No pending leads yet. Start a new discovery search.</div>}
          <div className="overview-footnote"><strong>Last discovery:</strong> {data?.discovery?.job ? `${data.discovery.job.industry} · ${data.discovery.job.city} · ${statusLabel(data.discovery.job.status)}` : "No run available"}</div>
        </section>
      </div>
      <div className="overview-safety"><span className="safety-dot"/><span><strong>Local prototype</strong> · Data remains on your computer. No automated contact or production authentication is enabled.</span></div>
    </main>
  </div>;
}
