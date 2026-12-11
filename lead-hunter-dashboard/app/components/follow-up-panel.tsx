"use client";
// After the first email: replies, opt-outs and bounces, plus up to two follow-ups that a
// person writes, approves and sends one at a time.
import { useEffect, useState } from "react";

type Stage = "not_contacted" | "waiting" | "due" | "finished" | "replied" | "opted_out" | "bounced" | "stopped";
type Reply = { id: number; kind: "reply" | "opt_out" | "bounce" | "auto_reply"; outcome: string; from_email: string; subject: string; snippet: string; received_at: string; source: string };
type FollowUp = { step: 1 | 2; title: string; body: string; status: "DRAFT" | "APPROVED"; approved_by: string; approved_at: string; content_hash: string; send_blocker: string | null };
type Detail = {
  pipeline: { stage: Stage; first: { to_email: string; created_at: string; mode: string } | null; sent_steps: number; next_step: 1 | 2 | null; due_at: string; replies: Reply[] };
  days: number[]; followUps: FollowUp[]; outlook: { connected: boolean; canReadMail: boolean };
};

const headers = { "Content-Type": "application/json", "x-intrigue-local": "1" };
export const STAGE_LABELS: Record<Stage, string> = {
  not_contacted: "Not emailed yet", waiting: "Waiting for a reply", due: "Follow-up due", finished: "Follow-ups done",
  replied: "Replied", opted_out: "Opted out", bounced: "Bounced", stopped: "Follow-ups stopped (in pipeline)",
};
const KIND_LABELS = { reply: "Reply", opt_out: "Opt-out", bounce: "Bounce", auto_reply: "Auto-reply" };

