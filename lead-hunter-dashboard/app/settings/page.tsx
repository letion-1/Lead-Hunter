"use client";
// Workspace settings: switch or create workspaces, the team and roles, this workspace's
// own keys and settings, and the audit log.
import { useCallback, useEffect, useState } from "react";
import ThemePicker from "../components/theme-picker";
import PhoneFold from "../components/phone-fold";
import WorkspaceSidebar from "../components/workspace-sidebar";
import BusinessProfile from "./business-profile";

type Role = "owner" | "admin" | "member" | "viewer";
type Setting = { key: string; label: string; group: string; secret?: boolean; advanced?: boolean; value: string; set: boolean; inherited: string; updated_by: string; updated_at: string };
type Data = {
  workspace: { id: number; slug: string; name: string; role: Role }; mode: "local" | "hosted"; secrets_encrypted: boolean;
  members: { user_id: number; email: string; name: string; role: Role; last_login_at: string }[];
  invites: { email: string; role: Role; expires_at: string }[];
  settings: Setting[]; audit: { id: number; user_email: string; action: string; detail: string; created_at: string }[];
};
type Auth = { user: { email: string } | null; workspaces: { id: number; name: string; role: Role }[] };
const headers = { "Content-Type": "application/json", "x-intrigue-local": "1" };

async function post(url: string, body: object) {
  const response = await fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
  const json = await response.json();
  if (!response.ok) throw new Error(json.error || "Request failed");
  return json;
}

function SettingRow({ s, onSaved, setError }: { s: Setting; onSaved: () => Promise<void>; setError: (e: string) => void }) {
  const [value, setValue] = useState(s.value);
  const [busy, setBusy] = useState(false);
  const save = async (next: string) => {
    setBusy(true); setError("");
    try { await post("/api/workspace", { action: "setting", key: s.key, value: next }); setValue(s.secret ? "" : next); await onSaved(); }
    catch (e) { setError(`${s.label}: ${(e as Error).message}`); } finally { setBusy(false); }
  };
  return <tr>
    <td style={{ width: "34%" }}>{s.label}<br className="wide-only" /><small className="muted wide-only"><code>{s.key}</code></small></td>
    <td>{s.key === "GOOGLE_SERVICE_ACCOUNT_JSON"
      ? <textarea style={{ minHeight: 60 }} value={value} placeholder={s.set ? "Saved. Paste a new key to replace it." : ""} onChange={e => setValue(e.target.value)} />
      : <input type={s.secret ? "password" : "text"} autoComplete="off" value={value}
        placeholder={s.set ? (s.secret ? "Saved (hidden)" : "") : s.inherited ? "Using the server's value" : ""} onChange={e => setValue(e.target.value)} />}</td>
    <td style={{ whiteSpace: "nowrap" }}>
      <button type="button" className="button-secondary" disabled={busy || !value.trim()} onClick={() => void save(value)}>Save</button>{" "}
      {s.set && <button type="button" className="button-secondary" disabled={busy} onClick={() => void save("")}>Clear</button>}
    </td>
  </tr>;
}

