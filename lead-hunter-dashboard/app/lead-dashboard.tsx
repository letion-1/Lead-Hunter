"use client";

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import LeadReviewControls from "./lead-review-controls";
import { DemoLine, DemoPanel, useDemos } from "./components/make-demo";
import WorkspaceSidebar from "./components/workspace-sidebar";
import { statusLabel, statusTone } from "./components/status-labels";
import { isJunkEmail, matchesWebsite, usableEmails } from "./lib/email-quality";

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
  email?: string;
  emails?: string;
  category?: string;
  address?: string;
  discovery_job_id?: string;
  created_at?: string;
  contacted_at?: string;
  deal_stage?: string;
};

type Props = { leads: Lead[]; error: string };
type Show = "ACTIVE" | "EMAIL" | "NEW" | "CONTACTED" | "REJECTED" | "EVERYTHING";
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
  const us = text.match(/([^,]+),\s*[A-Z]{2}\s+\d{5}(?:-\d{4})?\s*(?:,|$)/u); // "…, Miami, FL 33131, USA"
  if (us) return us[1].trim();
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

type Group = { key: string; title: string; when: string; fresh: number; leads: Lead[] };

function dayTitle(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "Date unknown";
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const day = new Date(date); day.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - day.getTime()) / 86400000);
  if (diff === 0) return "Today";
  if (diff === 1) return "Yesterday";
  return date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

/** Leads (already newest first) in groups: by industry, biggest first, or by the day they were found. */
function groupLeads(leads: Lead[], by: "industry" | "date"): Group[] {
  const map = new Map<string, Group>();
  for (const lead of leads) {
    const industry = (lead.category || "").trim();
    const key = by === "industry" ? industry.toLocaleLowerCase() || "~" : (lead.created_at || "").slice(0, 10) || "~";
    const title = by === "industry" ? industry || "No industry listed" : lead.created_at ? dayTitle(lead.created_at) : "Date unknown";
    const group = map.get(key) || { key, title, when: "", fresh: 0, leads: [] };
    group.leads.push(lead);
    map.set(key, group);
  }
  const groups = [...map.values()];
  for (const group of groups) {
    const dates = group.leads.map(lead => lead.created_at || "").filter(Boolean).sort();
    if (by === "industry" && dates.length) {
      const first = dayLabel(dates[0]), last = dayLabel(dates[dates.length - 1]);
      group.when = first === last ? `found ${first}` : `found ${first} – ${last}`;
    }
    if (by === "date") group.when = [...new Set(group.leads.map(lead => lead.category).filter(Boolean))].slice(0, 3).join(", ");
  }
  if (by === "industry") groups.sort((a, b) => (a.key === "~" ? 1 : 0) - (b.key === "~" ? 1 : 0) || b.leads.length - a.leads.length || a.title.localeCompare(b.title));
  else groups.sort((a, b) => (a.key === "~" ? 1 : 0) - (b.key === "~" ? 1 : 0) || b.key.localeCompare(a.key));
  return groups;
}

