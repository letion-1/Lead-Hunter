"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import LeadReviewControls from "./lead-review-controls";
import WorkspaceSidebar from "./components/workspace-sidebar";
import { statusLabel, statusTone } from "./components/status-labels";

export type Lead = {
  lead_number: string;
  company: string;
  website: string;
  phone: string;
  source_url: string;
  source_quote: string;
  fit_hypothesis: string;
  confidence: string;
  potential_opportunity: string;
  discovery_question: string;
  proposal_draft: string;
  ai_status: string;
  review_status: string;
  possible_duplicate_of: string;
  human_decision: string;
  contact_permission: string;
  reviewer_notes?: string;
  category?: string;
  address?: string;
  discovery_job_id?: string;
  created_at?: string;
  contacted_at?: string;
  deal_stage?: string;
};

type Props = { leads: Lead[]; error: string };
type SortKey = "found" | "company" | "review" | "decision";
type Show = "ACTIVE" | "NEW" | "CONTACTED" | "REJECTED" | "EVERYTHING";
const LAST_VISIT = "lh_prospects_last_visit";
const VISIT_SINCE = "lh_prospects_new_since";

let cachedSince = "";
const noSubscribe = () => () => {};
/** The previous visit to Prospects (a day ago on the first visit). Read once per page load; records this visit. */
function readNewSince(): string {
  if (cachedSince) return cachedSince;
  const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
  try {
    let since = sessionStorage.getItem(VISIT_SINCE);
    if (!since) {
      since = localStorage.getItem(LAST_VISIT) || dayAgo;
      sessionStorage.setItem(VISIT_SINCE, since);
    }
    localStorage.setItem(LAST_VISIT, new Date().toISOString());
    cachedSince = since;
  } catch { cachedSince = dayAgo; }
  return cachedSince;
}
// INTRIGUE_DISCOVERY_EMAIL_V1
type Contact = { lead_number: string; company: string; email: string; source_url: string; contact_type: string; status: string; checked_at: string; notes: string };

// "Verified" here means: found on the company's own website, and the email's
// domain matches the website's domain. Mailbox delivery is not tested.
function isVerifiedEmail(contact: Contact): boolean {
  return Boolean(contact.email) && contact.status === "published_unverified";
}
function emailCheckNote(contact: Contact): string {
  if (contact.status === "external_domain_review") return "Different domain than the website";
  if (contact.status === "scraper_discovered") return "Found by Maps scan, source page not confirmed";
  return "Needs checking";
}


function safeUrl(value: string | undefined): string | undefined {
  try {
    const url = new URL(value || "");
    return url.protocol === "https:" || url.protocol === "http:" ? url.href : undefined;
  } catch { return undefined; }
}

// Match exact business website URLs only. Never auto-merge records or transfer approvals.
function siteIdentity(value: string | undefined): string | null {
  const candidate = safeUrl(value);
  if (!candidate) return null;
  const url = new URL(candidate);
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.replace(/\/+$/, "").toLowerCase();
  return `${host}${path}`;
}

const COUNTRIES = /^(germany|deutschland|austria|österreich|switzerland|schweiz|netherlands|nederland|belgium|belgien|france|united kingdom|uk|usa|united states)$/i;

// "Königsallee 1, 40212 Düsseldorf, Germany" -> "Düsseldorf".
export function cityOf(address: string | undefined): string {
  const text = (address || "").trim();
  if (!text) return "";
  const postal = text.match(/\b\d{4,5}\s+([^,\d]+?)\s*(?:,|$)/u);
  if (postal) return postal[1].trim();
  const parts = text.split(",").map(part => part.trim()).filter(part => part && !COUNTRIES.test(part));
  const last = parts.length >= 2 ? parts[parts.length - 1].replace(/^\d+\s*/, "") : "";
  return /\d/.test(last) ? "" : last;
}

/** Contacted (a real email went out, or it is on the sales pipeline). */
function isContacted(lead: Lead): boolean {
  return Boolean(lead.contacted_at || lead.deal_stage);
}

const dayLabel = (iso: string) => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
};

