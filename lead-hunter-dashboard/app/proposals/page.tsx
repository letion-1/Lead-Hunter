"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import WorkspaceSidebar from "../components/workspace-sidebar";
import { statusLabel, statusTone } from "../components/status-labels";
import SendPanel from "../components/send-panel";
import FollowUpPanel, { STAGE_LABELS } from "../components/follow-up-panel";

type ServiceId = "ai_receptionist" | "ai_automation" | "ai_video_marketing" | "web_development" | "custom_app";
type OfferId = ServiceId | "receptionist" | "quotation" | "crm" | "platform" | "custom";
type Language = "en" | "de";
type Proposal = {
  lead_number: string; company: string; status: "DRAFT" | "APPROVED"; service_id: OfferId;
  language: Language; price_eur: string; title: string; body: string;
  reviewer_notes: string; source_url: string; source_quote: string;
  approved_by: string; approved_at: string;
  created_at: string; updated_at: string;
};
type EvidenceView = { service: ServiceId; signal: string; label: string; url: string; quote: string; detail: string; general?: boolean };
type RecordView = {
  lead_number: string; company: string; website: string; email: string; human_decision: string;
  services: ServiceId[]; evidence: EvidenceView | null;
  eligible: boolean; researched: boolean; stale: boolean; draft: Proposal | null;
  content_hash: string; approved: boolean; approval_blocker: string | null;
  stage: keyof typeof STAGE_LABELS; due_at: string; interested: boolean;
};
type ApprovalEvent = { id: number; action: "APPROVED" | "REVOKED" | "INVALIDATED"; actor: string; reason: string; created_at: string };
type ResearchState = { running: boolean; queued: boolean; done: number; total: number };
type Payload = { records: RecordView[]; aiConfigured: boolean; research?: ResearchState };

/** Ticked on Prospects and pressed "Ready for draft" (stored as a shortlist decision), not emailed yet. */
const isPicked = (row: RecordView) => row.human_decision === "SHORTLIST" && row.stage === "not_contacted";
/** Order inside "Ready for draft": ones you can draft now, then saved drafts, then ones still waiting. */
const pickedRank = (row: RecordView) => row.draft ? (row.approved ? 2 : 1) : row.eligible ? 0 : row.researched ? 4 : 3;

const options: { id: ServiceId; label: string }[] = [
  { id: "ai_receptionist", label: "AI Receptionist" },
  { id: "ai_automation", label: "AI Workflow Automation" },
  { id: "ai_video_marketing", label: "AI Video Marketing" },
  { id: "web_development", label: "Website Development" },
  { id: "custom_app", label: "Custom App" },
];
const legacyLabels: Record<string, string> = {
  receptionist: "AI Receptionist & Appointment Intake (older proposal)", quotation: "Enquiry & Quotation Automation (older proposal)",
  crm: "CRM & Customer Follow-up Workflow (older proposal)", platform: "Integrated Operations Platform (older proposal)",
  custom: "Custom Multi-system Solution (older proposal)",
};
function safeUrl(value: string): string | undefined {
  try {
    const url = new URL(value);
    return ["https:", "http:"].includes(url.protocol) ? url.href : undefined;
  } catch { return undefined; }
}

// Only flag exact website matches as potential duplicates; records remain independent.
function siteIdentity(value: string): string | null {
  const candidate = safeUrl(value);
  if (!candidate) return null;
  const url = new URL(candidate);
  const host = url.hostname.toLowerCase().replace(/^www\./, "");
  const path = url.pathname.replace(/\/+$/, "").toLowerCase();
  return `${host}${path}`;
}

