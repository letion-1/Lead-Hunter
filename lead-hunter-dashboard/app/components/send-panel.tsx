"use client";
// Send one approved first email. Every send asks for confirmation of the recipient and
// the exact text; the server re-checks approval, the do-not-contact list and the limits.
import { useEffect, useState } from "react";

type LogRow = { id: number; to_email: string; mode: "live" | "test"; status: "sent" | "failed" | "blocked"; detail: string; created_at: string };
type SendState = {
  mode: "live" | "test"; testRecipient: string; dailyLimit: number; sentToday: number;
  outlook: { configured: boolean; account: string }; email: string; sentAt: string; blocker: string | null; log: LogRow[];
};

const headers = { "Content-Type": "application/json", "x-intrigue-local": "1" };

export default function SendPanel({ leadNumber, company, subject, approved, dirty, contentHash }: {
  leadNumber: string; company: string; subject: string; approved: boolean; dirty: boolean; contentHash: string;
}) {
  const [state, setState] = useState<SendState | null>(null);
  const [to, setTo] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  async function load(address?: string) {
    const query = new URLSearchParams({ lead: leadNumber, ...(address !== undefined ? { to: address } : {}) });
    const response = await fetch(`/api/send?${query}`, { cache: "no-store" });
    const json = await response.json();
    if (!response.ok) { setError(json.error || "Could not load the send state."); return; }
    setState(json);
    if (address === undefined) setTo(json.email || "");
  }

  // The parent remounts this panel (key) when the prospect or the draft changes.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- loading data once on mount
    void load().catch(e => setError(String(e)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function send() {
    if (!state) return;
    const where = state.mode === "live"
      ? `Send this email now from ${state.outlook.account || "your Outlook"} to ${to}?`
      : state.testRecipient
        ? `Test mode: send this email to your test address ${state.testRecipient} only (not to ${to})?`
        : `Test mode: log this email to ${to} without sending anything?`;
    if (!window.confirm(`${where}\n\nCompany: ${company}\nSubject: ${subject}\n\nThis sends the approved text exactly as shown.`)) return;
    setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch("/api/send", { method: "POST", headers,
        body: JSON.stringify({ lead_number: leadNumber, to, content_hash: contentHash, confirm: true }) });
      const json = await response.json();
      if (!response.ok) setError(json.error || "Sending failed.");
      else setMessage(json.entry.detail);
      await load(to);
    } finally {
      setBusy(false);
    }
  }

  async function optOut() {
    const value = window.prompt(`Add to the do-not-contact list. Enter the address, or the domain to block the whole company:`, to);
    if (!value) return;
    const response = await fetch("/api/do-not-contact", { method: "POST", headers,
      body: JSON.stringify({ action: "add", value, reason: "Opted out", lead_number: leadNumber }) });
    const json = await response.json();
    if (!response.ok) setError(json.error || "Could not add it.");
    else { setMessage(`${json.entry.value} will never be emailed.`); await load(to); }
  }

  if (!state) return null;
  const blocked = !approved || dirty || Boolean(state.blocker) || busy;
  return <section className="approval-panel" aria-label="Send">
    <h3>Send {state.mode === "live" ? "" : <span className="status-pill status-evidence_only">Test mode</span>}</h3>
    {state.sentAt
      ? <p className="approval-state approval-ok">Emailed on {new Date(state.sentAt).toLocaleString()}.</p>
      : <>
        <label>Send to
          <input type="email" maxLength={254} value={to} placeholder="name@company.de"
            onChange={e => setTo(e.target.value)} onBlur={() => void load(to)} />
        </label>
        <p className="approval-state">{!approved ? "Approve the draft before sending." : dirty ? "Save and approve your changes first."
          : state.blocker || (state.mode === "live" ? `Ready to send from ${state.outlook.account}.` : "Ready. Test mode sends nothing to the prospect.")}</p>
        <button type="button" className="proposal-primary" disabled={blocked} onClick={() => void send()}>
          {busy ? "Sending..." : state.mode === "live" ? "Send email" : "Test send"}
        </button>
      </>}
    <button type="button" className="proposal-secondary" onClick={() => void optOut()}>They opted out</button>
    {message && <p className="approval-state approval-ok">{message}</p>}
    {error && <p className="proposal-warning">{error}</p>}
    <small>
      {state.mode === "live" ? `Live sending from Outlook. ${state.sentToday} of ${state.dailyLimit} sent today. ` : "Test mode: set Send mode to live on the Settings page to send for real. "}
      Each prospect gets one first email; follow-ups come later. Every attempt is logged.
    </small>
    {state.log.length > 0 && <ol className="approval-history">
      {state.log.slice(0, 6).map(row => <li key={row.id}>
        <strong>{row.mode === "test" ? "Test " : ""}{row.status}</strong> · {new Date(row.created_at).toLocaleString()} · {row.to_email} · {row.detail}
      </li>)}
    </ol>}
  </section>;
}
