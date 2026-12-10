"use client";

import { useEffect, useMemo, useState } from "react";
import WorkspaceSidebar from "../components/workspace-sidebar";
import { statusLabel, statusTone } from "../components/status-labels";

type OfferId = "receptionist" | "quotation" | "crm" | "platform" | "custom";
type Language = "en" | "de";
type Proposal = {
  lead_number: string; company: string; status: "DRAFT" | "APPROVED"; service_id: OfferId;
  language: Language; price_eur: string; title: string; body: string;
  reviewer_notes: string; source_url: string; source_quote: string;
  approved_by: string; approved_at: string;
  created_at: string; updated_at: string;
};
type RecordView = {
  lead_number: string; company: string; website: string; ai_status: string; human_decision: string;
  source_url: string; source_quote: string; potential_opportunity: string;
  eligible: boolean; stale: boolean; draft: Proposal | null;
  content_hash: string; approved: boolean; approval_blocker: string | null;
};
type ApprovalEvent = { id: number; action: "APPROVED" | "REVOKED" | "INVALIDATED"; actor: string; reason: string; created_at: string };
type Payload = { records: RecordView[] };

const options: { id: OfferId; label: string; budget: string }[] = [
  { id: "receptionist", label: "AI Receptionist & Appointment Intake", budget: "€1,500 indicative" },
  { id: "quotation", label: "Enquiry & Quotation Automation", budget: "€1,500 indicative" },
  { id: "crm", label: "CRM & Customer Follow-up Workflow", budget: "€1,500 indicative" },
  { id: "platform", label: "Integrated Operations Platform", budget: "€4,500 indicative" },
  { id: "custom", label: "Custom Multi-system Solution", budget: "€9,000 indicative" },
];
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
  const [service, setService] = useState<OfferId>("quotation");
  const [language, setLanguage] = useState<Language>("de");
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [amount, setAmount] = useState("");
  const [notes, setNotes] = useState("");
  const [focusMode, setFocusMode] = useState(false);
  const [approvalHistory, setApprovalHistory] = useState<ApprovalEvent[]>([]);

  async function refresh() {
    const response = await fetch("/api/proposals", { cache: "no-store" });
    const json: Payload & { error?: string } = await response.json();
    if (!response.ok) throw new Error(json.error || "Could not read proposals");
    setPayload(json);
    setSelectedId(previous => {
      if (previous && json.records.some(row => row.lead_number === previous)) return previous;
      const fromUrl = new URLSearchParams(window.location.search).get("lead");
      return json.records.find(row => row.lead_number === fromUrl)?.lead_number || json.records.find(row => row.draft)?.lead_number || json.records.find(row => row.eligible)?.lead_number || json.records[0]?.lead_number || "";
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
    setService(draft?.service_id || "quotation");
    setLanguage(draft?.language || "de");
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
    amount !== selected.draft.price_eur || notes !== selected.draft.reviewer_notes ||
    language !== selected.draft.language || service !== selected.draft.service_id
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

  const filtered = useMemo(() => (payload?.records || []).filter(row => {
    const matches = row.company.toLowerCase().includes(search.trim().toLowerCase());
    if (filter === "READY") return matches && row.eligible && !row.draft;
    if (filter === "DRAFT") return matches && Boolean(row.draft);
    if (filter === "APPROVED") return matches && row.approved;
    if (filter === "RESEARCH") return matches && !row.eligible;
    return matches;
  }), [payload, search, filter]);
  const stats = useMemo(() => {
    const all = payload?.records || [];
    return {
      total: all.length,
      eligible: all.filter(item => item.eligible).length,
      draft: all.filter(item => item.draft).length,
      needs: all.filter(item => !item.eligible).length,
    };
  }, [payload]);

  async function submit(action: "create" | "save") {
    if (!selected || busy) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const requestBody = action === "create" ? {
        action, lead_number: selected.lead_number, service_id: service, language,
      } : {
        action, lead_number: selected.lead_number, service_id: service, language,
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
      setMessage(action === "create" ? "Draft created and saved. Review and edit before use." : "Draft saved. Nothing was sent.");
    } catch (e) { setError(e instanceof Error ? e.message : "Proposal request failed"); }
    finally { setBusy(false); }
  }

  async function changeApproval(action: "approve" | "revoke") {
    if (!selected?.draft || busy) return;
    if (action === "approve") {
      const ok = window.confirm(
        `Approve this exact proposal for outreach to ${selected.company}?\n\n` +
        "This records your approval of the current text. It does not send anything. " +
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
      `Reviewer notes (internal): ${notes || "None"}`,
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
        <p className="eyebrow">INTRIGUE / COMMERCIAL PROPOSALS</p>
        <h1>Proposal Studio</h1>
        <p className="subtitle">Turn researched prospects into credible, editable internal proposals.</p>
      </div><span className="mode-label">HUMAN APPROVAL REQUIRED</span></header>
      <section className="compact-metrics proposal-metrics">
        <div><strong>{stats.total}</strong><span>Prospects</span></div>
        <div><strong>{stats.eligible}</strong><span>Evidence ready</span></div>
        <div><strong>{stats.draft}</strong><span>Saved drafts</span></div>
        <div><strong>{stats.needs}</strong><span>Need research</span></div>
      </section>
      {error && <div role="alert" className="error">{error}</div>}
      {message && <div role="status" className="proposal-success">{message}</div>}
      <div className="work-area proposal-work-area">
        <section className="leads-panel proposal-queue">
          <h2>Proposal queue</h2><p className="subtitle">Evidence must be validated before starting a new proposal.</p>
          <div className="proposal-filters">
            <input aria-label="Search companies" value={search} placeholder="Search prospects..." onChange={e => setSearch(e.target.value)} />
            <select aria-label="Filter proposals" value={filter} onChange={e => setFilter(e.target.value)}>
              <option value="ALL">All prospects</option>
              <option value="READY">Ready for draft</option>
              <option value="DRAFT">Saved drafts</option>
              <option value="APPROVED">Approved for outreach</option>
              <option value="RESEARCH">Needs research</option>
            </select>
          </div>
          <div className="lead-list">{filtered.map(row => <button
            key={row.lead_number} type="button" onClick={() => selectBusiness(row.lead_number)}
            className={"lead-item " + (row.lead_number === selectedId ? "selected" : "")}>
            <span className="lead-name">{row.company}</span>
            <span className="lead-meta">{row.approved ? "Approved for outreach" : row.draft ? "Saved draft" : row.eligible ? "Research quote verified" : "Research needed"}</span>
            <span className={`status-pill status-${statusTone(row.stale ? "source_quote_unverified" : row.approved ? "APPROVED" : row.draft ? "DRAFT" : row.ai_status)}`}>{row.stale ? "Evidence changed" : row.approved ? "Approved" : row.draft ? "Internal draft" : statusLabel(row.ai_status)}</span>
          </button>)}{filtered.length === 0 && <p className="empty">No matching businesses.</p>}</div>
        </section>
        <section className="detail-panel proposal-detail">
          {selected ? <>
            <div className="proposal-editor-toolbar">
              <div><p className="eyebrow">PROPOSAL WORKSPACE</p><span className="proposal-toolbar-state">{isDirty ? "● Unsaved changes" : selected.draft ? "✓ Saved internal draft" : "Not drafted"}</span></div>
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
            <p className="muted">{selected.draft ? "Saved internal draft" : selected.eligible ? "Evidence verified for drafting" : "Research verification required"}</p>
            {!selected.eligible && <div className="proposal-warning">
              A verified research quote is required before preparing a proposal. <a href={`/research?lead=${encodeURIComponent(selected.lead_number)}`}>Research this selected record</a> first.
            </div>}
            {selected.eligible && <details className="proposal-source">
              <summary>Verified public source · view exact quotation</summary>
              <blockquote>{selected.source_quote}</blockquote>
              {safeUrl(selected.source_url) && <a href={safeUrl(selected.source_url)} target="_blank" rel="noopener noreferrer">Open source</a>}
              <small>Exact text matched to collected evidence. This does not prove a workflow problem.</small>
            </details>}
            {selected.stale && <div className="proposal-warning">The research has changed since this proposal was created. The saved draft is preserved but editing is blocked until its evidence is reconciled.</div>}
            <div className="proposal-grid">
              <label>Service to explore
                <select value={service} onChange={e => setService(e.target.value as OfferId)} disabled={busy || Boolean(selected.draft?.status === "DRAFT" && selected.stale)}>
                  {options.map(opt => <option key={opt.id} value={opt.id}>{opt.label} ({opt.budget})</option>)}
                </select>
              </label>
              <label>Language
                <select value={language} onChange={e => setLanguage(e.target.value as Language)} disabled={busy || selected.stale}>
                  <option value="de">Deutsch</option><option value="en">English</option>
                </select>
              </label>
            </div>
            {!selected.draft && <>
              <p className="proposal-hint">Creates a conservative editable outline using the existing source quotation and a clearly labeled hypothesis. Listed prices are indicative starting points, not binding quotes.</p>
              <button type="button" className="proposal-primary" disabled={!selected.eligible || busy} onClick={() => void submit("create")}>
                {busy ? "Creating..." : "Create internal draft"}
              </button>
            </>}
            {selected.draft && <div className="proposal-editor">
              <label>Proposal title
                <input maxLength={200} value={title} onChange={e => setTitle(e.target.value)} />
              </label>
              <label>Indicative budget (EUR, editable)
                <input inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)} placeholder="To be agreed" />
              </label>
              <label>Full proposal text
                <textarea rows={22} maxLength={8500} value={body} onChange={e => setBody(e.target.value)} />
              </label>
              <small>Review the amount in the body separately if you change the budget field.</small>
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
                <small>Approval is recorded with your name and the exact text. Lead Hunter cannot send messages yet; when sending is added it will only send approved, unchanged proposals.</small>
                {approvalHistory.length > 0 && <ol className="approval-history">
                  {approvalHistory.slice(0, 8).map(event => <li key={event.id}>
                    <strong>{statusLabel(event.action)}</strong> · {new Date(event.created_at).toLocaleString()} · {event.actor}{event.reason ? ` · ${event.reason}` : ""}
                  </li>)}
                </ol>}
              </section>
              <p className="proposal-hint">Last saved: {selected.draft.updated_at}. {isDirty ? "You have changes that have not been saved." : "All edits are saved."} Export uses the editor text, including unsaved edits.</p>
            </div>}
            <p className="disclaimer">Proposals stay internal until you approve them. Approval records a human decision only. No email, posting, or calling action is available.</p>
          </> : <p className="empty">Select a business to start.</p>}
        </section>
      </div>
    </main>
  </div>;
}