export default function FollowUpPanel({ leadNumber, company }: { leadNumber: string; company: string }) {
  const [detail, setDetail] = useState<Detail | null>(null);
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [kind, setKind] = useState<Reply["kind"]>("reply");
  const [outcome, setOutcome] = useState("interested");
  const [replyNote, setReplyNote] = useState("");

  function show(next: Detail) {
    setDetail(next);
    const current = next.followUps.find(f => f.step === next.pipeline.next_step);
    setTitle(current?.title || ""); setBody(current?.body || "");
  }
  async function load() {
    const response = await fetch(`/api/follow-ups?lead=${encodeURIComponent(leadNumber)}`, { cache: "no-store" });
    const json = await response.json();
    if (response.ok) show(json); else setError(json.error || "Could not load follow-ups.");
  }
  // The parent remounts this panel (key) when the prospect changes.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading data once on mount
    void load().catch(e => setError(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function act(payload: object, done?: string) {
    setBusy(true); setError(""); setNote("");
    try {
      const response = await fetch("/api/follow-ups", { method: "POST", headers, body: JSON.stringify({ lead_number: leadNumber, ...payload }) });
      const json = await response.json();
      if (json.pipeline) show(json);
      if (!response.ok) setError(json.error || "Request failed.");
      else setNote(json.entry?.detail || done || "");
    } finally { setBusy(false); }
  }

  if (!detail) return error ? <p className="proposal-warning">{error}</p> : null;
  const { pipeline } = detail;
  if (pipeline.stage === "not_contacted") return null;
  const step = pipeline.next_step;
  const current = detail.followUps.find(f => f.step === step) || null;
  const dirty = Boolean(current && (title !== current.title || body !== current.body));
  const stopped = ["replied", "opted_out", "bounced", "stopped"].includes(pipeline.stage);

  return <section className="approval-panel" aria-label="Follow-ups and replies">
    <h3>Follow-ups and replies <span className="status-pill status-evidence_only">{STAGE_LABELS[pipeline.stage]}</span></h3>
    {pipeline.first && <p className="approval-state">
      First email {pipeline.first.mode === "test" ? "(test) " : ""}to {pipeline.first.to_email} on {new Date(pipeline.first.created_at).toLocaleDateString()}.
      {pipeline.sent_steps > 0 && ` ${pipeline.sent_steps} follow-up${pipeline.sent_steps > 1 ? "s" : ""} sent.`}
      {pipeline.stage === "waiting" && ` Follow-up ${step} is due on ${new Date(pipeline.due_at).toLocaleDateString()}.`}
    </p>}

    {pipeline.replies.length > 0 && <ol className="approval-history">
      {pipeline.replies.map(reply => <li key={reply.id}>
        <strong>{KIND_LABELS[reply.kind]}</strong> · {new Date(reply.received_at).toLocaleString()} · {reply.from_email || reply.source}
        {reply.subject && ` · ${reply.subject}`}{reply.snippet && <><br /><em>{reply.snippet.slice(0, 240)}</em></>}
        {reply.kind === "reply" && <><br /><select aria-label="Outcome" value={reply.outcome} disabled={busy}
          onChange={e => void act({ action: "set_outcome", id: reply.id, outcome: e.target.value }).then(load)}>
          <option value="">How did it go?</option>
          <option value="interested">Interested</option>
          <option value="not_interested">Not interested</option>
          <option value="other">Other</option>
        </select></>}
      </li>)}
    </ol>}

    {!stopped && step && <>
      {!current
        ? <button type="button" className="proposal-secondary" disabled={busy} onClick={() => void act({ action: "create", step })}>Write follow-up {step}</button>
        : <>
          <label>Follow-up {step} subject<input maxLength={200} value={title} onChange={e => setTitle(e.target.value)} /></label>
          <label>Follow-up {step} text<textarea rows={10} maxLength={8000} value={body} onChange={e => setBody(e.target.value)} /></label>
          <div className="proposal-actions">
            <button type="button" className="proposal-secondary" disabled={busy || !dirty} onClick={() => void act({ action: "save", step, title, body }, "Saved.")}>Save</button>
            {current.status === "APPROVED"
              ? <button type="button" className="proposal-secondary" disabled={busy} onClick={() => void act({ action: "revoke", step }, "Approval withdrawn.")}>Withdraw approval</button>
              : <button type="button" className="proposal-secondary" disabled={busy || dirty} onClick={() => {
                if (window.confirm(`Approve this exact follow-up ${step} for ${company}?`)) void act({ action: "approve", step, content_hash: current.content_hash, confirm: true }, "Approved.");
              }}>Approve</button>}
            <button type="button" className="proposal-primary" disabled={busy || dirty || Boolean(current.send_blocker)} onClick={() => {
              if (window.confirm(`Send follow-up ${step} to ${pipeline.first?.to_email}?\n\nSubject: ${current.title}\n\nThis sends the approved text exactly as shown (test mode only logs it).`)) {
                void act({ action: "send", step, content_hash: current.content_hash, confirm: true });
              }
            }}>Send follow-up {step}</button>
          </div>
          <p className="approval-state">{dirty ? "Save your changes, then approve them." : current.send_blocker || "Approved and due. Ready to send."}</p>
        </>}
    </>}

    <details>
      <summary>Log a reply by hand</summary>
      <div className="proposal-actions">
        <select aria-label="Kind" value={kind} onChange={e => setKind(e.target.value as Reply["kind"])}>
          <option value="reply">Reply</option><option value="opt_out">Opt-out</option><option value="bounce">Bounce</option>
        </select>
        {kind === "reply" && <select aria-label="Outcome" value={outcome} onChange={e => setOutcome(e.target.value)}>
          <option value="interested">Interested</option><option value="not_interested">Not interested</option><option value="other">Other</option>
        </select>}
        <input aria-label="Note" placeholder="Note (optional)" maxLength={1000} value={replyNote} onChange={e => setReplyNote(e.target.value)} />
        <button type="button" className="proposal-secondary" disabled={busy} onClick={() => void act({
          action: "log_reply", kind, outcome: kind === "reply" ? outcome : "", note: replyNote, address: pipeline.first?.to_email || "",
        }, kind === "reply" ? "Reply logged. Follow-ups stopped." : "Logged, and the address is now on the do-not-contact list.").then(() => setReplyNote(""))}>Log</button>
      </div>
    </details>
    {note && <p className="approval-state approval-ok">{note}</p>}
    {error && <p className="proposal-warning">{error}</p>}
    <small>Follow-ups are due {detail.days[0]} and {detail.days[1]} days after the first email and stop at any reply, opt-out or bounce. {detail.outlook.canReadMail
      ? "Use Check replies at the top of this page to read new replies from Outlook."
      : detail.outlook.connected ? "Reconnect Outlook on the Connections page to let Lead Hunter read replies." : "Connect Outlook to read replies automatically, or log them here."}</small>
  </section>;
}