/** One plain status per lead: the pipeline or the decision first, then the research stage. */
function leadStatus(lead: Lead): { label: string; tone: string } {
  if (lead.deal_stage === "won") return { label: "Won", tone: "success" };
  if (lead.deal_stage === "lost") return { label: "Lost", tone: "danger" };
  if (isContacted(lead)) return { label: "Contacted", tone: "success" };
  if (lead.human_decision === "REJECTED") return { label: "Rejected", tone: "danger" };
  if (lead.human_decision === "SHORTLIST") return { label: "Shortlisted", tone: "success" };
  return { label: statusLabel(lead.review_status), tone: statusTone(lead.review_status) };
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

export default function Dashboard({ leads: allLeads, error }: Props) {
  const router = useRouter();
  const demos = useDemos();
  // One search's batch: ?from=&to= (a client search's start and end) or ?job= (one Discover import).
  const params = useSearchParams();
  const batch = useMemo(() => {
    const job = params.get("job") || "";
    const from = params.get("from") || "";
    const to = params.get("to") || "";
    if (!job && !from) return null;
    return { job, from, to, title: (params.get("title") || "").slice(0, 120) };
  }, [params]);
  const leads = useMemo(() => !batch ? allLeads : allLeads.filter(lead => batch.job
    ? lead.discovery_job_id === batch.job
    : Boolean(lead.created_at) && lead.created_at! >= batch.from && (!batch.to || lead.created_at! <= batch.to)), [allLeads, batch]);
  const [search, setSearch] = useState("");
  const [show, setShow] = useState<Show>("ACTIVE");
  const [groupBy, setGroupBy] = useState<"industry" | "date">("industry");
  const [city, setCity] = useState("ALL");
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [working, setWorking] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [tab, setTab] = useState<"research" | "review" | "contacts">("research");
  const [contactRows, setContactRows] = useState<Contact[]>([]);
  const [contactLoading, setContactLoading] = useState(false);
  const [contactError, setContactError] = useState("");
  const [copied, setCopied] = useState("");
  // Leads found after this moment count as new: the previous visit, kept for this whole browser session.
  const newSince = useSyncExternalStore(noSubscribe, readNewSince, () => "");
  const isNew = (lead: Lead) => Boolean(newSince && lead.created_at && lead.created_at > newSince);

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

  const cities = useMemo(() => [...new Set(leads.map(lead => cityOf(lead.address)).filter(Boolean))].sort((a, b) => a.localeCompare(b)), [leads]);

  const deepLinkLoaded = useRef(false);

  useEffect(() => {
    if (deepLinkLoaded.current) return;
    deepLinkLoaded.current = true;
    const fromUrl = new URLSearchParams(window.location.search).get("lead");
    if (fromUrl && leads.some(lead => lead.lead_number === fromUrl)) setSelectedId(fromUrl);
    if (new URLSearchParams(window.location.search).get("view") === "verified") setShow("EMAIL");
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
    // Emails found during the search are on the lead itself; website scans add more.
    const fromLeads: Contact[] = leads.flatMap(lead => usableEmails([lead.email, lead.emails].filter(Boolean).join("; "), lead.website).map(email => ({
      lead_number: lead.lead_number, company: lead.company, email, source_url: matchesWebsite(email, lead.website) ? lead.website : "",
      contact_type: /^(info|kontakt|contact|service|sales|office|hello|support|mail)@/i.test(email) ? "generic" : "named_or_role",
      status: matchesWebsite(email, lead.website) ? "published_unverified" : "scraper_discovered", checked_at: "", notes: "",
    })));
    for (const contact of [...contactRows, ...fromLeads]) {
      if (!contact.email || isJunkEmail(contact.email)) continue;
      const list = map.get(contact.lead_number) || [];
      const existing = list.findIndex(row => row.email.toLowerCase() === contact.email.toLowerCase());
      if (existing === -1) list.push(contact);
      else if (!isVerifiedEmail(list[existing]) && isVerifiedEmail(contact)) list[existing] = contact;
      map.set(contact.lead_number, list);
    }
    for (const list of map.values()) list.sort((a, b) => Number(isVerifiedEmail(b)) - Number(isVerifiedEmail(a)) || Number(a.contact_type !== "generic") - Number(b.contact_type !== "generic"));
    return map;
  }, [contactRows, leads]);
  const publishedContacts = (selectedId && emailsByLead.get(selectedId)) || [];
  const hasEmail = (lead: Lead) => (emailsByLead.get(lead.lead_number) || []).length > 0;

  const isRejected = (lead: Lead) => lead.human_decision === "REJECTED";
  const counts = {
    total: leads.length,
    active: leads.filter(l => !isRejected(l) && !isContacted(l)).length,
    fresh: leads.filter(l => isNew(l) && !isRejected(l) && !isContacted(l)).length,
    contacted: leads.filter(isContacted).length,
    rejected: leads.filter(isRejected).length,
    withEmail: leads.filter(l => hasEmail(l) && !isRejected(l) && !isContacted(l)).length,
  };

  // Worked leads (contacted or rejected) stay out of the way unless asked for.
  const shown = (lead: Lead) => show === "EVERYTHING" ? true
    : show === "CONTACTED" ? isContacted(lead)
    : show === "REJECTED" ? isRejected(lead)
    : !isRejected(lead) && !isContacted(lead) && (show !== "NEW" || isNew(lead)) && (show !== "EMAIL" || hasEmail(lead));

  const term = search.trim().toLocaleLowerCase();
  const filtered = leads.filter(lead => {
    const searchable = [lead.company, lead.website, lead.category, lead.address, lead.phone, ...(emailsByLead.get(lead.lead_number) || []).map(row => row.email)];
    return (!term || searchable.some(value => (value || "").toLocaleLowerCase().includes(term)))
      && (city === "ALL" || cityOf(lead.address) === city) && shown(lead);
  }).sort((a, b) => Number(hasEmail(b)) - Number(hasEmail(a)) || (b.created_at || "").localeCompare(a.created_at || "") || a.company.localeCompare(b.company, undefined, { sensitivity: "base" }));
  const groups = groupLeads(filtered, groupBy).map(group => ({ ...group, fresh: group.leads.filter(isNew).length }));

  function chooseShow(next: Show) { setShow(next); setPicked(new Set()); setConfirmDelete(false); }
  async function copyEmail(email: string) {
    try { await navigator.clipboard.writeText(email); setCopied(email); setTimeout(() => setCopied(current => current === email ? "" : current), 1600); }
    catch { setCopied(""); }
  }

  // ---- ticking leads
  const visibleIds = filtered.map(lead => lead.lead_number);
  const pickedVisible = visibleIds.filter(id => picked.has(id));
  const toggle = (ids: string[], on: boolean) => setPicked(current => {
    const next = new Set(current);
    for (const id of ids) { if (on) next.add(id); else next.delete(id); }
    return next;
  });
  const pickedNoEmail = filtered.filter(lead => picked.has(lead.lead_number) && !hasEmail(lead)).length;
  const allPicked = visibleIds.length > 0 && pickedVisible.length === visibleIds.length;

  async function bulk(action: "draft" | "reject" | "delete") {
    const ids = pickedVisible;
    if (!ids.length || working) return;
    setWorking(action); setNotice("");
    try {
      const response = await fetch("/api/leads/bulk", {
        method: "POST", headers: { "Content-Type": "application/json", "x-intrigue-local": "1" },
        body: JSON.stringify({ action, lead_numbers: ids }),
      });
      const data: { error?: string; rejected?: number; deleted?: string[]; kept?: { company: string }[]; picked?: number; researching?: number; research?: string } = await response.json();
      if (!response.ok) throw new Error(data.error || `HTTP ${response.status}`);
      if (action === "draft") {
        // Straight to Outreach, on the leads just picked.
        const first = ids.find(id => leads.some(lead => lead.lead_number === id && hasEmail(lead))) || ids[0];
        router.push(`/proposals?filter=PICKED&lead=${encodeURIComponent(first)}`);
        return;
      }
      if (action === "reject") setNotice(`${data.rejected} ${data.rejected === 1 ? "lead" : "leads"} rejected. Find them under Rejected.`);
      else {
        const kept = data.kept || [];
        setNotice(`${data.deleted?.length || 0} ${data.deleted?.length === 1 ? "lead" : "leads"} deleted. Future searches won't add ${data.deleted?.length === 1 ? "it" : "them"} again.` +
          (kept.length ? ` ${kept.length} already emailed ${kept.length === 1 ? "was" : "were"} kept (${kept.slice(0, 3).map(k => k.company).join(", ")}${kept.length > 3 ? "…" : ""}): reject those instead.` : ""));
      }
      setPicked(new Set()); setConfirmDelete(false);
      router.refresh();
    } catch (e) { setNotice(e instanceof Error ? e.message : "Something went wrong."); }
    finally { setWorking(""); }
  }

  const selected = leads.find(l => l.lead_number === selectedId);
  const selectedWebsiteIdentity = siteIdentity(selected?.website);
  const websiteMatches = selected && selectedWebsiteIdentity
    ? leads.filter(other => other.lead_number !== selected.lead_number && siteIdentity(other.website) === selectedWebsiteIdentity)
    : [];

  function selectLead(id: string) { setSelectedId(id); setTab("research"); }

  const SHOW_TABS: [Show, string, number][] = [
    ["ACTIVE", "To work on", counts.active], ["EMAIL", "With email", counts.withEmail], ["NEW", "New", counts.fresh], ["CONTACTED", "Contacted", counts.contacted],
    ["REJECTED", "Rejected", counts.rejected], ["EVERYTHING", "All", counts.total],
  ];

  return <div className="shell">
    <WorkspaceSidebar />
    <main className="main prospects-main">
      <header className="topbar compact-topbar">
        <div><p className="eyebrow">Win</p><h1>Prospects<span className="title-period">.</span></h1><p className="subtitle">Every business you found, grouped by industry. Leads with an email come first. Tick leads, then press Ready for draft.</p></div>
        <a className="button-primary" href="/discovery">+ Find businesses</a>
      </header>
      {error && <div className="error" role="alert">Prospect data could not be loaded completely: {error}</div>}
      {batch && <div className="pros-batch" role="status">
        <span>Showing only the <strong>{leads.length}</strong> {leads.length === 1 ? "lead" : "leads"} from {batch.title ? <>your search &ldquo;{batch.title}&rdquo;</> : "this search"}
          {batch.from ? ` (${dayLabel(batch.from)})` : ""} · <strong>{leads.filter(hasEmail).length}</strong> with an email.</span>
        {leads.some(lead => !hasEmail(lead) && !isContacted(lead)) && <button type="button" className="button-secondary" onClick={() => {
          setShow("EVERYTHING"); setPicked(new Set(leads.filter(lead => !hasEmail(lead) && !isContacted(lead)).map(lead => lead.lead_number)));
        }}>Select the {leads.filter(lead => !hasEmail(lead) && !isContacted(lead)).length} without an email</button>}
        <button type="button" className="button-secondary" onClick={() => router.push("/")}>Show all leads</button>
      </div>}
      <div className="pros-tabs" role="tablist" aria-label="Which prospects to show">
        {SHOW_TABS.map(([key, label, n]) => <button key={key} type="button" role="tab" aria-selected={show === key}
          className={show === key ? "active" : ""} onClick={() => chooseShow(key)}>{label} <span className="pros-count">{n}</span></button>)}
      </div>
      <section className="prospects-table-panel" aria-label="Prospect directory">
        <div className="pros-toolbar">
          <input aria-label="Search prospects" placeholder="Search name, website, city or industry" value={search} onChange={e => setSearch(e.target.value)} />
          {<div className="pros-group" role="group" aria-label="Group by">
            <span>Group by</span>
            <button type="button" className={groupBy === "industry" ? "active" : ""} onClick={() => setGroupBy("industry")}>Industry</button>
            <button type="button" className={groupBy === "date" ? "active" : ""} onClick={() => setGroupBy("date")}>Date found</button>
          </div>}
          {cities.length > 1 && <select aria-label="City" value={city} onChange={e => setCity(e.target.value)}>
            <option value="ALL">All cities</option>
            {cities.map(name => <option key={name} value={name}>{name}</option>)}
          </select>}
        </div>
        {notice && <p className="pros-notice" role="status">{notice}</p>}
        <div className="prospect-table-scroll">
          {filtered.length > 0 && <label className="pros-pick-all">
            <input type="checkbox" checked={allPicked} ref={el => { if (el) el.indeterminate = pickedVisible.length > 0 && !allPicked; }}
              onChange={e => toggle(visibleIds, e.target.checked)} />
            Select all {filtered.length}
          </label>}
          {groups.map(group => {
            const ids = group.leads.map(lead => lead.lead_number);
            const groupPicked = ids.filter(id => picked.has(id)).length;
            const open = !collapsed.has(group.key);
            return <div className="pros-group-block" key={group.key}>
              <div className="pros-group-head">
                <input type="checkbox" aria-label={`Select all in ${group.title}`} checked={groupPicked === ids.length}
                  ref={el => { if (el) el.indeterminate = groupPicked > 0 && groupPicked < ids.length; }} onChange={e => toggle(ids, e.target.checked)} />
                <button type="button" className="pros-group-title" aria-expanded={open} onClick={() => setCollapsed(current => {
                  const next = new Set(current); if (next.has(group.key)) next.delete(group.key); else next.add(group.key); return next;
                })}>
                  <span className={`pros-caret${open ? " open" : ""}`}>›</span>
                  <strong>{group.title}</strong>
                  <span className="pros-group-meta">{group.leads.length} {group.leads.length === 1 ? "lead" : "leads"}{group.when ? ` · ${group.when}` : ""}{group.fresh ? ` · ${group.fresh} new` : ""}</span>
                </button>
              </div>
              {open && <table className="prospect-table pros-table">
                <colgroup><col className="c-check" /><col className="c-name" /><col className="c-site" /><col className="c-mail" /><col className="c-status" /><col className="c-next" /></colgroup>
                <tbody>{group.leads.map(lead => {
                  const next = hasEmail(lead) && !isContacted(lead) && !isRejected(lead)
                    ? { label: "Write email", href: `/proposals?lead=${encodeURIComponent(lead.lead_number)}` } : deriveNextStep(lead);
                  const website = safeUrl(lead.website);
                  const st = leadStatus(lead);
                  const emails = emailsByLead.get(lead.lead_number) || [];
                  const place = [groupBy === "date" ? lead.category : "", cityOf(lead.address), lead.created_at ? `found ${dayLabel(lead.created_at)}` : ""].filter(Boolean).join(" · ");
                  return <tr key={lead.lead_number} className={`${selectedId === lead.lead_number ? "table-selected" : ""}${picked.has(lead.lead_number) ? " row-picked" : ""}`}>
                    <td className="pros-check"><input type="checkbox" aria-label={`Select ${lead.company}`} checked={picked.has(lead.lead_number)} onChange={e => toggle([lead.lead_number], e.target.checked)} /></td>
                    <td className="pros-name"><button type="button" className="table-company" onClick={() => selectLead(lead.lead_number)}>{lead.company}</button>{isNew(lead) && <span className="new-badge">New</span>}
                      {place && <span className="table-subline">{place}</span>}</td>
                    <td>{website ? <a className="table-site" href={website} target="_blank" rel="noopener noreferrer" title={lead.website}>{new URL(website).hostname.replace(/^www\./, "")} ↗</a> : <span className="muted">No website</span>}</td>
                    <td>{emails.length ? <button type="button" className="pros-email-chip" title={emails.map(row => row.email).join(", ")} onClick={() => { selectLead(lead.lead_number); setTab("contacts"); }}>
                        <span className="pros-email-addr">{emails[0].email}</span>{emails.length > 1 && <small> +{emails.length - 1}</small>}</button>
                      : <button type="button" className="table-company pros-find-email" onClick={() => { selectLead(lead.lead_number); setTab("contacts"); }}>Find email</button>}
                      {emails.length > 0 && <span className="table-subline">{isVerifiedEmail(emails[0]) ? <span className="email-verified-note">✓ on their own website</span> : "check this address"}</span>}</td>
                    <td><span className={`status-pill status-${st.tone}`}>{st.label}</span></td>
                    <td className="pros-next"><a href={next.href} className="table-next" aria-label={`${next.label} for ${lead.company}`}>{next.label} →</a>
                      {!isRejected(lead) && <DemoLine lead={lead.lead_number} company={lead.company} state={demos} />}</td>
                  </tr>;
                })}</tbody>
              </table>}
            </div>;
          })}
          {filtered.length === 0 && <div className="empty">{show === "NEW" && !term ? "Nothing new since your last visit. Ask Lead Hunter or Find businesses to get more."
            : show === "EMAIL" && !term ? "No leads with an email yet. Open a lead and use Find published emails, or search with website emails switched on." : "No businesses here. Clear the search or pick another tab."}</div>}
        </div>
      </section>
      <p className="page-safety-line">Internal research only · Nothing is sent from this page.</p>
      {pickedVisible.length > 0 && <div className="pros-bulkbar" role="region" aria-label="Selected leads">
        {confirmDelete ? <>
          <span><strong>Delete {pickedVisible.length} {pickedVisible.length === 1 ? "lead" : "leads"}?</strong> This removes {pickedVisible.length === 1 ? "it" : "them"} and the research for good. Future searches won&apos;t add {pickedVisible.length === 1 ? "it" : "them"} again.</span>
          <button type="button" className="button-danger" disabled={working !== ""} onClick={() => void bulk("delete")}>{working === "delete" ? "Deleting…" : "Yes, delete"}</button>
          <button type="button" className="button-secondary" onClick={() => setConfirmDelete(false)}>Cancel</button>
        </> : <>
          <span><strong>{pickedVisible.length}</strong> selected{pickedNoEmail > 0 ? ` · ${pickedNoEmail} without an email` : ""}</span>
          {show !== "REJECTED" && show !== "CONTACTED" && <button type="button" className="button-primary" disabled={working !== ""} onClick={() => void bulk("draft")}>{working === "draft" ? "Preparing…" : "Ready for draft →"}</button>}
          {show !== "REJECTED" && <button type="button" className="button-secondary" disabled={working !== ""} onClick={() => void bulk("reject")}>{working === "reject" ? "Rejecting…" : "Reject"}</button>}
          <button type="button" className="button-danger" disabled={working !== ""} onClick={() => setConfirmDelete(true)}>Delete</button>
          <button type="button" className="link-button" onClick={() => setPicked(new Set())}>Clear</button>
        </>}
      </div>}
    </main>
    {selected && <>
      <button className="profile-backdrop" aria-label="Close prospect profile" onClick={() => setSelectedId(null)} type="button" />
      <aside className="profile-drawer" aria-label={`Profile for ${selected.company}`} role="dialog" aria-modal="true">
        <div className="drawer-head"><div><p className="eyebrow">Prospect profile</p><h2>{selected.company}</h2></div><button className="drawer-close" type="button" onClick={() => setSelectedId(null)} aria-label="Close prospect profile">✕</button></div>
        <div className="drawer-actions">
          <a className="button-primary" href={`/research?lead=${encodeURIComponent(selected.lead_number)}`}>Open AI Research →</a>
          <a className="button-secondary" href={`/proposals?lead=${encodeURIComponent(selected.lead_number)}`}>Proposal Studio</a>
        </div>
        {!isRejected(selected) && <div className="drawer-demo"><DemoPanel lead={selected.lead_number} state={demos} /></div>}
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
              <strong>{row.email} <button type="button" className="copy-email" onClick={() => void copyEmail(row.email)} aria-label={`Copy ${row.email}`}>{copied === row.email ? "Copied" : "Copy"}</button></strong>
              <small>{row.contact_type === "generic" ? "General business inbox" : "Named or departmental address"} · {row.status === "external_domain_review" ? "Different email domain; verify association" : row.status === "scraper_discovered" ? "Found during the search on another domain; check it belongs to this business" : "Found on their own website, matches their web address; delivery not tested"}</small>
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
