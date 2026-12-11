"use client";
// Connections: Outlook (Microsoft sign-in), Google Sheets sync, sending mode, and the
// do-not-contact list.
import { useEffect, useState } from "react";
import WorkspaceSidebar from "../components/workspace-sidebar";

type Status = {
  outlook: { configured: boolean; account: string; connected: boolean; browser: boolean; redirectUri: string; ownApp: boolean; adminConsentUrl: string };
  sheets: { configured: boolean; serviceAccount: string; sheetId: string };
  sending: { mode: "live" | "test"; dailyLimit: number; testRecipient: string };
};
type Entry = { value: string; kind: string; reason: string; lead_number: string; added_by: string; added_at: string };
type SignIn = { device_code: string; user_code: string; verification_uri: string; interval: number };

const headers = { "Content-Type": "application/json", "x-intrigue-local": "1" };

async function post(url: string, body: object) {
  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || "Request failed");
  return json;
}

export default function ConnectionsPage() {
  const [status, setStatus] = useState<Status | null>(null);
  const [entries, setEntries] = useState<Entry[]>([]);
  const [signIn, setSignIn] = useState<SignIn | null>(null);
  const [note, setNote] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [value, setValue] = useState("");
  const [reason, setReason] = useState("");

  async function load() {
    const [s, d] = await Promise.all([fetch("/api/connections", { cache: "no-store" }), fetch("/api/do-not-contact", { cache: "no-store" })]);
    if (s.ok) setStatus(await s.json());
    if (d.ok) setEntries((await d.json()).entries);
  }
  // eslint-disable-next-line react-hooks/set-state-in-effect -- loading data once on mount
  useEffect(() => { void load().catch(e => setError(String(e))); }, []);

  // Back from Microsoft's sign-in page: show how it went, then tidy the address bar.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const ok = params.get("outlook");
    const failed = params.get("outlook_error");
    if (!ok && !failed) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time message from the sign-in redirect
    if (ok) setNote(`Outlook connected as ${ok}.`); else setError(`Outlook was not connected: ${failed}`);
    window.history.replaceState(null, "", "/connections");
  }, []);

  async function connectOutlook() {
    const json = await post("/api/connections", { action: "outlook_start" });
    if (json.kind === "redirect" && typeof json.url === "string" && json.url.startsWith("https://login.microsoftonline.com/")) {
      window.location.assign(json.url);
      return;
    }
    setSignIn(json);
  }

  // While a Microsoft sign-in is open, ask every few seconds whether it has finished.
  useEffect(() => {
    if (!signIn) return;
    const timer = window.setInterval(async () => {
      try {
        const json = await post("/api/connections", { action: "outlook_poll", device_code: signIn.device_code });
        if (json.result === "pending") return;
        setSignIn(null); setStatus(json);
        if (json.result === "connected") setNote(`Outlook connected as ${json.outlook.account}.`);
        else setError(json.result === "declined" ? "The sign-in was declined." : "The sign-in code expired. Start again.");
      } catch (e) { setSignIn(null); setError((e as Error).message); }
    }, Math.max(5, signIn.interval) * 1000);
    return () => window.clearInterval(timer);
  }, [signIn]);

  async function run(work: () => Promise<void>) {
    setBusy(true); setError(""); setNote("");
    try { await work(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return <div className="shell">
    <WorkspaceSidebar />
    <main className="main">
      <header className="topbar compact-topbar"><div>
        <p className="eyebrow">Set up</p>
        <h1>Connections</h1>
        <p className="subtitle">Outlook for sending approved emails, Google Sheets for a shared copy of your pipeline, and the do-not-contact list.</p>
      </div><span className="mode-label">{status?.sending.mode === "live" ? "Live sending" : "Test mode"}</span></header>
      {error && <div role="alert" className="error">{error}</div>}
      {note && <div role="status" className="proposal-success">{note}</div>}

      <section className="opp-run">
        <div>
          <h2>Outlook</h2>
          {!status ? <p className="muted">Loading…</p> : !status.outlook.configured
            ? <p className="muted">Outlook is not available yet: Lead Hunter&apos;s Microsoft app has not been added on the server. Ask the person who runs Lead Hunter. (Advanced: you can use your own Azure app instead, under Outlook on the <a href="/settings">Settings</a> page.)</p>
            : status.outlook.connected
              ? <p className="muted">Connected as <strong>{status.outlook.account || "your account"}</strong>. Emails go out from this mailbox and appear in Sent Items. Nothing is sent unless you approve a draft and click Send on it.</p>
              : <>
                <p className="muted">Not connected. Click Connect Outlook and sign in on Microsoft&apos;s own page, with a work (Microsoft 365) or personal (Outlook.com) account. Lead Hunter never sees your password. It can send mail you approve, read replies to find answers and opt-outs, and read your name.</p>
                {status.outlook.adminConsentUrl && <p className="muted"><small>Company account and Microsoft says &ldquo;Need admin approval&rdquo;? Your company only lets its IT admin approve apps. Send them this link; they open it once and approve Lead Hunter for your company: <a href={status.outlook.adminConsentUrl} target="_blank" rel="noreferrer">admin approval link</a>. <button type="button" className="button-secondary" onClick={() => void navigator.clipboard?.writeText(status.outlook.adminConsentUrl).then(() => setNote("Admin approval link copied."))}>Copy link</button></small></p>}
                {status.outlook.browser && status.outlook.ownApp && <p className="muted"><small>Your own Azure app needs this redirect URI (Authentication, platform Web): <code>{status.outlook.redirectUri}</code></small></p>}
              </>}
          {signIn && <p>Open <a href={signIn.verification_uri} target="_blank" rel="noreferrer">{signIn.verification_uri}</a> and enter the code <strong className="big-code">{signIn.user_code}</strong>. This page updates when you are done.</p>}
        </div>
        <div className="opp-run-controls">
          {status?.outlook.configured && !status.outlook.connected && !signIn &&
            <button type="button" className="button-gold" disabled={busy} onClick={() => void run(connectOutlook)}>Connect Outlook</button>}
          {status?.outlook.connected &&
            <button type="button" className="button-secondary" disabled={busy} onClick={() => {
              if (!window.confirm(`Send one test email to your own mailbox ${status.outlook.account}? Nobody else receives it.`)) return;
              void run(async () => { const json = await post("/api/connections", { action: "outlook_test" }); setStatus(json); setNote(`Test email sent to ${json.tested}. Check your inbox.`); });
            }}>Send me a test email</button>}
          {status?.outlook.connected &&
            <button type="button" className="button-secondary" disabled={busy} onClick={() => void run(async () => { setStatus(await post("/api/connections", { action: "outlook_disconnect" })); setNote("Outlook disconnected."); })}>Disconnect</button>}
        </div>
        {status && <small className="muted">
          {status.sending.mode === "live"
            ? `Live sending is on. Each email still goes out only when you click Send on it. At most ${status.sending.dailyLimit} emails a day.`
            : status.sending.testRecipient
              ? `Test mode: Send delivers only to your test address ${status.sending.testRecipient}.`
              : "Test mode: Send only writes to the log. To email prospects for real, set Send mode to live on the Settings page."}
        </small>}
      </section>

      <section className="opp-run">
        <div>
          <h2>Google Sheets</h2>
          {!status ? null : status.sheets.configured
            ? <p className="muted">Writes four tabs (Prospects, Send log, Replies, Do not contact) to your sheet. Each sync replaces those tabs; edits made in the sheet are not read back.
              {status.sheets.serviceAccount && <> Share the sheet with <code>{status.sheets.serviceAccount}</code> as an editor.</>}</p>
            : <p className="muted">Not set up. Add the service account key and the sheet link on the <a href="/settings">Settings</a> page, or in <code>.env.local</code>. See the README.</p>}
        </div>
        <div className="opp-run-controls">
          {status?.sheets.configured && <>
            <button type="button" className="button-gold" disabled={busy} onClick={() => void run(async () => {
              const json = await post("/api/connections", { action: "sheets_sync" });
              setNote(`Sheet updated: ${json.synced.map((t: { tab: string; rows: number }) => `${t.tab} (${t.rows})`).join(", ")}.`);
            })}>{busy ? "Syncing…" : "Sync now"}</button>
            <a className="button-secondary" href={`https://docs.google.com/spreadsheets/d/${status.sheets.sheetId}`} target="_blank" rel="noreferrer">Open sheet</a>
          </>}
        </div>
      </section>

      <section className="opp-run">
        <div>
          <h2>Do not contact</h2>
          <p className="muted">These addresses and domains are never emailed. Add anyone who replies &ldquo;unsubscribe&rdquo; or asks not to be contacted; a domain blocks the whole company.</p>
        </div>
        <form className="opp-run-controls" onSubmit={e => { e.preventDefault(); void run(async () => {
          const json = await post("/api/do-not-contact", { action: "add", value, reason });
          setEntries(json.entries); setValue(""); setReason(""); setNote(`${json.entry.value} added.`);
        }); }}>
          <input aria-label="Email or domain" placeholder="name@company.de or company.de" value={value} onChange={e => setValue(e.target.value)} />
          <input aria-label="Reason" placeholder="Reason (optional)" maxLength={300} value={reason} onChange={e => setReason(e.target.value)} />
          <button type="submit" className="button-gold" disabled={busy || !value.trim()}>Add</button>
        </form>
        {entries.length === 0 ? <small className="muted">The list is empty.</small> : <ol className="approval-history">
          {entries.map(entry => <li key={entry.value}>
            <strong>{entry.value}</strong> · {entry.kind} · {entry.reason || "no reason"} · {entry.added_by} · {new Date(entry.added_at).toLocaleDateString()}{" "}
            <button type="button" className="button-secondary" disabled={busy} onClick={() => {
              if (!window.confirm(`Remove ${entry.value} from the do-not-contact list? They could be emailed again.`)) return;
              void run(async () => { setEntries((await post("/api/do-not-contact", { action: "remove", value: entry.value })).entries); });
            }}>Remove</button>
          </li>)}
        </ol>}
      </section>
    </main>
  </div>;
}
