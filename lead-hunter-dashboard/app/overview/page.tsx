"use client";

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import WorkspaceSidebar from "../components/workspace-sidebar";
import { useMode } from "../components/use-mode";
import { statusLabel } from "../components/status-labels";
import { Icon, type IconName } from "../components/icons";
import AskBox from "../components/ask-box";

const FLOW: { href: string; title: string; body: string; icon: IconName }[] = [
  { href: "/discovery", title: "Discover", body: "Find businesses by industry and place", icon: "compass" },
  { href: "/research", title: "Research", body: "AI reads their websites for evidence", icon: "flask" },
  { href: "/opportunities", title: "Rank", body: "See who fits your service best", icon: "spark" },
  { href: "/proposals", title: "Reach out", body: "Write, approve and send one by one", icon: "paperplane" },
  { href: "/analytics", title: "Learn", body: "See what gets replies", icon: "chart" },
];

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
          <h1>Find your next client.<br/><em>Start with evidence.</em></h1>
          <p>Discover businesses, let AI check their websites, then write and approve each email yourself. Here is where you stand today.</p>
          <div className="hero-actions">
            <Link className="button-gold" href="/discovery">Start new discovery <Icon name="arrow" size={15}/></Link>
            <Link className="button-ghost" href="/opportunities">Top opportunities</Link>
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
        <div className="metric"><span>Prospects</span><strong>{value(stats.total)}</strong><small>In your database</small></div>
        <div className="metric"><span>Evidence ready</span><strong>{value(stats.verified)}</strong><small>Ready for a first email</small></div>
        <div className="metric"><span>Drafts</span><strong>{value(stats.drafts)}</strong><small>Saved, not sent</small></div>
        <div className="metric"><span>Needs research</span><strong>{value(stats.researchNeeded)}</strong><small>Not enough evidence yet</small></div>
      </section>
      <nav className="flow-steps" aria-label="How Lead Hunter works">
        {FLOW.map((step, i) => <Link key={step.href + step.title} href={step.href} className="flow-step">
          <span className="flow-step-icon"><Icon name={step.icon}/></span>
          <span className="flow-step-num">STEP {i + 1}</span>
          <strong>{step.title}</strong>
          <small>{step.body}</small>
        </Link>)}
      </nav>
      <div className="overview-grid">
        <section className="overview-panel"><div className="section-head"><div><p className="eyebrow">Next actions</p><h2>Your work queue</h2></div><Link href="/" className="text-action">All prospects →</Link></div>
          {!data?.proposals ? <div className="empty">{loading ? "Loading your pipeline…" : "Could not load the pipeline. Press Refresh to try again."}</div> : priorities.length ? <div className="priority-list">{priorities.map(row => <Link href={row.href} key={row.key} className="priority-item"><span className="priority-indicator"/><span><strong>{row.heading}</strong><small>{row.label}</small></span><span className="process-arrow">→</span></Link>)}</div> : <div className="empty">Nothing waiting. Start a new discovery search.</div>}
          <div className="overview-footnote"><strong>Last discovery:</strong> {data?.discovery?.job ? `${data.discovery.job.industry} · ${data.discovery.job.city} · ${statusLabel(data.discovery.job.status)}` : "None yet"}</div>
        </section>
        <section className="overview-panel"><div className="section-head"><div><p className="eyebrow">Safe by design</p><h2>You stay in control</h2></div></div>
          <ul className="safety-list">
            <li><Icon name="shield"/><span><strong>Nothing goes out on its own.</strong> Every email and social post waits for your approval and your click on Send.</span></li>
            <li><Icon name="check"/><span><strong>Evidence first.</strong> Drafts quote what a business says on its own website, with the link.</span></li>
            <li><Icon name="check"/><span><strong>Do-not-contact list.</strong> Anyone who opts out is never emailed again.</span></li>
          </ul>
        </section>
      </div>
      <div className="overview-safety"><span className="safety-dot"/><span><strong>{mode === "hosted" ? "Online workspace" : "Local workspace"}</strong> · {mode === "hosted" ? "Your data is stored in your private Lead Hunter database." : "Data stays on this computer."} No automated contact is enabled.</span></div>
    </main>
  </div>;
}
