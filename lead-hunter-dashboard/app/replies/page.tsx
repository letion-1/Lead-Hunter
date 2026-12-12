"use client";
// Replies & pipeline: who answered and what they said (next to the email they answered),
// follow-ups waiting for your approval, and every emailed prospect on a simple pipeline
// (Contacted, Replied, Interested, Call booked, Won, Lost).
// Nothing is sent from here without a click on one specific follow-up.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import WorkspaceSidebar from "../components/workspace-sidebar";
import FollowUpPanel, { STAGE_LABELS } from "../components/follow-up-panel";

type DealStage = "contacted" | "replied" | "interested" | "call_booked" | "won" | "lost";
type Row = {
  lead_number: string; company: string; phone: string; website: string; email: string; first_sent_at: string; test: boolean;
  last_sent_at: string; emails_sent: number; stage: DealStage; manual: boolean; note: string;
  follow_stage: keyof typeof STAGE_LABELS; next_step: 1 | 2 | null; due_at: string; draft: "" | "DRAFT" | "APPROVED";
  replies: number; last_reply_at: string;
};
type Reply = {
  id: number; lead_number: string; company: string; kind: "reply" | "opt_out" | "bounce" | "auto_reply"; outcome: string;
  from_email: string; subject: string; snippet: string; received_at: string; source: string;
  original: { subject: string; sent_at: string; step: number; body: string } | null;
};
type Sweep = { at: string; checked: number; found: number; opt_outs: number; bounces: number; drafted: number; error: string };
type Data = {
  rows: Row[]; replies: Reply[]; last_check: Sweep | null; days: number[]; mode: "live" | "test";
  outlook: { connected: boolean; canReadMail: boolean; account: string };
};

const STAGES: { id: DealStage; label: string }[] = [
  { id: "contacted", label: "Contacted" }, { id: "replied", label: "Replied" }, { id: "interested", label: "Interested" },
  { id: "call_booked", label: "Call booked" }, { id: "won", label: "Won" }, { id: "lost", label: "Lost" },
];
const KIND = { reply: "Reply", opt_out: "Opt-out (added to Do not contact)", bounce: "Bounced (added to Do not contact)", auto_reply: "Auto-reply" };
const headers = { "Content-Type": "application/json", "x-intrigue-local": "1" };
const day = (value: string) => value ? new Date(value).toLocaleDateString() : "";
const when = (value: string) => value ? new Date(value).toLocaleString([], { dateStyle: "medium", timeStyle: "short" }) : "";