function mostCommon(values: string[]): string {
  const counts = new Map<string, number>();
  for (const value of values) if (value) counts.set(value, (counts.get(value) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] || "";
}

type Batch = { id: string; label: string; count: number; foundAt: string };

/** One entry per search that added leads: "11 Dec · Car dealer · Düsseldorf (18)". */
function searchBatches(leads: Lead[]): Batch[] {
  const groups = new Map<string, Lead[]>();
  for (const lead of leads) {
    const id = lead.discovery_job_id || "earlier";
    groups.set(id, [...(groups.get(id) || []), lead]);
  }
  return [...groups.entries()].map(([id, rows]) => {
    const foundAt = rows.map(row => row.created_at || "").sort()[0] || "";
    const what = [mostCommon(rows.map(row => row.category || "")), mostCommon(rows.map(row => cityOf(row.address)))].filter(Boolean).join(" · ");
    const label = id === "earlier" ? "Original list" : `${dayLabel(foundAt)}${what ? ` · ${what}` : ""}`;
    return { id, label, count: rows.length, foundAt };
  }).sort((a, b) => (a.id === "earlier" ? 1 : 0) - (b.id === "earlier" ? 1 : 0) || b.foundAt.localeCompare(a.foundAt));
}

function deriveNextStep(lead: Lead): { label: string; href: string } {
  const id = encodeURIComponent(lead.lead_number);
  if (lead.deal_stage === "won") return { label: "Won", href: "/replies" };
  if (lead.deal_stage === "lost") return { label: "Lost", href: "/replies" };
  if (isContacted(lead)) return { label: "In pipeline", href: "/replies" };
  if (lead.human_decision === "REJECTED") return { label: "Rejected", href: `/research?lead=${id}` };
  if (lead.review_status === "MANUAL_REVIEW") return { label: "Review assessment", href: `/research?lead=${id}` };
  if (lead.review_status === "VERIFY_EVIDENCE") return { label: "Verify source", href: `/research?lead=${id}` };
  return { label: "Collect evidence", href: `/research?lead=${id}` };
}

export default function Dashboard({ leads, error }: Props) {
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("ALL");
  const [sort, setSort] = useState<SortKey>("found");
  const [descending, setDescending] = useState(true);
  const [show, setShow] = useState<Show>("ACTIVE");
  const [batch, setBatch] = useState("ALL");
  const [city, setCity] = useState("ALL");
  const [industry, setIndustry] = useState("ALL");
  // Leads found after this moment count as new: the previous visit, kept for this whole browser session.
  const newSince = useSyncExternalStore(noSubscribe, readNewSince, () => "");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<"research" | "review" | "contacts">("research");
  const [contactRows, setContactRows] = useState<Contact[]>([]);
  const [contactLoading, setContactLoading] = useState(false);
  const [contactError, setContactError] = useState("");
  const [view, setView] = useState<"directory" | "verified">("directory");
  const [includeUnchecked, setIncludeUnchecked] = useState(false);
  const [copied, setCopied] = useState("");

  async function refreshContacts() {
    try {
      const response = await fetch("/api/contact-enrichment", { cache: "no-store" });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data: { contacts?: Contact[] } = await response.json();
      setContactRows(data.contacts || []);
    } catch (error) { setContactError(error instanceof Error ? error.message : String(error)); }
  }
  useEffect(() => { void refreshContacts(); }, []);
  const contactsForSelected = contactRows.filter(contact => contact.lead_number === selectedId);
  const publishedContacts = contactsForSelected.filter(contact => Boolean(contact.email));

  async function scanSelected() {
    if (!selectedId || contactLoading) return;
    setContactLoading(true);
    setContactError("");
    try {
      const response = await fetch("/api/contact-enrichment", {
        method: "POST", headers: { "Content-Type": "application/json", "x-intrigue-local": "1" },
        body: JSON.stringify({ lead_number: selectedId }),
      });
      const data: { error?: string } = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      await refreshContacts();
    } catch (error) { setContactError(error instanceof Error ? error.message : String(error)); }
    finally { setContactLoading(false); }
  }

  const isNew = (lead: Lead) => Boolean(newSince && lead.created_at && lead.created_at > newSince);

  const batches = useMemo(() => searchBatches(leads), [leads]);
  const cities = useMemo(() => [...new Set(leads.map(lead => cityOf(lead.address)).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [leads]);
  const industries = useMemo(() => [...new Set(leads.map(lead => (lead.category || "").trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [leads]);

  const deepLinkLoaded = useRef(false);

  useEffect(() => {
    if (deepLinkLoaded.current) return;
    deepLinkLoaded.current = true;
    const fromUrl = new URLSearchParams(window.location.search).get("lead");
    if (fromUrl && leads.some(lead => lead.lead_number === fromUrl)) setSelectedId(fromUrl);
    if (new URLSearchParams(window.location.search).get("view") === "verified") setView("verified");
  }, [leads]);
  useEffect(() => {
    if (!selectedId) return;
    function onKey(e: KeyboardEvent) { if (e.key === "Escape") setSelectedId(null); }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selectedId]);

  // Emails per prospect, deduplicated, verified ones first.
  const emailsByLead = useMemo(() => {
    const map = new Map<string, Contact[]>();
    for (const contact of contactRows) {
      if (!contact.email) continue;
      const list = map.get(contact.lead_number) || [];
      const existing = list.findIndex(row => row.email.toLowerCase() === contact.email.toLowerCase());
      if (existing === -1) list.push(contact);
      else if (!isVerifiedEmail(list[existing]) && isVerifiedEmail(contact)) list[existing] = contact;
      map.set(contact.lead_number, list);
    }
    for (const list of map.values()) list.sort((a, b) => Number(isVerifiedEmail(b)) - Number(isVerifiedEmail(a)) || Number(a.contact_type !== "generic") - Number(b.contact_type !== "generic"));
    return map;
  }, [contactRows]);
  const verifiedCount = (id: string) => (emailsByLead.get(id) || []).filter(isVerifiedEmail).length;

  const counts = useMemo(() => ({
    total: leads.length,
    fresh: leads.filter(l => isNew(l) && l.human_decision !== "REJECTED" && !isContacted(l)).length,
    contacted: leads.filter(isContacted).length,
    rejected: leads.filter(l => l.human_decision === "REJECTED").length,
    review: leads.filter(l => l.review_status === "MANUAL_REVIEW").length,
    verify: leads.filter(l => l.review_status === "VERIFY_EVIDENCE").length,
    research: leads.filter(l => l.review_status === "MORE_RESEARCH_NEEDED").length,
    verifiedEmails: leads.filter(l => (emailsByLead.get(l.lead_number) || []).some(isVerifiedEmail)).length,
    uncheckedEmails: leads.filter(l => {
      const list = emailsByLead.get(l.lead_number) || [];
      return list.length > 0 && !list.some(isVerifiedEmail);
    }).length,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [leads, emailsByLead, newSince]);

  // Worked leads (contacted or rejected) stay out of the way unless asked for.
  const shown = (lead: Lead) => show === "EVERYTHING" ? true
    : show === "CONTACTED" ? isContacted(lead)
    : show === "REJECTED" ? lead.human_decision === "REJECTED"
    : lead.human_decision !== "REJECTED" && !isContacted(lead) && (show !== "NEW" || isNew(lead));

  const filtered = useMemo(() => {
    const term = search.trim().toLocaleLowerCase();
    const rows = leads.filter(lead => {
      const searchable = [lead.company, lead.website, lead.potential_opportunity, lead.phone, ...(emailsByLead.get(lead.lead_number) || []).map(row => row.email)];
      const termMatch = searchable.some(value => (value || "").toLocaleLowerCase().includes(term));
      const filterMatch = filter === "ALL" ||
        (filter === "SHORTLIST" ? lead.human_decision === "SHORTLIST" : lead.review_status === filter);
      const placeMatch = (batch === "ALL" || (lead.discovery_job_id || "earlier") === batch)
        && (city === "ALL" || cityOf(lead.address) === city)
        && (industry === "ALL" || (lead.category || "").trim() === industry);
      return termMatch && filterMatch && placeMatch && shown(lead);
    });
    rows.sort((a, b) => {
      if (sort === "found") {
        const cmp = (a.created_at || "").localeCompare(b.created_at || "");
        return (descending ? -cmp : cmp) || a.company.localeCompare(b.company, undefined, { sensitivity: "base" });
      }
      const left = sort === "company" ? a.company : sort === "review" ? statusLabel(a.review_status) : statusLabel(a.human_decision || "PENDING");
      const right = sort === "company" ? b.company : sort === "review" ? statusLabel(b.review_status) : statusLabel(b.human_decision || "PENDING");
      const cmp = left.localeCompare(right, undefined, { sensitivity: "base" });
      return descending ? -cmp : cmp;
    });
    return rows;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leads, search, filter, sort, descending, emailsByLead, show, batch, city, industry, newSince]);
  const hiddenCount = show === "ACTIVE" ? counts.contacted + counts.rejected - leads.filter(l => isContacted(l) && l.human_decision === "REJECTED").length : 0;
  const narrowed = batch !== "ALL" || city !== "ALL" || industry !== "ALL" || filter !== "ALL" || search.trim() !== "" || show !== "ACTIVE";
  function clearFilters() { setBatch("ALL"); setCity("ALL"); setIndustry("ALL"); setFilter("ALL"); setSearch(""); setShow("ACTIVE"); }

  const emailRows = useMemo(() => filtered.flatMap(lead => {
    const list = (emailsByLead.get(lead.lead_number) || []).filter(row => includeUnchecked || isVerifiedEmail(row));
    return list.length ? [{ lead, emails: list }] : [];
  }), [filtered, emailsByLead, includeUnchecked]);

  function chooseView(next: "directory" | "verified") {
    setView(next);
    const url = new URL(window.location.href);
    if (next === "verified") url.searchParams.set("view", "verified"); else url.searchParams.delete("view");
    window.history.replaceState(null, "", url);
  }
  async function copyEmail(email: string) {
    try { await navigator.clipboard.writeText(email); setCopied(email); setTimeout(() => setCopied(current => current === email ? "" : current), 1600); }
    catch { setCopied(""); }
  }

  const selected = leads.find(l => l.lead_number === selectedId);
  const selectedWebsiteIdentity = siteIdentity(selected?.website);
  const websiteMatches = selected && selectedWebsiteIdentity
    ? leads.filter(other => other.lead_number !== selected.lead_number && siteIdentity(other.website) === selectedWebsiteIdentity)
    : [];

  function changeSort(key: SortKey) {
    if (sort === key) setDescending(value => !value);
    else { setSort(key); setDescending(key === "found"); }
  }
  function selectLead(id: string) { setSelectedId(id); setTab("research"); }

  return <div className="shell">
    <WorkspaceSidebar />
    <main className="main prospects-main">
      <header className="topbar compact-topbar">
        <div><p className="eyebrow">Win</p><h1>Prospects<span className="title-period">.</span></h1><p className="subtitle">Review business evidence, make decisions and move each prospect to its next step.</p></div>
        <a className="button-primary" href="/discovery">+ Discover businesses</a>
      </header>
      {error && <div className="error" role="alert">Prospect data could not be loaded completely: {error}</div>}
      <section className="compact-metrics" aria-label="Prospect status totals">
        <div><strong>{counts.total}</strong><span>All prospects</span></div>
        <button type="button" className={`metric-button${show === "NEW" ? " active" : ""}`} onClick={() => { setShow(show === "NEW" ? "ACTIVE" : "NEW"); chooseView("directory"); }} aria-pressed={show === "NEW"}>
          <strong>{counts.fresh}</strong><span>New since last visit {show === "NEW" ? "· showing" : "→"}</span>
        </button>
        <div><strong>{counts.review}</strong><span>Assessments to review</span></div>
        <div><strong>{counts.verify}</strong><span>Quotes to verify</span></div>
        <div><strong>{counts.research}</strong><span>More research</span></div>
        <button type="button" className={`metric-button${view === "verified" ? " active" : ""}`} onClick={() => chooseView(view === "verified" ? "directory" : "verified")} aria-pressed={view === "verified"}>
          <strong>{counts.verifiedEmails}</strong><span>Verified emails {view === "verified" ? "· showing" : "→"}</span>
        </button>
      </section>
      <section className="prospects-table-panel" aria-label="Prospect directory">
        <div className="table-panel-top">
          <div>
            <div className="view-switch" role="tablist" aria-label="Prospect lists">
              <button type="button" role="tab" aria-selected={view === "directory"} className={view === "directory" ? "active" : ""} onClick={() => chooseView("directory")}>Business directory</button>
              <button type="button" role="tab" aria-selected={view === "verified"} className={view === "verified" ? "active" : ""} onClick={() => chooseView("verified")}>Verified emails <span className="view-switch-count">{counts.verifiedEmails}</span></button>
            </div>
            {view === "directory"
              ? <p>{filtered.length} of {leads.length} companies{hiddenCount > 0 ? <> · {hiddenCount} contacted or rejected are hidden · <button type="button" className="link-button" onClick={() => setShow("EVERYTHING")}>Show them</button></> : ""}{narrowed ? <> · <button type="button" className="link-button" onClick={clearFilters}>Clear filters</button></> : ""}</p>
              : <p>{emailRows.length} {emailRows.length === 1 ? "company" : "companies"} {includeUnchecked ? "with a found email, verified or still to check" : "with an email found on their own website, matching their web address"} · Mailbox delivery is not tested</p>}
          </div>
          <div className="table-panel-actions">
            <input aria-label="Search prospects" placeholder="Search company, website or opportunity" value={search} onChange={e => setSearch(e.target.value)} />
            <select aria-label="Which prospects to show" value={show} onChange={e => setShow(e.target.value as Show)}>
              <option value="ACTIVE">To work on</option>
              <option value="NEW">New since last visit ({counts.fresh})</option>
              <option value="CONTACTED">Already contacted ({counts.contacted})</option>
              <option value="REJECTED">Rejected ({counts.rejected})</option>
              <option value="EVERYTHING">Everything ({counts.total})</option>
            </select>
            <select aria-label="Found by which search" value={batch} onChange={e => setBatch(e.target.value)}>
              <option value="ALL">Every search</option>
              {batches.map(item => <option key={item.id} value={item.id}>{item.label} ({item.count})</option>)}
            </select>
            {cities.length > 1 && <select aria-label="City" value={city} onChange={e => setCity(e.target.value)}>
              <option value="ALL">Every city</option>
              {cities.map(name => <option key={name} value={name}>{name}</option>)}
            </select>}
            {industries.length > 1 && <select aria-label="Industry" value={industry} onChange={e => setIndustry(e.target.value)}>
              <option value="ALL">Every industry</option>
              {industries.map(name => <option key={name} value={name}>{name}</option>)}
            </select>}
            <select aria-label="Filter prospects" value={filter} onChange={e => setFilter(e.target.value)}>
              <option value="ALL">All research stages</option>
              <option value="MANUAL_REVIEW">Review assessment</option>
              <option value="VERIFY_EVIDENCE">Verify source</option>
              <option value="MORE_RESEARCH_NEEDED">Needs research</option>
              <option value="CHECK_POSSIBLE_DUPLICATE">Potential duplicates</option>
              <option value="SHORTLIST">Shortlisted</option>
            </select>
          </div>
        </div>
        {view === "verified" ? <div className="prospect-table-scroll">
          <label className="verified-toggle">
            <input type="checkbox" checked={includeUnchecked} onChange={e => setIncludeUnchecked(e.target.checked)} />
            Also show emails that still need checking{counts.uncheckedEmails ? ` (${counts.uncheckedEmails} more ${counts.uncheckedEmails === 1 ? "company" : "companies"})` : ""}
          </label>
          <table className="prospect-table verified-table">
            <thead><tr>
              <th>Company</th>
              <th>Email</th>
              <th>Found on</th>
              <th>Research</th>
              <th>Human decision</th>
              <th>Next step</th>
            </tr></thead>
            <tbody>{emailRows.map(({ lead, emails }) => <tr key={lead.lead_number} className={selectedId === lead.lead_number ? "table-selected" : ""}>
              <td><button type="button" className="table-company" onClick={() => { selectLead(lead.lead_number); setTab("contacts"); }}>{lead.company}</button>{safeUrl(lead.website) && <span className="table-subline">{new URL(safeUrl(lead.website)!).hostname.replace(/^www\./, "")}</span>}</td>
              <td><div className="verified-emails">{emails.map(row => <div className="verified-email" key={row.email}>
                <div><strong>{row.email}</strong>
                  <span className="table-subline">{row.contact_type === "generic" ? "General inbox" : "Named or department"}{isVerifiedEmail(row) ? <span className="email-badge email-badge-ok">✓ Verified</span> : <span className="email-badge email-badge-check">{emailCheckNote(row)}</span>}</span>
                </div>
                <button type="button" className="copy-email" onClick={() => void copyEmail(row.email)} aria-label={`Copy ${row.email}`}>{copied === row.email ? "Copied" : "Copy"}</button>
              </div>)}</div></td>
              <td>{(() => { const source = emails.map(row => safeUrl(row.source_url)).find(Boolean); return source ? <a className="table-site" href={source} target="_blank" rel="noopener noreferrer" title={source}>{new URL(source).pathname.replace(/\/+$/, "") || "Home page"} ↗</a> : <span className="muted">Not recorded</span>; })()}</td>
              <td><span className={`status-pill status-${statusTone(lead.review_status)}`}>{statusLabel(lead.review_status)}</span></td>
              <td><span className="table-decision">{statusLabel(lead.human_decision || "PENDING")}</span></td>
              <td><a href={`/proposals?lead=${encodeURIComponent(lead.lead_number)}`} className="table-next" aria-label={`Write outreach for ${lead.company}`}>Write outreach →</a></td>
            </tr>)}</tbody>
          </table>
          {emailRows.length === 0 && <div className="empty">{contactRows.length ? "No verified emails match this search or filter yet. Open a company and use Find published emails to scan its website." : "No email scans saved yet. Open a company and use Find published emails to scan its website."}</div>}
        </div> : <div className="prospect-table-scroll">
          <table className="prospect-table">
            <thead><tr>
              <th><button type="button" onClick={() => changeSort("company")}>Company {sort === "company" ? (descending ? "↓" : "↑") : "↕"}</button> <button type="button" onClick={() => changeSort("found")} title="Sort by when the business was found">· Found {sort === "found" ? (descending ? "newest first" : "oldest first") : "↕"}</button></th>
              <th>Website</th>
              <th>Published emails</th>
              <th><button type="button" onClick={() => changeSort("review")}>Research {sort === "review" ? (descending ? "↓" : "↑") : "↕"}</button></th>
              <th><button type="button" onClick={() => changeSort("decision")}>Human decision {sort === "decision" ? (descending ? "↓" : "↑") : "↕"}</button></th>
              <th>Next step</th>
            </tr></thead>
            <tbody>{filtered.map(lead => {
              const next = deriveNextStep(lead);
              const website = safeUrl(lead.website);
              return <tr key={lead.lead_number} className={selectedId === lead.lead_number ? "table-selected" : ""}>
                <td><button type="button" className="table-company" onClick={() => selectLead(lead.lead_number)}>{lead.company}</button>{isNew(lead) && <span className="new-badge">New</span>}
                  <span className="table-subline">{[lead.category, cityOf(lead.address), lead.created_at ? `found ${dayLabel(lead.created_at)}` : ""].filter(Boolean).join(" · ") || lead.phone}</span></td>
                <td>{website ? <a className="table-site" href={website} target="_blank" rel="noopener noreferrer" title={lead.website}>{new URL(website).hostname.replace(/^www\./, "")} ↗</a> : <span className="muted">Not listed</span>}</td>
                <td><button type="button" className="table-company" onClick={() => { selectLead(lead.lead_number); setTab("contacts"); }}>{(emailsByLead.get(lead.lead_number) || []).length ? `${(emailsByLead.get(lead.lead_number) || []).length} found` : "Find email"}</button>{verifiedCount(lead.lead_number) > 0 && <span className="table-subline email-verified-note">✓ {verifiedCount(lead.lead_number)} verified</span>}</td>
                <td><span className={`status-pill status-${statusTone(lead.review_status)}`}>
{statusLabel(lead.review_status)}</span></td>
                <td><span className="table-decision">{statusLabel(lead.human_decision || "PENDING")}</span></td>
                <td><a href={next.href} className="table-next" aria-label={`${next.label} for ${lead.company}`}>{next.label} →</a></td>
              </tr>;
            })}</tbody>
          </table>
          {filtered.length === 0 && <div className="empty">{show === "NEW" && !narrowed ? "Nothing new since your last visit. Ask Lead Hunter or Discover businesses to find more." : "No matching businesses. Clear the search or choose another filter."}</div>}
        </div>}
      </section>
      <p className="page-safety-line">Internal research only · Shortlisting is not authorization to contact a business.</p>
    </main>
    {selected && <>
      <button className="profile-backdrop" aria-label="Close prospect profile" onClick={() => setSelectedId(null)} type="button" />
      <aside className="profile-drawer" aria-label={`Profile for ${selected.company}`} role="dialog" aria-modal="true">
        <div className="drawer-head"><div><p className="eyebrow">Prospect profile</p><h2>{selected.company}</h2></div><button className="drawer-close" type="button" onClick={() => setSelectedId(null)} aria-label="Close prospect profile">✕</button></div>
        <div className="drawer-actions">
          <a className="button-primary" href={`/research?lead=${encodeURIComponent(selected.lead_number)}`}>Open AI Research →</a>
          <a className="button-secondary" href={`/proposals?lead=${encodeURIComponent(selected.lead_number)}`}>Proposal Studio</a>
        </div>
        <div className="drawer-summary">
          <div><span>Research stage</span><strong>{statusLabel(selected.review_status)}</strong></div>
          <div><span>Decision</span><strong>{statusLabel(selected.human_decision || "PENDING")}</strong></div>
          <div><span>AI confidence</span><strong>{selected.confidence || "Unknown"}</strong></div>
        </div>
        {websiteMatches.length > 0 && <div className="proposal-warning" role="note">
          <strong>Possible duplicate: same website</strong>
          <p>Another prospect record uses the same website. Research, review decisions, and saved drafts are attached to individual records; nothing has been merged.</p>
          {websiteMatches.slice(0, 3).map(other => <div key={other.lead_number}>
            <p><strong>{other.company}</strong> (record {other.lead_number})</p>
            <div className="profile-actions">
              <a className="button-secondary" href={`/?lead=${encodeURIComponent(other.lead_number)}`}>View matching record</a>
              <a className="button-secondary" href={`/proposals?lead=${encodeURIComponent(other.lead_number)}`}>Check its proposal</a>
            </div>
          </div>)}
        </div>}
        <div className="drawer-tabs" role="tablist" aria-label="Profile views">
          <button type="button" role="tab" aria-selected={tab === "research"} className={tab === "research" ? "active" : ""} onClick={() => setTab("research")}>Research & evidence</button>
          <button type="button" role="tab" aria-selected={tab === "review"} className={tab === "review" ? "active" : ""} onClick={() => setTab("review")}>Review decision</button>
          <button type="button" role="tab" aria-selected={tab === "contacts"} className={tab === "contacts" ? "active" : ""} onClick={() => setTab("contacts")}>Published contacts</button>
        </div>
        <div className="drawer-content">
          {tab === "contacts" ? <section className="contact-enrich-panel">
            <h3>Published business email addresses</h3>
            <p>Scan the business website, Kontakt and Impressum pages. Results are tied to this exact prospect record, with the source page and review status. No mail is sent.</p>
            <button className="button-secondary" type="button" onClick={() => void scanSelected()} disabled={contactLoading || !safeUrl(selected.website)}>{contactLoading ? "Checking public pages…" : "Find published emails"}</button>
            {contactError && <p className="contact-enrich-error" role="alert">{contactError}</p>}
            {publishedContacts.length ? publishedContacts.map((row, index) => <div className="contact-address-row" key={`${row.email}-${index}`}>
              <strong>{row.email}</strong>
              <small>{row.contact_type === "generic" ? "General business inbox" : "Named or departmental address"} · {row.status === "external_domain_review" ? "Different email domain; verify association" : row.status === "scraper_discovered" ? "Scraper-discovered email; confirm exact source and delivery" : "Found on public website; not delivery-verified"}</small>
              {safeUrl(row.source_url) && <a href={safeUrl(row.source_url)} target="_blank" rel="noopener noreferrer">View published source ↗</a>}
            </div>) : <p className="contact-enrich-summary">{contactsForSelected.length ? (contactsForSelected[0].status === "not_found" ? "No visible email found on scanned pages." : contactsForSelected[0].notes || "No published email found.") : "No email scan saved for this record yet."}</p>}
            <p><strong>Outreach disabled:</strong> public contact information alone does not provide consent to receive marketing.</p>
          </section> : tab === "research" ? <>
            <h3>Verified company quotation</h3>
            {selected.source_quote ? <blockquote>{selected.source_quote}</blockquote> : <p className="muted">No validated quotation stored in the review record.</p>}
            {safeUrl(selected.source_url) && <a className="source-link" href={safeUrl(selected.source_url)} rel="noopener noreferrer" target="_blank">Open source ↗</a>}
            <h3>Potential opportunity · hypothesis</h3><p>{selected.potential_opportunity || "Not yet assessed."}</p>
            <h3>Discovery question</h3><p>{selected.discovery_question || "Research required."}</p>
            <h3>AI suggestion · not approved</h3><div className="draft">{selected.review_status === "MANUAL_REVIEW" ? selected.proposal_draft || "No suggestion on record." : "Withheld pending evidence review."}</div>
            {safeUrl(selected.website) && <a className="website-link" href={safeUrl(selected.website)} rel="noopener noreferrer" target="_blank">Visit company website ↗</a>}
          </> : <><LeadReviewControls key={selected.lead_number} lead={selected}/><p className="disclaimer">Human review only. No email, call or social outreach is triggered.</p></>}
        </div>
      </aside>
    </>}
  </div>;
}
