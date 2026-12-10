"use client";
// Sign in, set up the first owner, or accept an invite (hosted mode).
import { useEffect, useState } from "react";

type Auth = {
  mode: "local" | "hosted"; needs_setup: boolean; user: { email: string } | null;
  invite: { email: string; workspace: string; role: string; has_account: boolean } | null;
};
const inputStyle = { border: "1px solid #dee3e7", borderRadius: 10, padding: "10px 12px", fontSize: 13, width: "100%", marginTop: 4 };

export default function LoginPage() {
  const [auth, setAuth] = useState<Auth | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [setupToken, setSetupToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState("");

  useEffect(() => {
    const token = new URLSearchParams(window.location.search).get("invite") || "";
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the invite once
    setInvite(token);
    void fetch(`/api/auth${token ? `?invite=${encodeURIComponent(token)}` : ""}`, { cache: "no-store" })
      .then(r => r.json()).then((data: Auth) => { setAuth(data); if (data.invite) setEmail(data.invite.email); })
      .catch(() => setError("Could not reach Lead Hunter."));
  }, []);

  async function submit(action: "login" | "setup" | "accept_invite") {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/auth", { method: "POST", headers: { "Content-Type": "application/json", "x-intrigue-local": "1" },
        body: JSON.stringify({ action, email, name, password, setup_token: setupToken, invite }) });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Sign-in failed");
      const next = new URLSearchParams(window.location.search).get("next");
      window.location.assign(next && next.startsWith("/") && !next.startsWith("//") ? next : "/overview");
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const mode = !auth ? null : auth.mode === "local" ? "local" : auth.invite ? "invite" : auth.needs_setup ? "setup" : "login";
  return <main className="main" style={{ maxWidth: 440, margin: "8vh auto", padding: 24 }}>
    <p className="eyebrow">INTRIGUE / LEAD HUNTER</p>
    <h1>{mode === "setup" ? "Set up Lead Hunter" : mode === "invite" ? `Join ${auth?.invite?.workspace}` : "Sign in"}</h1>
    {error && <div role="alert" className="error">{error}</div>}
    {mode === "local" && <p>Lead Hunter is in local mode: it opens only on this PC at <code>http://localhost</code>, with no sign-in. <a href="/overview">Open the dashboard</a>.</p>}
    {mode === "invite" && <p className="muted">You were invited as {auth?.invite?.role} with {auth?.invite?.email}. {auth?.invite?.has_account ? "Enter your password to accept." : "Choose your name and a password."}</p>}
    {mode === "setup" && <p className="muted">Create the first owner account. You need the setup code from the server&apos;s <code>LEAD_HUNTER_SETUP_TOKEN</code>.</p>}
    {mode && mode !== "local" && <form onSubmit={e => { e.preventDefault(); void submit(mode === "setup" ? "setup" : mode === "invite" ? "accept_invite" : "login"); }}>
      {mode === "setup" && <label>Setup code<input style={inputStyle} type="password" value={setupToken} onChange={e => setSetupToken(e.target.value)} autoComplete="off" /></label>}
      <label>Email<input style={inputStyle} type="email" value={email} disabled={mode === "invite"} onChange={e => setEmail(e.target.value)} autoComplete="username" /></label>
      {(mode === "setup" || (mode === "invite" && !auth?.invite?.has_account)) &&
        <label>Your name<input style={inputStyle} value={name} onChange={e => setName(e.target.value)} autoComplete="name" /></label>}
      <label>Password<input style={inputStyle} type="password" value={password} onChange={e => setPassword(e.target.value)}
        autoComplete={mode === "login" || auth?.invite?.has_account ? "current-password" : "new-password"} /></label>
      {mode !== "login" && !auth?.invite?.has_account && <small className="muted">At least 10 characters.</small>}
      <p><button type="submit" className="button-gold" disabled={busy}>{busy ? "Working…" : mode === "setup" ? "Create owner" : mode === "invite" ? "Join" : "Sign in"}</button></p>
    </form>}
  </main>;
}
