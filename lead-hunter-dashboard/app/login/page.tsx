"use client";
// Sign in, set up the first owner, or accept an invite (hosted mode).
import { useEffect, useState } from "react";
import FalconMark from "../components/falcon-mark";

type Auth = {
  mode: "local" | "hosted"; needs_setup: boolean; user: { email: string } | null;
  reset: { email: string } | null; // email "" when the link no longer works
  invite: { email: string; workspace: string; role: string; has_account: boolean } | null;
};

export default function LoginPage() {
  const [auth, setAuth] = useState<Auth | null>(null);
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [setupToken, setSetupToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [invite, setInvite] = useState("");
  const [reset, setReset] = useState("");
  const [show, setShow] = useState(false);
  const [forgot, setForgot] = useState(false);
  const [sent, setSent] = useState(false);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const token = params.get("invite") || "";
    const link = params.get("reset") || "";
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read the invite once
    setInvite(token); setReset(link);
    void fetch(`/api/auth${token ? `?invite=${encodeURIComponent(token)}` : link ? `?reset=${encodeURIComponent(link)}` : ""}`, { cache: "no-store" })
      .then(r => r.json()).then((data: Auth) => { setAuth(data); if (data.invite) setEmail(data.invite.email);
        if (data.reset?.email) setEmail(data.reset.email);
        else if (data.reset) { setForgot(true); setError("This link has expired or was already used. Ask for a new one below."); } })
      .catch(() => setError("Could not reach Lead Hunter."));
  }, []);

  async function submit(action: "login" | "setup" | "accept_invite" | "forgot_password" | "reset_password") {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/auth", { method: "POST", headers: { "Content-Type": "application/json", "x-intrigue-local": "1" },
        body: JSON.stringify({ action, email, name, password, setup_token: setupToken, invite, reset }) });
      const json = await response.json();
      if (!response.ok) throw new Error(json.error || "Sign-in failed");
      if (action === "forgot_password") { setSent(true); return; }
      const next = new URLSearchParams(window.location.search).get("next");
      window.location.assign(next && next.startsWith("/") && !next.startsWith("//") ? next : "/overview");
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  const mode = !auth ? null : auth.mode === "local" ? "local" : auth.invite ? "invite" : auth.needs_setup ? "setup" : auth.reset?.email ? "reset" : forgot ? "forgot" : "login";
  return <main className="auth-page"><div className="auth-card">
    <span className="brand-symbol" aria-hidden="true"><FalconMark/></span>
    <p className="eyebrow">INTRIGUE Lead Hunter</p>
    <h1>{mode === "setup" ? "Set up Lead Hunter" : mode === "invite" ? `Join ${auth?.invite?.workspace}` : mode === "reset" ? "Set a new password" : mode === "forgot" ? "Forgot your password?" : "Sign in"}</h1>
    {error && <div role="alert" className="error">{error}</div>}
    {mode === "local" && <p>Lead Hunter is in local mode: it opens only on this PC at <code>http://localhost</code>, with no sign-in. <a href="/overview">Open the dashboard</a>.</p>}
    {mode === "invite" && <p className="muted">You were invited as {auth?.invite?.role} with {auth?.invite?.email}. {auth?.invite?.has_account ? "Enter your password to accept." : "Choose your name and a password."}</p>}
    {mode === "setup" && <p className="muted">Create the first owner account. You need the setup code from the server&apos;s <code>LEAD_HUNTER_SETUP_TOKEN</code>.</p>}
    {mode === "forgot" && !sent && <p className="muted">Type the email you sign in with. We send you a link to choose a new password.</p>}
    {mode === "forgot" && sent && <div role="status">
      <p>If <strong>{email}</strong> has an account, a link is on its way. It works for 30 minutes.</p>
      <p className="muted">Nothing there after a few minutes? Look in Junk, and check that this is the email you sign in with.</p></div>}
    {mode && mode !== "local" && !(mode === "forgot" && sent) && <form onSubmit={e => { e.preventDefault(); void submit(mode === "setup" ? "setup" : mode === "invite" ? "accept_invite" : mode === "reset" ? "reset_password" : mode === "forgot" ? "forgot_password" : "login"); }}>
      {mode === "setup" && <label>Setup code<input type="password" value={setupToken} onChange={e => setSetupToken(e.target.value)} autoComplete="off" /></label>}
      <label>Email<input type="email" value={email} required disabled={mode === "invite" || mode === "reset"} onChange={e => setEmail(e.target.value)} autoComplete="username" autoCapitalize="none" spellCheck={false} /></label>
      {(mode === "setup" || (mode === "invite" && !auth?.invite?.has_account)) &&
        <label>Your name<input value={name} onChange={e => setName(e.target.value)} autoComplete="name" /></label>}
      {mode !== "forgot" && <><label>{mode === "reset" ? "New password" : "Password"}<input type={show ? "text" : "password"} autoCapitalize="none" autoCorrect="off" spellCheck={false} value={password} onChange={e => setPassword(e.target.value)}
        autoComplete={mode === "login" || auth?.invite?.has_account ? "current-password" : "new-password"} /></label>
        <label className="auth-show"><input type="checkbox" checked={show} onChange={e => setShow(e.target.checked)} /> Show password</label></>}
      {mode !== "login" && mode !== "forgot" && !auth?.invite?.has_account && <small className="muted">At least 10 characters.</small>}
      <p><button type="submit" className="button-gold" disabled={busy}>{busy ? "Working…" : mode === "setup" ? "Create owner" : mode === "invite" ? "Join" : mode === "reset" ? "Save and sign in" : mode === "forgot" ? "Email me a link" : "Sign in"}</button></p>
    </form>}
    {(mode === "login" || mode === "forgot") && <button type="button" className="link-button auth-switch" onClick={() => { setForgot(mode === "login"); setSent(false); setError(""); }}>
      {mode === "login" ? "Forgot password?" : "Back to sign in"}</button>}
  </div></main>;
}
