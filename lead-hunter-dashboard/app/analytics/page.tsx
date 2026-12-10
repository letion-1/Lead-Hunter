"use client";
// Analytics: the funnel, what gets replies, and who to contact next.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import WorkspaceSidebar from "../components/workspace-sidebar";

type Segment = { value: string; contacted: number; replied: number; interested: number; rate: number; smoothed: number; lift: number; enough: boolean };
type Report = {
  mode: "live" | "test"; min_sample: number; learning: boolean;
  totals: { contacted: number; replied: number; interested: number; opted_out: number; bounced: number; reply_rate: number };
  funnel: { stage: string; count: number }[];
  segments: Record<string, Segment[]>;
  lessons: { text: string; kind: "better" | "worse" }[];
  by_step: { label: string; replies: number }[];
  timing: { median_hours_to_reply: number | null; weekday: { day: string; sent: number; replied: number }[] };
  weekly: { week: string; sent: number; replied: number; interested: number }[];
  suggestions: { lead_number: string; company: string; chance: number; base: number; reasons: string[]; service: string }[];
  social: { platform: string; drafts: number; approved: number; published: number; failed: number }[];
};

const LABELS: Record<string, string> = {
  service: "Service offered", category: "Type of business", place: "Place", score_band: "Lead score",
  evidence: "Strongest evidence", language: "Language", source: "Where the lead came from",
};
const pct = (value: number) => `${Math.round(value * 100)}%`;

function Bar({ value, max, tone = "#c9a227" }: { value: number; max: number; tone?: string }) {
  return <span style={{ display: "inline-block", height: 8, borderRadius: 4, background: tone, width: `${max ? Math.max(2, (100 * value) / max) : 0}%`, minWidth: 2 }} />;
}