export default function ProposalPage() {
  const [payload, setPayload] = useState<Payload | null>(null);
  const [selectedId, setSelectedId] = useState("");
  const [search, setSearch] = useState("");
  const [filter, setFilter] = useState("ALL");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [service, setService] = useState<OfferId>("ai_receptionist");
  const [language, setLanguage] = useState<Language | "auto">("auto");
  const [useAi, setUseAi] = useState(false);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [focusMode, setFocusMode] = useState(false);
  const [approvalHistory, setApprovalHistory] = useState<ApprovalEvent[]>([]);
  const firstLoad = useRef(true);

  async function refresh() {
    const response = await fetch("/api/proposals", { cache: "no-store" });
    const json: Payload & { error?: string } = await response.json();
    if (!response.ok) throw new Error(json.error || "Could not read proposals");
    // The leads picked with "Ready for draft" on Prospects open first, on every visit, until they are emailed.
    const picked = json.records.filter(isPicked).sort((a, b) => pickedRank(a) - pickedRank(b));
    const openPicked = firstLoad.current && (picked.length > 0 || new URLSearchParams(window.location.search).get("filter") === "PICKED");
    if (openPicked) setFilter("PICKED");
    firstLoad.current = false;
    setPayload(json);
    setSelectedId(previous => {
      if (previous && json.records.some(row => row.lead_number === previous)) return previous;
      const fromUrl = new URLSearchParams(window.location.search).get("lead");
      const pool = openPicked && picked.length ? picked : json.records;
      return json.records.find(row => row.lead_number === fromUrl)?.lead_number || pool.find(row => row.eligible && !row.draft)?.lead_number || pool.find(row => row.draft)?.lead_number || pool.find(row => row.eligible)?.lead_number || pool[0]?.lead_number || "";
    });
  }
  useEffect(() => { void refresh().catch(e => setError(String(e))); }, []);
  const selected = payload?.records.find(row => row.lead_number === selectedId);
  const selectedWebsiteIdentity = selected ? siteIdentity(selected.website) : null;
  const websiteMatches = selected && selectedWebsiteIdentity
    ? (payload?.records || []).filter(other => other.lead_number !== selected.lead_number && siteIdentity(other.website) === selectedWebsiteIdentity)
    : [];
  useEffect(() => {
    if (!selected) return;
    const draft = selected.draft;
    setService(draft?.service_id || selected.services[0] || "ai_receptionist");
    setLanguage(draft?.language || "auto");
    setTitle(draft?.title || "");
    setBody(draft?.body || "");
    setAmount(draft?.price_eur || "");
    setNotes(draft?.reviewer_notes || "");
    setMessage("");
  // Reset the editor when a different prospect or a refreshed draft is selected.
  }, [selectedId, selected?.draft?.updated_at]);

  useEffect(() => {
    if (!selectedId) return;
    let active = true;
    fetch(`/api/approvals?lead=${encodeURIComponent(selectedId)}`, { cache: "no-store" })
      .then(response => response.ok ? response.json() : { history: [] })
      .then((json: { history?: ApprovalEvent[] }) => { if (active) setApprovalHistory(json.history || []); })
      .catch(() => { if (active) setApprovalHistory([]); });
    return () => { active = false; };
  }, [selectedId, selected?.draft?.updated_at, selected?.draft?.status]);

  const isDirty = Boolean(selected?.draft && (
    title !== selected.draft.title || body !== selected.draft.body ||
    amount !== selected.draft.price_eur || notes !== selected.draft.reviewer_notes
  ));

  function selectBusiness(id: string) {
    if (isDirty && !window.confirm("You have unsaved proposal changes. Switch businesses without saving?")) return;
    setSelectedId(id); setError(""); setMessage("");
  }

  useEffect(() => {
    if (!isDirty) return;
    function warnBeforeUnload(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = "";
    }
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [isDirty]);

  const filtered = useMemo(() => {
    const rows = (payload?.records || []).filter(row => {
    const matches = row.company.toLowerCase().includes(search.trim().toLowerCase());
    if (filter === "READY") return matches && row.eligible && !row.draft;
    if (filter === "PICKED") return matches && isPicked(row);
    if (filter === "DRAFT") return matches && Boolean(row.draft);
    if (filter === "APPROVED") return matches && row.approved;
    if (filter === "RESEARCH") return matches && !row.eligible;
    if (filter === "CONTACTED") return matches && row.stage !== "not_contacted";
    if (filter === "DUE") return matches && row.stage === "due";
    if (filter === "REPLIED") return matches && ["replied", "opted_out", "bounced"].includes(row.stage);
    return matches;
    });
    return filter === "PICKED" ? rows.sort((a, b) => pickedRank(a) - pickedRank(b)) : rows;
  }, [payload, search, filter]);
  const picked = useMemo(() => {
    const all = (payload?.records || []).filter(isPicked);
    return {
      total: all.length,
      ready: all.filter(row => row.eligible && !row.draft).length,
      general: all.filter(row => row.eligible && !row.draft && row.evidence?.general).length,
      drafted: all.filter(row => row.draft).length,
      waiting: all.filter(row => !row.eligible && !row.draft && !row.researched).map(row => row.lead_number),
      nothing: all.filter(row => !row.eligible && !row.draft && row.researched).length,
    };
  }, [payload]);
  const researching = Boolean(payload?.research?.running);
  // While picked leads are still being researched, check every 20 seconds so they turn "Ready to draft" by themselves.
  useEffect(() => {
    if (!picked.waiting.length || !researching) return;
    const timer = setInterval(() => { void refresh().catch(() => undefined); }, 20000);
    return () => clearInterval(timer);
  }, [picked.waiting.length, researching]);

  async function researchPicked() {
    if (!picked.waiting.length || busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/leads/bulk", { method: "POST", headers: { "Content-Type": "application/json", "x-intrigue-local": "1" },
        body: JSON.stringify({ action: "draft", lead_numbers: picked.waiting }) });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Could not start the research");
      setMessage(json.research === "busy"
        ? "Another research run is still going. Press this again when it has finished."
        : json.research === "unavailable" ? "Research can't run here: Python or the research script is missing."
        : `Researching ${json.researching} businesses. They move to "Ready to draft" as each one is done.`);
      await refresh();
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setBusy(false); }
  }
  const rowState = (row: RecordView) => row.stage !== "not_contacted" ? STAGE_LABELS[row.stage] + (row.interested ? " · interested" : "")
    : row.approved ? "Approved for outreach" : row.draft ? "Saved draft" : row.eligible ? (row.evidence?.general ? "General introduction (nothing specific found)" : "Evidence ready")
    : row.researched ? "Nothing specific found on their website" : researching ? "Being researched…" : "Not researched yet";
  const stats = useMemo(() => {
    const all = payload?.records || [];
    return {
      total: all.length,
      eligible: all.filter(item => item.eligible).length,
      draft: all.filter(item => item.draft).length,
      needs: all.filter(item => !item.eligible).length,
      contacted: all.filter(item => item.stage !== "not_contacted").length,
      due: all.filter(item => item.stage === "due").length,
      replied: all.filter(item => item.stage === "replied").length,
      interested: all.filter(item => item.interested).length,
    };
  }, [payload]);

  async function submit(action: "create" | "regenerate" | "save") {
    if (!selected || busy) return;
    if (action === "regenerate" && !window.confirm("Replace this draft with a new one written from the current evidence? Your edits to the text will be lost.")) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const requestBody = action !== "save" ? {
        action, lead_number: selected.lead_number, ai: useAi,
        ...(selected.services.includes(service as ServiceId) ? { service_id: service } : {}),
        ...(language !== "auto" ? { language } : {}),
      } : {
        action, lead_number: selected.lead_number, service_id: selected.draft?.service_id, language: selected.draft?.language,
        title, text: body, price_eur: amount, reviewer_notes: notes,
      };
      const response = await fetch("/api/proposals", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-intrigue-local": "1" },
        body: JSON.stringify(requestBody),
      });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "Could not save proposal");
      await refresh();
      setMessage(action === "save" ? "Draft saved. Nothing was sent."
        : `Draft written${json.polished ? " and reworded by AI (evidence kept word for word)" : ""}. Read and edit it before approving. Nothing was sent.`);
    } catch (e) { setError(e instanceof Error ? e.message : "Proposal request failed"); }
    finally { setBusy(false); }
  }

  async function checkReplies() {
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/follow-ups", { method: "POST", headers: { "Content-Type": "application/json", "x-intrigue-local": "1" },
        body: JSON.stringify({ action: "check_replies" }) });
      const json = await response.json();
      if (!response.ok) { setError(json.error || "Could not check replies."); return; }
      setMessage(`Checked ${json.checked} inbox messages: ${json.found} new from prospects (${json.opt_outs} opt-outs, ${json.bounces} bounces).` +
        (json.drafted ? ` ${json.drafted} follow-up draft${json.drafted > 1 ? "s" : ""} written for your approval.` : ""));
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function changeApproval(action: "approve" | "revoke") {
    if (!selected?.draft || busy) return;
    if (action === "approve") {
      const ok = window.confirm(
        `Approve this exact proposal for outreach to ${selected.company}?\n\n` +
        "This records your approval of the current text and adds the prospect to your shortlist. It does not send anything. " +
        "Any later edit, or moving the prospect off the shortlist, withdraws the approval."
      );
      if (!ok) return;
    } else if (!window.confirm(`Withdraw outreach approval for ${selected.company}?`)) {
      return;
    }
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/approvals", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-intrigue-local": "1" },
        body: JSON.stringify(action === "approve"
          ? { action, lead_number: selected.lead_number, confirm: true, content_hash: selected.content_hash }
          : { action, lead_number: selected.lead_number }),
      });
      const json = await response.json();
      if (!response.ok || !json.ok) throw new Error(json.error || "Could not change approval");
      setApprovalHistory(json.history || []);
      await refresh();
      setMessage(action === "approve" ? "Approved for outreach. Nothing has been sent." : "Approval withdrawn. The proposal is a draft again.");
    } catch (e) { setError(e instanceof Error ? e.message : "Approval request failed"); }
    finally { setBusy(false); }
  }

  function download() {
    if (!selected?.draft) return;
    const content = [title, "", selected.approved && !isDirty ? "INTRIGUE STUDIOS | APPROVED PROPOSAL" : "INTRIGUE STUDIOS | UNAPPROVED DRAFT", "", body,
      "", `Indicative budget (EUR): ${amount || "To be agreed"}`,
      `Reviewer notes (internal): ${notes || "None"}`, `To: ${selected.email || "no email address on file"}`,
      "", `Evidence: ${selected.draft.source_url}`,
      `Exact quote: ${selected.draft.source_quote}`,
      "", selected.approved && !isDirty
        ? `APPROVED FOR OUTREACH by ${selected.draft.approved_by} at ${selected.draft.approved_at}`
        : "NOT APPROVED FOR OUTREACH"].join("\n");
    const blob = new Blob([content], { type: "text/plain;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `intrigue-draft-${selected.lead_number.replace(/[^a-z0-9-]/gi, "-")}.txt`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return <div className="shell">
    <WorkspaceSidebar />
    <main className={`main proposals-main${focusMode ? " proposal-focus" : ""}`}>
      <header className="topbar compact-topbar"><div>
        <p className="eyebrow">Win</p>
        <h1>Outreach Studio</h1>
        <p className="subtitle">Short, personal first emails that open with what we saw and ask one good question.</p>
      </div><span className="mode-label">You approve every email</span></header>
      <section className="compact-metrics proposal-metrics">
        <div><strong>{stats.total}</strong><span>Prospects</span></div>
        <div><strong>{stats.eligible}</strong><span>Evidence ready</span></div>
        <div><strong>{stats.draft}</strong><span>Saved drafts</span></div>
        <div><strong>{stats.needs}</strong><span>Need research</span></div>
      </section>
      <section className="compact-metrics proposal-metrics">
        <div><strong>{stats.contacted}</strong><span>Emailed</span></div>
        <div><strong>{stats.due}</strong><span>Follow-ups due</span></div>
        <div><strong>{stats.replied}</strong><span>Replied</span></div>
        <div><strong>{stats.interested}</strong><span>Interested</span></div>
      </section>
      {stats.contacted > 0 && <p className="proposal-hint">
        <button type="button" className="proposal-secondary" disabled={busy} onClick={() => void checkReplies()}>Check replies</button>{" "}
        Reads new replies, opt-outs and bounces from Outlook. Opt-outs and bounces go on the do-not-contact list.
      </p>}
      {error && <div role="alert" className="error">{error}</div>}
      {message && <div role="status" className="proposal-success">{message}</div>}
      <div className="work-area proposal-work-area">
        <section className="leads-panel proposal-queue">
          <h2>Outreach queue</h2><p className="subtitle">Every draft opens with verified evidence from the prospect's website, listing or X post.</p>
          <div className="proposal-filters">
            <input aria-label="Search companies" value={search} placeholder="Search prospects..." onChange={e => setSearch(e.target.value)} />
            <select aria-label="Filter proposals" value={filter} onChange={e => setFilter(e.target.value)}>
              <option value="ALL">All prospects</option>
              <option value="PICKED">Ready for draft (picked)</option>
              <option value="READY">Evidence found, no draft yet</option>
              <option value="DRAFT">Saved drafts</option>
              <option value="APPROVED">Approved for outreach</option>
              <option value="RESEARCH">Needs research</option>
              <option value="CONTACTED">Emailed</option>
              <option value="DUE">Follow-up due</option>
              <option value="REPLIED">Replied, opted out or bounced</option>
            </select>
          </div>
          {filter === "PICKED" && <div className="picked-summary" role="status">
            <p><strong>{picked.total}</strong> picked for drafting{picked.total ? ":" : "."}</p>
            {picked.total > 0 && <ul>
              <li><strong>{picked.ready}</strong> ready to draft now{picked.general > 0 && <> ({picked.general} of them with a general introduction, as nothing specific was on their website)</>}</li>
              {picked.drafted > 0 && <li><strong>{picked.drafted}</strong> already drafted</li>}
              {picked.waiting.length > 0 && <li><strong>{picked.waiting.length}</strong> {researching ? "being researched, they appear here as each is done" : "not researched yet"}</li>}
              {picked.nothing > 0 && <li><strong>{picked.nothing}</strong> with nothing specific on their website to write about</li>}
            </ul>}
            {picked.waiting.length > 0 && !researching && <button type="button" className="proposal-primary" disabled={busy} onClick={() => void researchPicked()}>
              Research these {picked.waiting.length} now</button>}
            {picked.waiting.length > 0 && researching && payload?.research?.total ? <small>Research run: {payload.research.done} of {payload.research.total} done.</small> : null}
            {picked.total === 0 && <small>Tick leads on Prospects and press Ready for draft. They stay here until they are emailed.</small>}
          </div>}
          <div className="lead-list">{filtered.map(row => <button
            key={row.lead_number} type="button" onClick={() => selectBusiness(row.lead_number)}
            className={"lead-item " + (row.lead_number === selectedId ? "selected" : "")}>
            <span className="lead-name">{row.company}</span>
            <span className="lead-meta">{rowState(row)}</span>
            <span className={`status-pill status-${statusTone(row.stale ? "source_quote_unverified" : row.approved ? "APPROVED" : row.draft ? "DRAFT" : row.eligible ? "evidence_only" : "not_analyzed")}`}>{row.stale ? "Evidence changed" : row.approved ? "Approved" : row.draft ? "Draft" : row.eligible ? "Ready to draft" : row.researched ? "No evidence" : researching ? "Researching" : statusLabel("not_analyzed")}</span>
          </button>)}{filtered.length === 0 && <p className="empty">No matching businesses.</p>}</div>
        </section>
        <section className="detail-panel proposal-detail">
          {selected ? <>
            <div className="proposal-editor-toolbar">
              <div><p className="eyebrow">Outreach draft</p><span className="proposal-toolbar-state">{isDirty ? "● Unsaved changes" : selected.draft ? "✓ Saved internal draft" : "Not drafted"}</span></div>
              <div className="proposal-toolbar-actions">
                {selected.draft && <button type="button" className="proposal-secondary" onClick={() => void submit("save")} disabled={busy || selected.stale || !isDirty}>{busy ? "Saving…" : "Save changes"}</button>}
                <button type="button" className="button-secondary" onClick={() => setFocusMode(value => !value)}>{focusMode ? "Show queue" : "Focus editor"}</button>
              </div>
            </div>
            <h2>{selected.company}</h2>
            <div className="profile-actions"><a className="button-secondary" href={`/research?lead=${encodeURIComponent(selected.lead_number)}`}>Inspect source research</a><a className="button-quiet" href={`/?lead=${encodeURIComponent(selected.lead_number)}`}>Prospect profile</a></div>
            {websiteMatches.length > 0 && <div className="proposal-warning" role="note">
              <strong>Possible matching record on the same website</strong>
              <p>This prospect may be listed more than once. Each record keeps its own research, decisions and proposal. Nothing has been merged.</p>
              {websiteMatches.slice(0, 3).map(other => <div key={other.lead_number}>
                <p><strong>{other.company}</strong> (record {other.lead_number}) {other.draft ? "· Saved draft available" : other.eligible ? "· Evidence verified" : "· Research needed"}</p>
                <button type="button" className="proposal-secondary" onClick={() => selectBusiness(other.lead_number)}>
                  {other.draft ? "Open matching saved draft" : "View matching record"}
                </button>
              </div>)}
            </div>}
            <p className="muted">{selected.email ? `Email on file: ${selected.email}` : "No email address on file yet"}</p>
            {!selected.eligible && !selected.draft && <div className="proposal-warning">
              {selected.researched
                ? <>Lead Hunter read this business&apos;s website but found nothing specific to open an email with, so it won&apos;t write a generic one. Skip it, or <a href={`/research?lead=${encodeURIComponent(selected.lead_number)}`}>research it again</a>.</>
                : researching && isPicked(selected)
                ? <>Lead Hunter is reading this business&apos;s website right now. It turns &quot;Ready to draft&quot; by itself when that is done.</>
                : <>Lead Hunter hasn&apos;t read this business&apos;s website yet, so it has nothing specific to open the email with. <a href={`/research?lead=${encodeURIComponent(selected.lead_number)}`}>Research this prospect</a> first (it takes about a minute).</>}
            </div>}
            {(selected.draft || selected.evidence) && <details className="proposal-source" open>
              <summary>{selected.draft ? "Evidence this draft opens with" : "Best evidence for a first email"}</summary>
              {(selected.draft ? selected.draft.source_quote : selected.evidence!.quote || selected.evidence!.detail) &&
                <blockquote>{selected.draft ? selected.draft.source_quote : selected.evidence!.quote || selected.evidence!.detail}</blockquote>}
              {!selected.draft && <p>{selected.evidence!.label}</p>}
              {safeUrl(selected.draft ? selected.draft.source_url : selected.evidence!.url) &&
                <a href={safeUrl(selected.draft ? selected.draft.source_url : selected.evidence!.url)} target="_blank" rel="noopener noreferrer">Open source</a>}
              <small>Checked against the stored research. It shows what the business says or shows publicly, not that they have a problem.</small>
            </details>}
            {!selected.draft && selected.evidence?.general && <div className="proposal-warning">
              Nothing specific was found on this business&apos;s website, so this email opens with a plain introduction from their Google Maps listing. Read it through before you approve it.
            </div>}
            {selected.stale && <div className="proposal-warning">The evidence behind this draft is no longer found in the latest research. The draft is kept, but write a new one before approving.</div>}
            <div className="proposal-grid">
              <label>Service to offer
                <select value={service} onChange={e => setService(e.target.value as OfferId)} disabled={busy || selected.draft?.status === "APPROVED"}>
                  {legacyLabels[service] && <option value={service}>{legacyLabels[service]}</option>}
                  {options.map(opt => <option key={opt.id} value={opt.id} disabled={!selected.services.includes(opt.id)}>
                    {opt.label}{selected.services[0] === opt.id ? " (best match)" : selected.services.includes(opt.id) ? "" : selected.services.length ? " (nothing on their site points to this)" : " (research the prospect first)"}
                  </option>)}
                </select>
              </label>
              <label>Language
                <select value={language} onChange={e => setLanguage(e.target.value as Language | "auto")} disabled={busy || selected.draft?.status === "APPROVED"}>
                  <option value="auto">Automatic (from the address)</option><option value="de">Deutsch</option><option value="en">English</option>
                </select>
              </label>
            </div>
            {payload?.aiConfigured && selected.draft?.status !== "APPROVED" && <label className="discovery-email-choice">
              <input type="checkbox" checked={useAi} onChange={e => setUseAi(e.target.checked)} disabled={busy} />
              <span><strong>Let AI smooth the wording</strong><small>The evidence stays word for word, and any version that adds facts, numbers or links is thrown away.</small></span>
            </label>}
            {!selected.draft && <>
              <p className="proposal-hint">Writes a short first email: what we saw, one question about their work, one line on the service, and an easy way to say no. No prices.</p>
              <button type="button" className="proposal-primary" disabled={!selected.eligible || busy} onClick={() => void submit("create")}>
                {busy ? "Writing..." : "Write draft"}
              </button>
            </>}
            {selected.draft && selected.draft.status !== "APPROVED" && selected.eligible &&
              <button type="button" className="proposal-secondary" disabled={busy} onClick={() => void submit("regenerate")}>
                Write a new draft with this service and language
              </button>}
            {selected.draft && <div className="proposal-editor">
              <label>Email subject
                <input maxLength={200} value={title} onChange={e => setTitle(e.target.value)} />
              </label>
              <label>Email text
                <textarea rows={16} maxLength={8500} value={body} onChange={e => setBody(e.target.value)} />
              </label>
              <small>{body.trim().split(/\s+/).filter(Boolean).length} words. Short first emails get more replies; aim for under 130.</small>
              <label>Private reviewer notes
                <textarea rows={4} maxLength={2000} value={notes} onChange={e => setNotes(e.target.value)} placeholder="What still needs to be validated?" />
              </label>
              <div className="proposal-actions">
                <button type="button" className="proposal-primary" onClick={() => void submit("save")} disabled={busy || selected.stale}>
                  {busy ? "Saving..." : "Save draft"}
                </button>
                <button type="button" className="proposal-secondary" onClick={download} disabled={busy}>Export .txt</button>
              </div>
              <section className="approval-panel" aria-label="Outreach approval">
                <h3>Outreach approval</h3>
                {selected.approved ? <>
                  <p className="approval-state approval-ok">Approved for outreach by {selected.draft.approved_by} on {new Date(selected.draft.approved_at).toLocaleString()}.</p>
                  {isDirty && <p className="proposal-warning">Saving these edits will withdraw the approval. You would need to approve the new text again.</p>}
                  <button type="button" className="proposal-secondary" disabled={busy} onClick={() => void changeApproval("revoke")}>Withdraw approval</button>
                </> : <>
                  <p className="approval-state">{selected.approval_blocker || (isDirty ? "Save your changes, then approve the saved text." : "Ready for your approval. Read the full text first.")}</p>
                  <button type="button" className="proposal-primary" disabled={busy || isDirty || Boolean(selected.approval_blocker)} onClick={() => void changeApproval("approve")}>Approve for outreach</button>
                </>}
                <small>Approval is recorded with your name and the exact text. Only approved, unchanged drafts can be sent.</small>
                {approvalHistory.length > 0 && <ol className="approval-history">
                  {approvalHistory.slice(0, 8).map(event => <li key={event.id}>
                    <strong>{statusLabel(event.action)}</strong> · {new Date(event.created_at).toLocaleString()} · {event.actor}{event.reason ? ` · ${event.reason}` : ""}
                  </li>)}
                </ol>}
              </section>
              <SendPanel key={`${selected.lead_number}:${selected.content_hash}:${selected.approved}`} leadNumber={selected.lead_number} company={selected.company} subject={selected.draft.title}
                approved={selected.approved} dirty={isDirty} contentHash={selected.content_hash} />
              <FollowUpPanel key={`${selected.lead_number}:${selected.stage}`} leadNumber={selected.lead_number} company={selected.company} />
              <p className="proposal-hint">Last saved: {selected.draft.updated_at}. {isDirty ? "You have changes that have not been saved." : "All edits are saved."} Export uses the editor text, including unsaved edits.</p>
            </div>}
            <p className="disclaimer">Drafts stay internal until you approve them. Each email is sent only when you click Send and confirm it.</p>
          </> : <p className="empty">Select a business to start.</p>}
        </section>
      </div>
    </main>
  </div>;
}
