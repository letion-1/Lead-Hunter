"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import WorkspaceSidebar from "../components/workspace-sidebar";
import { useMode } from "../components/use-mode";
import { statusLabel } from "../components/status-labels";
import { Icon } from "../components/icons";
import AskBox from "../components/ask-box";

const noSubscribe = () => () => {};

function greetingFor(date: Date) {
  const h = date.getHours();
  return h < 5 ? "Working late" : h < 12 ? "Good morning" : h < 18 ? "Good afternoon" : "Good evening";
}

type ProposalItem = { lead_number: string; company: string; eligible: boolean; stale: boolean; ai_status: string; draft: { updated_at: string } | null };
type ProposalsPayload = { records: ProposalItem[] };
type ResearchPayload = { leads: { lead_number: string; company: string }[]; results: Record<string, { ai_status: string }> ; aiConfigured: boolean };
type DiscoveryPayload = { job: { status: string; industry: string; city: string; found?: number; exported?: number } | null };

type OverviewData = { proposals: ProposalsPayload | null; research: ResearchPayload | null; discovery: DiscoveryPayload | null; errors: string[] };

export default function OverviewPage() {
  const [data, setData] = useState<OverviewData | null>(null);
  const mode = useMode();
  const [loading, setLoading] = useState(true);
  const greeting = useSyncExternalStore(noSubscribe, () => greetingFor(new Date()), () => "Welcome back");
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

  const loaded = Boolean(data?.proposals);
  const next = !loaded ? null
    : stats.total === 0 ? { title: "Find your first prospects", body: "Pick an industry and a city. Lead Hunter finds matching businesses for you to review.", href: "/discovery", cta: "Start discovery" }
    : stats.drafts > 0 ? { title: `Review ${stats.drafts} saved ${stats.drafts === 1 ? "draft" : "drafts"}`, body: "Read each email, edit it if needed, then approve it. Nothing is sent until you click Send.", href: "/proposals", cta: "Open Outreach" }
    : stats.verified > 0 ? { title: `Write to ${stats.verified} ready ${stats.verified === 1 ? "prospect" : "prospects"}`, body: "These have enough evidence. Draft a first email and approve it when it reads right.", href: "/proposals", cta: "Open Outreach" }
    : { title: `Research ${stats.researchNeeded} ${stats.researchNeeded === 1 ? "prospect" : "prospects"}`, body: "Let AI read their websites and collect evidence before you write to anyone.", href: "/research", cta: "Open AI Research" };
  const value = (n: number) => loading && !data ? "…" : loaded ? n : "—";

  return <div className="shell">
    <WorkspaceSidebar />
    <main className="main overview-main">
      <section className="home-hero">
        <div>
          <p className="home-greeting">{greeting}</p>
          <h1>Find your next client.</h1>
          <p>Ask for clients below. Your leads are in Prospects, and you write and approve every email in Outreach.</p>
          <div className="hero-actions">
            <Link className="button-gold" href="/">Open Prospects <Icon name="arrow" size={15}/></Link>
            <Link className="button-ghost" href="/proposals">Outreach</Link>
            <button className="button-ghost" type="button" onClick={() => void refresh()} disabled={loading}>{loading ? "Updating…" : "Refresh"}</button>
          </div>
        </div>
        <div className="next-step" aria-live="polite">
          <span>Your next step</span>
          {next ? <><strong>{next.title}</strong><p>{next.body}</p><Link className="button-gold" href={next.href}>{next.cta} <Icon name="arrow" size={15}/></Link></>
            : <><strong>{loading ? "Checking your pipeline…" : "Pipeline unavailable"}</strong><p>{loading ? "One moment." : "Press Refresh to try again."}</p></>}
        </div>
      </section>
      <AskBox />
      {data?.errors.length ? <div className="error" role="alert">Some information could not be loaded: {data.errors.join(" · ")}. The other sections can still be used.</div> : null}
      <section className="metrics overview-metrics" aria-label="Pipeline statistics">
        <Link href="/" className="metric metric-link"><span>Prospects</span><strong>{value(stats.total)}</strong><small>All your leads →</small></Link>
        <Link href="/proposals" className="metric metric-link"><span>Ready to write</span><strong>{value(stats.verified)}</strong><small>Researched, ready for a first email →</small></Link>
        <Link href="/proposals" className="metric metric-link"><span>Drafts</span><strong>{value(stats.drafts)}</strong><small>Written, waiting for your approval →</small></Link>
        <Link href="/research" className="metric metric-link"><span>Not researched yet</span><strong>{value(stats.researchNeeded)}</strong><small>The AI has not read their website →</small></Link>
      </section>
      <div className="overview-grid overview-grid-single">
        <section className="overview-panel"><div className="section-head"><div><p className="eyebrow">Next actions</p><h2>Your work queue</h2></div><Link href="/" className="text-action">All prospects →</Link></div>
          {!data?.proposals ? <div className="empty">{loading ? "Loading your pipeline…" : "Could not load the pipeline. Press Refresh to try again."}</div> : priorities.length ? <div className="priority-list">{priorities.map(row => <Link href={row.href} key={row.key} className="priority-item"><span className="priority-indicator"/><span><strong>{row.heading}</strong><small>{row.label}</small></span><span className="process-arrow">→</span></Link>)}</div> : <div className="empty">Nothing waiting. Start a new discovery search.</div>}
        </section>
      </div>
      <div className="overview-safety"><span className="safety-dot"/><span><strong>{mode === "hosted" ? "Online workspace" : "Local workspace"}</strong> · {mode === "hosted" ? "Your data is stored in your private Lead Hunter database." : "Data stays on this computer."} Nothing is emailed or posted until you approve it and press Send.</span></div>
    </main>
  </div>;
}