function csv(report: Report): string {
  const rows = [["dimension", "value", "contacted", "replied", "interested", "reply_rate", "adjusted_rate", "enough_data"]];
  for (const [dimension, list] of Object.entries(report.segments)) {
    for (const s of list) rows.push([dimension, s.value, String(s.contacted), String(s.replied), String(s.interested), s.rate.toFixed(3), s.smoothed.toFixed(3), String(s.enough)]);
  }
  return rows.map(row => row.map(cell => /[",\n]/.test(cell) ? `"${cell.replace(/"/g, '""')}"` : cell).join(",")).join("\n");
}

export default function AnalyticsPage() {
  const [data, setData] = useState<Report | null>(null);
  const [mode, setMode] = useState<"" | "live" | "test">("");
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    const response = await fetch(`/api/analytics${mode ? `?mode=${mode}` : ""}`, { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load analytics");
    setData(await response.json());
  }, [mode]);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load once and when the mode changes
    void load().catch(e => setError(String(e)));
  }, [load]);

  const maxFunnel = Math.max(1, ...(data?.funnel.map(f => f.count) || [1]));
  const download = () => {
    if (!data) return;
    const url = URL.createObjectURL(new Blob([csv(data)], { type: "text/csv" }));
    const a = document.createElement("a"); a.href = url; a.download = "lead-hunter-segments.csv"; a.click(); URL.revokeObjectURL(url);
  };

  return <div className="shell">
    <WorkspaceSidebar />
    <main className="main">
      <header className="topbar compact-topbar"><div>
        <p className="eyebrow">INTRIGUE / ANALYTICS</p>
        <h1>What converts</h1>
        <p className="subtitle">From found to interested, which leads and messages get replies, and who to contact next.</p>
      </div><span className="mode-label">{!data ? "READ ONLY" : data.mode === "test" ? "TEST SENDS ONLY" : "LIVE SENDS"}</span></header>
      {error && <div role="alert" className="error">{error}</div>}
      {data?.mode === "test" && <p className="proposal-success">No live emails yet, so these numbers come from test sends to your own address. They switch to live emails automatically after the first real send.</p>}

      <section className="compact-metrics">
        <div><strong>{data?.totals.contacted ?? "…"}</strong><span>Emailed</span></div>
        <div><strong>{data ? pct(data.totals.reply_rate) : "…"}</strong><span>Reply rate</span></div>
        <div><strong>{data?.totals.interested ?? "…"}</strong><span>Interested</span></div>
        <div><strong>{data?.totals.opted_out ?? "…"}</strong><span>Opted out</span></div>
        <div><strong>{data?.totals.bounced ?? "…"}</strong><span>Bounced</span></div>
        <div><strong>{data?.timing.median_hours_to_reply == null ? "–" : `${Math.round(data.timing.median_hours_to_reply)} h`}</strong><span>Typical time to reply</span></div>
      </section>

      <section className="opp-run" style={{ display: "block" }}>
        <h2>Funnel</h2>
        <table className="discovery-table"><tbody>{data?.funnel.map((f, i) => <tr key={f.stage}>
          <td style={{ width: 140 }}>{f.stage}</td><td style={{ width: 60 }}><strong>{f.count}</strong></td>
          <td><Bar value={f.count} max={maxFunnel} /></td>
          <td className="muted" style={{ width: 120 }}>{i > 0 && data.funnel[0].count ? `${pct(f.count / data.funnel[0].count)} of found` : ""}</td>
        </tr>)}</tbody></table>
      </section>

      <section className="opp-run" style={{ display: "block" }}>
        <h2>What we have learned</h2>
        <p className="muted">A lesson appears once a group has at least {data?.min_sample ?? 10} emailed leads and its reply rate is clearly above or below average. Until then the tables below show the raw numbers.</p>
        {data && (data.lessons.length
          ? <ul>{data.lessons.map(l => <li key={l.text} style={{ color: l.kind === "better" ? "#1d7a46" : "#9a3b2e" }}>{l.text}</li>)}</ul>
          : <p><strong>Not enough replies yet to draw lessons.</strong> Keep sending; this fills in as replies come back.</p>)}
      </section>

      <section className="opp-run" style={{ display: "block" }}>
        <h2>Contact next</h2>
        <p className="muted">Researched prospects you have not emailed, ranked by how leads like them have answered so far. With little data this is the normal score order.{data && !data.learning ? ` The expected chance appears after ${data.min_sample} emails.` : ""}</p>
        <table className="discovery-table"><thead><tr><th>Company</th><th>Score</th><th>Expected reply chance</th><th>Why</th></tr></thead><tbody>
          {data?.suggestions.map(s => <tr key={s.lead_number}>
            <td><Link href={`/?lead=${encodeURIComponent(s.lead_number)}`}>{s.company}</Link></td>
            <td>{s.base}</td><td>{data.learning && data.totals.replied ? pct(s.chance) : "–"}</td>
            <td className="muted">{s.reasons.join("; ") || "No pattern yet"}</td>
          </tr>)}
        </tbody></table>
      </section>

      <section className="opp-run" style={{ display: "block" }}>
        <h2>Reply rates by group <button type="button" className="button-secondary" onClick={download} style={{ marginLeft: 12 }}>Download CSV</button></h2>
        <p className="muted">&ldquo;Adjusted&rdquo; pulls small groups towards the average, so one lucky reply does not look like a trend. Greyed rows have too few emails to judge.</p>
        <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit, minmax(320px, 1fr))" }}>
          {data && Object.entries(data.segments).map(([dimension, list]) => <div key={dimension}>
            <h3>{LABELS[dimension] || dimension}</h3>
            <table className="discovery-table"><thead><tr><th></th><th>Emailed</th><th>Replied</th><th>Interested</th><th>Adjusted</th></tr></thead><tbody>
              {list.map(s => <tr key={s.value} style={{ opacity: s.enough ? 1 : 0.55 }}>
                <td>{s.value}</td><td>{s.contacted}</td><td>{s.replied}</td><td>{s.interested}</td><td>{pct(s.smoothed)}</td>
              </tr>)}
              {!list.length && <tr><td colSpan={5} className="muted">No emails yet</td></tr>}
            </tbody></table>
          </div>)}
        </div>
      </section>

      <section className="opp-run" style={{ display: "block" }}>
        <h2>Timing and follow-ups</h2>
        <div style={{ display: "grid", gap: 16, gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))" }}>
          <table className="discovery-table"><thead><tr><th>Reply came after</th><th>Replies</th></tr></thead><tbody>
            {data?.by_step.map(s => <tr key={s.label}><td>{s.label}</td><td>{s.replies}</td></tr>)}</tbody></table>
          <table className="discovery-table"><thead><tr><th>Sent on</th><th>Emailed</th><th>Replied</th></tr></thead><tbody>
            {data?.timing.weekday.filter(d => d.sent).map(d => <tr key={d.day}><td>{d.day}</td><td>{d.sent}</td><td>{d.replied}</td></tr>)}</tbody></table>
          <table className="discovery-table"><thead><tr><th>Week of</th><th>Emailed</th><th>Replied</th><th>Interested</th></tr></thead><tbody>
            {data?.weekly.map(w => <tr key={w.week}><td>{w.week}</td><td>{w.sent}</td><td>{w.replied}</td><td>{w.interested}</td></tr>)}</tbody></table>
        </div>
      </section>

      <section className="opp-run" style={{ display: "block" }}>
        <h2>Social posts</h2>
        <p className="muted">Counts from Lead Hunter. Views and likes need each platform&apos;s analytics access, which is not connected.</p>
        <table className="discovery-table"><thead><tr><th>Platform</th><th>Drafts</th><th>Approved</th><th>Published</th><th>Failed attempts</th></tr></thead><tbody>
          {data?.social.map(s => <tr key={s.platform}><td>{s.platform}</td><td>{s.drafts}</td><td>{s.approved}</td><td>{s.published}</td><td>{s.failed}</td></tr>)}
          {data && !data.social.length && <tr><td colSpan={5} className="muted">No social posts yet</td></tr>}
        </tbody></table>
      </section>

      <p className="muted">Show numbers for:{" "}
        <select value={mode} onChange={e => setMode(e.target.value as "" | "live" | "test")}>
          <option value="">Automatic</option><option value="live">Live emails</option><option value="test">Test emails</option>
        </select></p>
    </main>
  </div>;
}