export default function SettingsPage() {
  const [data, setData] = useState<Data | null>(null);
  const [auth, setAuth] = useState<Auth | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [inviteEmail, setInviteEmail] = useState("");
  const [inviteRole, setInviteRole] = useState<Role>("member");
  const [link, setLink] = useState("");
  const [newName, setNewName] = useState("");

  const load = useCallback(async () => {
    const [w, a] = await Promise.all([fetch("/api/workspace", { cache: "no-store" }), fetch("/api/auth", { cache: "no-store" })]);
    if (!w.ok) throw new Error((await w.json()).error || "Could not load settings");
    setData(await w.json()); setAuth(await a.json());
  }, []);
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load once
    void load().catch(e => setError((e as Error).message));
  }, [load]);

  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const act = async (url: string, body: object, done = "") => {
    setError(""); setNote("");
    try { const json = await post(url, body); if (done) setNote(done); await load(); return json; }
    catch (e) { setError((e as Error).message); return null; }
  };
  const admin = data && ["owner", "admin"].includes(data.workspace.role);
  const main = (data?.settings || []).filter(s => !s.advanced);
  const more = (data?.settings || []).filter(s => s.advanced);
  const groupsOf = (list: Setting[]) => [...new Set(list.map(s => s.group))];
  const table = (list: Setting[]) => groupsOf(list).map(group => <div key={group}>
    <h3>{group}</h3>
    <table className="discovery-table stack-table"><tbody>{list.filter(s => s.group === group).map(s =>
      <SettingRow key={`${s.key}:${s.updated_at}`} s={s} onSaved={load} setError={setError} />)}</tbody></table>
  </div>);

  return <div className="shell">
    <WorkspaceSidebar />
    <main className="main">
      <header className="topbar compact-topbar"><div>
        <p className="eyebrow">Set up</p>
        <h1>{data?.workspace.name || "Workspace"}</h1>
        <p className="subtitle">{data?.mode === "hosted" ? `Signed in as ${auth?.user?.email} · ${data.workspace.role}` : "Local mode: only this PC, no sign-in."}</p>
      </div><span className="mode-label">{data?.mode === "hosted" ? "Online" : "Local"}</span></header>
      {error && <div role="alert" className="error">{error}</div>}
      {note && <div role="status" className="proposal-success">{note}</div>}

      <PhoneFold label="My business" section><BusinessProfile /></PhoneFold>

      <PhoneFold label="Appearance" section><ThemePicker /></PhoneFold>

      {data?.mode === "hosted" && <PhoneFold label="Your password" section><section className="opp-run">
        <h2>Your password</h2>
        <p className="muted">Changing it signs you out on your other devices.</p>
        <form className="opp-run-controls" onSubmit={async e => { e.preventDefault();
          if (await act("/api/auth", { action: "change_password", current: currentPassword, password: newPassword }, "Password changed.")) { setCurrentPassword(""); setNewPassword(""); } }}>
          <input type="hidden" autoComplete="username" value={auth?.user?.email || ""} readOnly />
          <input className="field-narrow" type="password" autoComplete="current-password" placeholder="Current password" aria-label="Current password" value={currentPassword} onChange={e => setCurrentPassword(e.target.value)} />
          <input className="field-narrow" type="password" autoComplete="new-password" placeholder="New password (at least 10 characters)" aria-label="New password" value={newPassword} onChange={e => setNewPassword(e.target.value)} />
          <button type="submit" className="button-secondary" disabled={!currentPassword || newPassword.length < 10}>Change password</button>
        </form>
        <p><button type="button" className="link-button" onClick={() => void act("/api/auth", { action: "forgot_password", email: auth?.user?.email || "" }, `If Outlook is connected, a link to set a new password is on its way to ${auth?.user?.email}.`)}>I don&apos;t know my current password: email me a link</button></p>
      </section></PhoneFold>}

      <PhoneFold label="Workspaces and sign out" section>
      <section className="opp-run">
        <h2>Workspaces</h2>
        <p className="muted">Each workspace is a separate business with its own prospects, emails, posts, connections and keys. Nothing is shared between them.</p>
        <ol className="approval-history">{auth?.workspaces.map(w => <li key={w.id}>
          <strong>{w.name}</strong> · {w.role}{" "}
          {w.id === data?.workspace.id ? <em>current</em>
            : <button type="button" className="button-secondary" onClick={async () => { if (await act("/api/auth", { action: "switch", workspace_id: w.id })) window.location.reload(); }}>Switch</button>}
        </li>)}</ol>
        <div className="opp-run-controls">
          <input className="field-narrow" placeholder="New workspace name" value={newName} onChange={e => setNewName(e.target.value)} />
          <button type="button" className="button-secondary" disabled={!newName.trim()} onClick={async () => {
            if (await act("/api/auth", { action: "create_workspace", name: newName })) window.location.reload();
          }}>Create workspace</button>
          {admin && <button type="button" className="button-secondary" disabled={!newName.trim()} onClick={() => void act("/api/workspace", { action: "rename", name: newName }, "Renamed.")}>Rename this one</button>}
          {data?.mode === "hosted" && <button type="button" className="button-secondary" onClick={async () => { await post("/api/auth", { action: "logout" }); window.location.assign("/login"); }}>Sign out</button>}
        </div>
      </section>
      </PhoneFold>

      {data?.mode === "hosted" && <PhoneFold label="Team" section><section className="opp-run">
        <h2>Team</h2>
        <p className="muted">Owners and admins manage the team, keys and connections. Members review, approve and send. Viewers can only look.</p>
        <table className="discovery-table stack-table"><thead><tr><th>Person</th><th>Role</th><th>Last sign-in</th><th></th></tr></thead><tbody>
          {data.members.map(m => <tr key={m.user_id}>
            <td>{m.name || m.email}<br /><small className="muted">{m.email}</small></td>
            <td>{admin ? <select value={m.role} onChange={e => void act("/api/workspace", { action: "set_role", user_id: m.user_id, role: e.target.value }, "Role changed.")}>
              {["owner", "admin", "member", "viewer"].map(r => <option key={r} value={r}>{r}</option>)}</select> : m.role}</td>
            <td><span className="phone-only">Last sign-in: </span>{m.last_login_at ? new Date(m.last_login_at).toLocaleString() : "never"}</td>
            <td>{admin && <button type="button" className="button-secondary" onClick={() => {
              if (window.confirm(`Remove ${m.email} from this workspace?`)) void act("/api/workspace", { action: "remove", user_id: m.user_id }, "Removed.");
            }}>Remove</button>}</td>
          </tr>)}
        </tbody></table>
        {admin && <>
          <h3>Invite someone</h3>
          <div className="opp-run-controls">
            <input className="field-narrow" type="email" placeholder="name@company.com" value={inviteEmail} onChange={e => setInviteEmail(e.target.value)} />
            <select value={inviteRole} onChange={e => setInviteRole(e.target.value as Role)}>
              <option value="member">member</option><option value="viewer">viewer</option>{data.workspace.role === "owner" && <option value="admin">admin</option>}
            </select>
            <button type="button" className="button-secondary" disabled={!inviteEmail.trim()} onClick={async () => {
              const json = await act("/api/workspace", { action: "invite", email: inviteEmail, role: inviteRole });
              if (json?.link) { setLink(json.link); setInviteEmail(""); }
            }}>Create invite link</button>
          </div>
          {link && <p>Send this link to them yourself (it works once, for 7 days): <code className="wrap-anywhere">{link}</code></p>}
          {data.invites.length > 0 && <p className="muted">Open invites: {data.invites.map(i => `${i.email} (${i.role})`).join(", ")}</p>}
        </>}
      </section></PhoneFold>}

      {admin && <PhoneFold label="Keys and settings" section><section className="opp-run">
        <h2>Keys and settings for this workspace</h2>
        <p className="muted">These override the server&apos;s <code>.env.local</code> for this workspace only. Saved keys are never shown again{data?.secrets_encrypted ? " and are stored encrypted" : ""}.
          {data && !data.secrets_encrypted && data.mode === "hosted" && " Set LEAD_HUNTER_SECRET_KEY on the server to save keys."}</p>
        {table(main)}
        {more.length > 0 && <details className="settings-more">
          <summary>More settings ({more.length}{more.some(s => s.set || s.inherited) ? `, ${more.filter(s => s.set || s.inherited).length} in use` : ""})</summary>
          <p className="muted">Outlook app, Google Sheets, social accounts, Meta ads, Video studio, AI models and limits. Most of these are already set up or never needed.</p>
          {table(more)}
        </details>}
      </section></PhoneFold>}

      {admin && <section className="opp-run">
        <details className="settings-more">
        <summary><h2 style={{ display: "inline" }}>Audit log</h2></summary>
        <p className="muted">Sign-ins, team and settings changes, and every change made through the dashboard. Approvals, sends and posts also keep their own detailed history.</p>
        <table className="discovery-table stack-table"><thead><tr><th>When</th><th>Who</th><th>What</th><th>Detail</th></tr></thead><tbody>
          {data!.audit.map(a => <tr key={a.id}><td>{new Date(a.created_at).toLocaleString()}</td><td>{a.user_email}</td><td>{a.action}</td><td className="muted">{a.detail}</td></tr>)}
        </tbody></table>
        </details>
      </section>}
    </main>
  </div>;
}
