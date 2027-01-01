"use client";

import { useCallback, useEffect, useState } from "react";
import { usePolling } from "../components/use-polling";
import WorkspaceSidebar from "../components/workspace-sidebar";
import AiSearchPlanner from "./ai-search-planner"; // INTRIGUE_AI_SEARCH_ROUTER_V1
import AskBox from "../components/ask-box";

type Job = {
  id: string;
  status: "running" | "completed" | "failed";
  industry: string;
  city: string;
  country: string;
  target: number;
  collectEmails?: boolean;
  emailFound?: number;
  // INTRIGUE_DISCOVERY_OSM_FALLBACK_V1
  providerRequested?: "maps" | "osm" | "keyword" | "x";
  provider?: "google_maps" | "openstreetmap" | "licensed_keyword";
  startedAt: string;
  found?: number;
  exported?: number;
  message?: string;
  waiting?: string;
};
type Lead = { company: string; category: string; website: string; phone: string; address: string; email?: string; emails?: string; email_status?: string };

function safeUrl(value: string) {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export default function DiscoveryPage() {
  const [industry, setIndustry] = useState("luxury car repair");
  const [city, setCity] = useState("Düsseldorf");
  const [country, setCountry] = useState("Germany");
  const [target, setTarget] = useState(20);
  // INTRIGUE_DISCOVERY_EMAIL_V1
  const [collectEmails, setCollectEmails] = useState(true);
  // Where to look: business listings (Google Maps, OpenStreetMap) or public posts on X.
  const [source, setSource] = useState<"listings" | "x">("listings");
  const [provider, setProvider] = useState<"maps" | "osm" | "keyword">("osm");
  const [job, setJob] = useState<Job | null>(null);
  const [leads, setLeads] = useState<Lead[]>([]);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);
  // INTRIGUE_AUTO_QUERY_ROUTER_V11: force provider preflight before all discovery jobs.
  const [routingNotice, setRoutingNotice] = useState("");

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/discovery", { cache: "no-store" });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Status unavailable");
      setJob(result.job || null);
      setLeads(result.preview || []);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Cannot read discovery status");
    }
  }, []);

  // eslint-disable-next-line react-hooks/set-state-in-effect -- first load from the server
  useEffect(() => { void load(); }, [load]);
  // A finished search doesn't change any more, so only a running one is looked at again.
  usePolling(job?.status === "running", 5000, () => void load());

  async function cancel() {
    if (!window.confirm("Cancel this search? You can start a new one right away.")) return;
    setError("");
    try {
      const response = await fetch("/api/discovery", { method: "DELETE", headers: { "X-Intrigue-Local": "1" } });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not cancel the search");
      setJob(result.job || null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not cancel the search");
    }
  }

  async function start(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setStarting(true);
    setRoutingNotice("Analyzing search and checking discovery provider...");
    try {
      if (source === "x") {
        setRoutingNotice("Searching public posts on X (read-only)");
        const response = await fetch("/api/discovery", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Intrigue-Local": "1" },
          body: JSON.stringify({ industry, city, country, target, collectEmails, provider: "x" }),
        });
        const result = await response.json();
        if (!response.ok) throw new Error(result.error || "Could not start the X search");
        setJob(result.job);
        setLeads([]);
        return;
      }
      // INTRIGUE_AUTO_QUERY_ROUTER_V11: AI interpretation (rules fallback when OpenRouter is unavailable).
      // Important: the UI must not bypass the provider planner for manual source choices.
      const planning = await fetch("/api/discovery/plan", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Intrigue-Local": "1" },
        body: JSON.stringify({ industry, city, country }),
      });
      const planningResult = await planning.json();
      if (!planning.ok) throw new Error(planningResult.error || "Could not route this query.");
      const route = planningResult.plan as {
        provider: "maps" | "osm" | "keyword";
        providerReady: boolean;
        source: "ai" | "rules_fallback";
      };
      if (!["maps", "osm", "keyword"].includes(route.provider)) {
        throw new Error("The planner returned an unsupported provider. No search was launched.");
      }
      if (!route.providerReady) {
        throw new Error("This is a specialized business search, but the licensed keyword provider is not configured with storage/export rights. No Google Maps or unrelated OSM search was launched. Configure an eligible provider first.");
      }
      const selectedProvider = route.provider;
      setProvider(selectedProvider);
      setRoutingNotice(
        (route.source === "ai" ? "AI-routed" : "Rules-routed (AI unavailable)") +
        ": " + (selectedProvider === "maps" ? "Google Maps search" : selectedProvider === "osm" ? "OpenStreetMap broad category" : "Licensed keyword search")
      );
      const response = await fetch("/api/discovery", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Intrigue-Local": "1" },
        body: JSON.stringify({ industry, city, country, target, collectEmails, provider: selectedProvider }),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not start discovery");
      setJob(result.job);
      setLeads([]);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not start discovery");
      setRoutingNotice("");
    } finally {
      setStarting(false);
    }
  }

  return (
    <div className="shell">
      <WorkspaceSidebar />
      <main className="main">
        <header className="topbar"><div><p className="eyebrow">Find</p><h1>Discovery Centre</h1><p className="subtitle">Discover businesses by industry and location, then review before importing.</p></div><div className="mode-label">Discovery only</div></header>
        <AskBox compact />
        <section className="discovery-card">
          <h2>Or search one market yourself</h2>
          <p className="subtitle">One local search at a time. Results are saved separately from your existing prospects.</p>
          <AiSearchPlanner industry={industry} city={city} country={country}
            onUse={(nextIndustry, nextProvider) => { setIndustry(nextIndustry); setProvider(nextProvider); }} />
          {routingNotice && <p className="discovery-note" role="status">{routingNotice}</p>}
          <form onSubmit={start} className="discovery-form">
            <label>Industry or service<input value={industry} onChange={e => setIndustry(e.target.value)} required maxLength={70}/></label>
            <label>City<input value={city} onChange={e => setCity(e.target.value)} required maxLength={70}/></label>
            <label>Country<input value={country} onChange={e => setCountry(e.target.value)} required maxLength={70}/></label>
            <label>Target leads<select value={target} onChange={e => setTarget(Number(e.target.value))}>{[10, 20, 30, 50, 100].map(n => <option key={n} value={n}>{n}</option>)}</select></label>
            <label>Where to look<select value={source} onChange={e => setSource(e.target.value as "listings" | "x")}>
              <option value="listings">Business listings (Google Maps)</option>
              <option value="x">Posts on X about a need</option>
            </select></label>
            <div className="discovery-source-choice">
              <strong>{source === "x" ? "X search: read-only" : "Discovery source: chosen automatically"}</strong>
              <small>{source === "x"
                ? "Finds businesses whose public posts on X mention hiring, bookings, calls or a new website. Uses the official X API when X_BEARER_TOKEN is set (paid per post read, about $0.005 each), otherwise Brave search. Nothing is posted or sent."
                : "Google Maps is searched for any industry in any city or country. Without the Maps scraper, common categories fall back to OpenStreetMap and niches need the licensed keyword provider."}</small>
            </div>
            <label className="discovery-email-choice">
              <input type="checkbox" checked={collectEmails} onChange={event => setCollectEmails(event.target.checked)} disabled={starting || job?.status === "running"} />
              <span><strong>Find published business emails</strong><small>Check company websites during discovery. May make searches considerably slower; email addresses may not be available for every business.</small></span>
            </label>
            <button className="discovery-start" type="submit" disabled={starting || job?.status === "running"}>{starting ? "Starting..." : job?.status === "running" ? "Search in progress" : "Start discovery"}</button>
          </form>
          <p className="discovery-note">Target count is best effort: Google Maps may return fewer or more results. The exported list is capped at the chosen number. Published emails are collected only when selected. They are not delivery-verified and do not authorize marketing. No messages are sent.</p>
        </section>
        {error && <div className="error" role="alert">{error}</div>}
        <section className="discovery-card">
          <div className="discovery-heading"><div><h2>Latest discovery run</h2><p className="subtitle">Status refreshes automatically.</p></div>{job && <span className="discovery-state">{job.status.toUpperCase()}</span>}</div>
          {!job ? <p className="subtitle">No discovery run yet. Choose a market above.</p> : <>
            <p><strong>Search:</strong> {job.industry} in {job.city}, {job.country}</p>
            <p><strong>Started:</strong> {new Date(job.startedAt).toLocaleString()}</p>
            <p><strong>Website emails:</strong> {job.collectEmails ? "Included in this search" : "Not scanned in this search"}</p>
            <p><strong>Source:</strong> {job.provider === "licensed_keyword" ? "Licensed keyword candidates (manual review)" : job.provider === "openstreetmap" ? "OpenStreetMap (broad category match; ODbL)" : job.provider === "google_maps" ? "Google Maps" : job.provider === "x_api" ? "Posts on X (official API)" : job.provider === "x_brave" ? "Posts on X (Brave search; websites need checking)" : job.providerRequested === "osm" ? "OpenStreetMap category search" : "Google Maps / pending"}</p>
            {job.status === "completed" && job.message && <p className="discovery-note">{job.message}</p>}
            {job.status === "running" && <p className="discovery-wait">{job.waiting || "Scraper running. This can take several minutes (up to 90 with website emails). You can leave this page open."}</p>}
            {job.status === "running" && <button type="button" className="discovery-download" onClick={() => void cancel()}>Cancel search</button>}
            {job.status === "failed" && <p className="error">{job.message || "Run failed"}{job.message === "Search cancelled." ? "" : " See the job's scraper.log inside lead_data/discovery_jobs if this keeps happening."}</p>}
            {job.status === "completed" && <><div className="discovery-results"><div><strong>{job.found ?? 0}</strong><span>Unique businesses found</span></div><div><strong>{job.exported ?? 0}</strong><span>Saved to export</span></div>{job.collectEmails && <div><strong>{job.emailFound ?? 0}</strong><span>Businesses with emails</span></div>}</div><a className="discovery-download" href="/api/discovery?download=1">Export results CSV</a><a className="discovery-download" style={{ marginLeft: 12 }} href="/discovery/import">Review &amp; Import Leads</a></>}
          </>}
        </section>
        {job?.status === "completed" && <section className="discovery-card"><h2>Preview: first {leads.length} records</h2><div className="discovery-table-scroll"><table className="discovery-table"><thead><tr><th>Business</th><th>Category</th><th>Website</th><th>Published email</th><th>Phone</th></tr></thead><tbody>{leads.map((lead, index) => <tr key={`${lead.company}-${index}`}><td>{lead.company}</td><td>{lead.category}</td><td>{safeUrl(lead.website) ? <a href={safeUrl(lead.website)!} target="_blank" rel="noreferrer">Open website</a> : "Not listed"}</td><td>{lead.email ? <span className="discovery-email-value" title={lead.emails || lead.email}>{lead.email}{(lead.emails || "").split(";").filter(Boolean).length > 1 && <small> +{(lead.emails || "").split(";").filter(Boolean).length - 1} more</small>}</span> : <span className="discovery-email-empty">{lead.email_status === "no_website" ? "No website" : lead.email_status === "scan_error" ? "Scan failed" : job.collectEmails ? "Not found" : "Not scanned"}</span>}</td><td>{lead.phone || "Not listed"}</td></tr>)}</tbody></table></div><p className="discovery-note">Exported CSV includes email, emails and email_status. The Import screen also displays discovered emails. Not imported into your existing review queue. Results require validation, data-use checks, and separate approval before any contact.</p></section>}
      </main>
    </div>
  );
}