export default function RepliesPage() {
  const [data, setData] = useState<Data | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<string>("");
  const [showAuto, setShowAuto] = useState(false);
  const [picked, setPicked] = useState<Set<number>>(new Set());
  const [confirming, setConfirming] = useState(false);

  const load = useCallback(async () => {
    const response = await fetch("/api/pipeline", { cache: "no-store" });
    const json = await response.json();
    if (!response.ok) throw new Error(json.error || "Could not load replies.");
    setData(json);
  }, []);

  const post = useCallback(async (payload: object) => {
    const response = await fetch("/api/pipeline", { method: "POST", headers, body: JSON.stringify(payload) });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(json.error || "Request failed.");
    return json;
  }, []);

  function summary(result: Sweep | null): string {
    if (!result) return "";
    // A missing Outlook connection is already shown in its own warning.
    if (result.error && !result.checked) return result.drafted ? `${result.drafted} follow-up draft${result.drafted > 1 ? "s are" : " is"} ready for your approval.` : "";
    return `Checked ${result.checked} inbox messages: ${result.found} new from prospects` +
      (result.opt_outs || result.bounces ? ` (${result.opt_outs} opt-outs, ${result.bounces} bounces)` : "") + "." +
      (result.drafted ? ` ${result.drafted} follow-up draft${result.drafted > 1 ? "s are" : " is"} ready for your approval.` : "");
  }

  useEffect(() => {
    // Show what we have at once, then check the inbox if the last check is over 15 minutes old.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load once on mount
    void load().catch(e => setError(String(e)));
    void post({ action: "auto" }).then(json => {
      if (json.result) { setNote(summary(json.result)); return load(); }
    }).catch(() => undefined);
  }, [load, post]);

  async function check() {
    setBusy(true); setError(""); setNote("");
    try {
      const result: Sweep = (await post({ action: "check" })).result;
      if (result.error) setError(result.error);
      setNote(summary(result)); await load();
    }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function setStage(lead: string, stage: DealStage | "") {
    setBusy(true); setError("");
    try { await post({ action: "set_stage", lead_number: lead, stage }); await load(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function setOutcome(id: number, outcome: string) {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/follow-ups", { method: "POST", headers, body: JSON.stringify({ action: "set_outcome", id, outcome }) });
      if (!response.ok) throw new Error((await response.json()).error || "Could not save.");
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  async function removeReplies(ids: number[]) {
    setBusy(true); setError(""); setNote("");
    try {
      const json = await post({ action: "delete_replies", ids });
      setNote(`${json.deleted} ${json.deleted === 1 ? "reply" : "replies"} deleted.`);
      setPicked(new Set()); setConfirming(false);
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  const toggle = (id: number) => setPicked(previous => {
    const next = new Set(previous);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const rows = data?.rows || [];
  const queue = rows.filter(r => r.follow_stage === "due").sort((a, b) => a.due_at.localeCompare(b.due_at));
  const waiting = rows.filter(r => r.follow_stage === "waiting").sort((a, b) => a.due_at.localeCompare(b.due_at));
  const shown = (data?.replies || []).filter(r => showAuto || r.kind !== "auto_reply");
  const count = (stage: DealStage) => rows.filter(r => r.stage === stage).length;

  const stageSelect = (row: Row, compact = false) => <select aria-label={`Stage for ${row.company}`} value={row.manual ? row.stage : ""} disabled={busy}
    onChange={e => void setStage(row.lead_number, e.target.value as DealStage | "")}>
    <option value="">{compact ? "Move to…" : `Automatic (${STAGES.find(s => s.id === row.stage)?.label})`}</option>
    {STAGES.map(s => <option key={s.id} value={s.id}>{s.label}</option>)}
  </select>;

  return <div className="shell">
    <WorkspaceSidebar />
    <main className="main">
      <header className="topbar compact-topbar"><div>
        <p className="eyebrow">Win</p>
        <h1>Replies &amp; pipeline</h1>
        <p className="subtitle">Who answered, the follow-ups waiting for you, and where each conversation stands.</p>
      </div><span className="mode-label">{data?.mode === "live" ? "Live sends" : "Test mode"}</span></header>

      {error && <div role="alert" className="error">{error}</div>}
      {note && <div role="status" className="proposal-success">{note}</div>}
      {data && !data.outlook.connected && <p className="proposal-warning">Outlook is not connected, so replies can&apos;t be read yet. <Link href="/connections">Connect it on Connections</Link>.</p>}
      {data?.outlook.connected && !data.outlook.canReadMail && <p className="proposal-warning">Outlook was connected before reading mail was allowed. On <Link href="/connections">Connections</Link>, click Disconnect, then Connect Outlook again.</p>}

      <section className="compact-metrics">
        <div><strong>{data ? queue.length : "…"}</strong><span>Follow-ups to approve</span></div>
        <div><strong>{data ? (data.replies.filter(r => r.kind === "reply").length) : "…"}</strong><span>Replies</span></div>
        <div><strong>{data ? count("interested") : "…"}</strong><span>Interested</span></div>
        <div><strong>{data ? count("call_booked") : "…"}</strong><span>Calls booked</span></div>
        <div><strong>{data ? count("won") : "…"}</strong><span>Won</span></div>
      </section>

      <section className="opp-run">
        <div className="inline-row">
          <button type="button" disabled={busy} onClick={() => void check()}>{busy ? "Working…" : "Check for replies now"}</button>
          <small className="muted">{data?.last_check ? `Last checked ${when(data.last_check.at)}.` : "Not checked yet."} This page also checks on its own when you open it (at most every 15 minutes).
            Follow-ups are written {data ? `${data.days[0]} and ${data.days[1]}` : "3 and 7"} days after the first email.</small>
        </div>
      </section>

      <section className="opp-run">
        <h2>Follow-ups to approve ({queue.length})</h2>
        <p className="muted">These prospects haven&apos;t answered and a follow-up is due. Lead Hunter has written each one for you. Read it, change anything you like, click <strong>Approve</strong>, then <strong>Send</strong>. It goes as a reply in the same email conversation, with your first email quoted underneath.</p>
        {!queue.length && <p className="muted">Nothing due right now.{waiting.length ? ` Next one: ${waiting[0].company} on ${day(waiting[0].due_at)}.` : ""}</p>}
        {queue.map(row => <div key={row.lead_number} className="sub-card" style={{ marginBottom: 10 }}>
          <div className="inline-row">
            <strong>{row.company}</strong>
            <span className="muted">{row.email} · first email {day(row.first_sent_at)}{row.test ? " (test)" : ""} · follow-up {row.next_step}</span>
            <span className="status-pill">{row.draft === "APPROVED" ? "Approved, ready to send" : row.draft ? "Draft ready" : "Writing draft"}</span>
            <button type="button" className="button-secondary" onClick={() => setOpen(open === row.lead_number ? "" : row.lead_number)}>
              {open === row.lead_number ? "Close" : "Review and send"}</button>
          </div>
          {open === row.lead_number && <FollowUpPanel key={`${row.lead_number}:${row.draft}`} leadNumber={row.lead_number} company={row.company} />}
        </div>)}
      </section>

      <section className="opp-run">
        <h2>Replies ({shown.length})
          <label className="muted" style={{ fontSize: 13, fontWeight: 400, marginLeft: 12 }}>
            <input type="checkbox" checked={showAuto} onChange={e => setShowAuto(e.target.checked)} /> Show auto-replies</label></h2>
        {!shown.length && <p className="muted">No replies yet. They appear here as soon as someone answers one of your emails.</p>}
        {shown.length > 0 && <div className="reply-bulk inline-row">
          <label><input type="checkbox" aria-label="Select all replies" checked={shown.every(r => picked.has(r.id))}
            onChange={e => setPicked(e.target.checked ? new Set(shown.map(r => r.id)) : new Set())} /> Select all</label>
          {picked.size > 0 && !confirming && <button type="button" className="button-danger" disabled={busy} onClick={() => setConfirming(true)}>
            Delete {picked.size} selected</button>}
          {picked.size > 0 && confirming && <>
            <span>Delete {picked.size} {picked.size === 1 ? "reply" : "replies"}? They won&apos;t come back on the next inbox check.</span>
            <button type="button" className="button-danger" disabled={busy} onClick={() => void removeReplies([...picked])}>Yes, delete</button>
            <button type="button" className="button-quiet" disabled={busy} onClick={() => setConfirming(false)}>Cancel</button>
          </>}
        </div>}
        {shown.map(reply => {
          const row = rows.find(r => r.lead_number === reply.lead_number);
          return <article key={reply.id} className={`reply-card${picked.has(reply.id) ? " row-picked" : ""}`}>
            <div className="inline-row">
              <input type="checkbox" aria-label={`Select reply from ${reply.company}`} checked={picked.has(reply.id)} onChange={() => toggle(reply.id)} />
              <strong>{reply.company}</strong>
              <span className="status-pill">{KIND[reply.kind]}</span>
              <span className="muted">{when(reply.received_at)} · {reply.from_email || "logged by hand"}</span>
              <button type="button" className="link-button reply-delete" disabled={busy} aria-label={`Delete reply from ${reply.company}`}
                onClick={() => { if (window.confirm(`Delete this reply from ${reply.company}? It won't come back on the next inbox check.`)) void removeReplies([reply.id]); }}>Delete</button>
            </div>
            {reply.subject && <p className="muted" style={{ margin: "6px 0 0" }}>{reply.subject}</p>}
            <p className="reply-words">{reply.snippet || "(no text)"}</p>
            {reply.kind === "reply" && <div className="inline-row">
              <select aria-label="How did it go?" value={reply.outcome} disabled={busy} onChange={e => void setOutcome(reply.id, e.target.value)}>
                <option value="">How did it go?</option><option value="interested">Interested</option>
                <option value="not_interested">Not interested</option><option value="other">Other</option>
              </select>
              {row && <>Pipeline: {stageSelect(row)}</>}
              {row?.phone && <a href={`tel:${row.phone}`}>Call {row.phone}</a>}
              {row?.email && <a href={`mailto:${reply.from_email || row.email}?subject=${encodeURIComponent(reply.subject || "")}`}>Answer in your email</a>}
            </div>}
            {reply.original && <details>
              <summary className="muted">Your email it answers: &ldquo;{reply.original.subject}&rdquo; ({reply.original.step ? `follow-up ${reply.original.step}` : "first email"}, {day(reply.original.sent_at)})</summary>
              <p className="reply-original">{reply.original.body || "(text not stored)"}</p>
            </details>}
          </article>;
        })}
      </section>

      <section className="opp-run">
        <h2>Pipeline</h2>
        <p className="muted">Everyone you emailed. Contacted, Replied and Interested move on their own as replies come in. Set Call booked, Won or Lost yourself with the menu on each card (or pick a stage after a phone call). From Interested on, follow-ups stop.</p>
        <div className="pipeline-board">
          {STAGES.map(stage => <div key={stage.id} className="pipeline-col">
            <h3>{stage.label}<span className="muted">{count(stage.id)}</span></h3>
            {rows.filter(r => r.stage === stage.id).map(row => <div key={row.lead_number} className="pipeline-card">
              <strong>{row.company}</strong>
              <span className="muted">{STAGE_LABELS[row.follow_stage]}{row.follow_stage === "waiting" ? ` · next ${day(row.due_at)}` : ""}</span>
              {stageSelect(row, !row.manual)}
              {row.manual && <button type="button" className="button-quiet" disabled={busy} onClick={() => void setStage(row.lead_number, "")}>Back to automatic</button>}
            </div>)}
          </div>)}
        </div>
        <p className="muted" style={{ marginTop: 10 }}>Want the full first email or to log a phone reply? Open the prospect on <Link href="/proposals">Outreach</Link>.</p>
      </section>
    </main>
  </div>;
}
