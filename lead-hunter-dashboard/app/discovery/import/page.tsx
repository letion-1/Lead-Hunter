"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import WorkspaceSidebar from "../../components/workspace-sidebar";
import { usableEmails } from "../../lib/email-quality";

type Candidate = {
  key: string;
  company: string;
  category: string;
  address: string;
  website: string;
  phone: string;
  // INTRIGUE_DISCOVERY_EMAIL_V1
  email?: string;
  emails?: string;
  email_status?: string;
  import_status: "NEW" | "EXISTING" | "POSSIBLE_DUPLICATE";
  match_reason: string;
};
type Preview = {
  job: { id: string; city: string; country: string; industry: string };
  candidates: Candidate[];
  importedCount: number;
};

export default function DiscoveryImportPage() {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [importedJob, setImportedJob] = useState("");
  // On by default: most people only want businesses they can email.
  const [emailOnly, setEmailOnly] = useState(true);
  const bestEmail = (row: Candidate) => usableEmails([row.email, row.emails].filter(Boolean).join("; "), row.website)[0] || "";

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/discovery/import", { cache: "no-store" });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Could not load discovered leads");
      setPreview(json);
      setSelected([]);
      setError("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import preview unavailable");
    }
  }, []);
  useEffect(() => { void load(); }, [load]);

  const shownRows = useMemo(() => (preview?.candidates || []).filter(c => !emailOnly || bestEmail(c)), [preview, emailOnly]); // eslint-disable-line react-hooks/exhaustive-deps
  const withEmail = (preview?.candidates || []).filter(c => bestEmail(c)).length;
  const newLeads = useMemo(() => shownRows.filter(c => c.import_status === "NEW"), [shownRows]);
  const possible = preview?.candidates.filter(c => c.import_status === "POSSIBLE_DUPLICATE").length || 0;
  const existing = preview?.candidates.filter(c => c.import_status === "EXISTING").length || 0;

  function toggle(key: string) {
    setSelected(old => old.includes(key) ? old.filter(x => x !== key) : [...old, key]);
  }

  async function importSelected() {
    if (!preview || selected.length === 0) return;
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const response = await fetch("/api/discovery/import", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Intrigue-Local": "1" },
        body: JSON.stringify({ job_id: preview.job.id, keys: selected }),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "Import failed");
      const next = result.research === "started"
        ? " Website research and ranking started; results appear on Top opportunities."
        : result.research === "busy"
          ? " A research run is already going; start another from Top opportunities when it finishes."
          : " Run research from Top opportunities to rank them.";
      setMessage(`Imported ${result.imported} new leads.` + next);
      setImportedJob(preview.job.id);
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="shell">
      <WorkspaceSidebar />
      <main className="main">
        <header className="topbar"><div>
          <p className="eyebrow">Find</p>
          <h1>Import prospects</h1>
          <p className="subtitle">Review the latest discoveries, exclude duplicates and add only the businesses you choose.</p>
        </div><div className="mode-label">Manual import</div></header>
        {error && <div className="error" role="alert">{error}</div>}
        {message && <p className="import-success" role="status">{message} <a href={importedJob ? `/?job=${encodeURIComponent(importedJob)}` : "/"}>See the leads you imported →</a></p>}
        {!preview ? <section className="discovery-card">Loading the latest successful discovery export...</section> : <>
          <section className="metrics import-metrics">
            <div className="metric"><span>Export candidates</span><strong>{preview.candidates.length}</strong><small>Latest discovery search</small></div>
            <div className="metric"><span>Already present</span><strong>{existing}</strong><small>Locked against re-import</small></div>
            <div className="metric"><span>Possible duplicates</span><strong>{possible}</strong><small>Require manual comparison</small></div>
            <div className="metric"><span>New prospects</span><strong>{newLeads.length}</strong><small>Eligible for import</small></div>
          </section>
          <section className="discovery-card">
            <div className="import-heading"><div>
              <h2>{preview.job.industry} in {preview.job.city}, {preview.job.country}</h2>
              <p className="subtitle">Existing and possible-duplicate records cannot be imported automatically. Imported leads are researched and ranked automatically. Nothing is sent.</p>
            </div><a href="/discovery" className="import-back">Back to Discovery</a></div>
            <div className="import-toolbar">
              <label className="import-email-only"><input type="checkbox" checked={emailOnly} disabled={busy}
                onChange={e => { setEmailOnly(e.target.checked); setSelected([]); }} /> Only businesses with an email ({withEmail} of {preview.candidates.length})</label>
              <label><input type="checkbox" disabled={busy || !newLeads.length} checked={newLeads.length > 0 && selected.length === newLeads.length}
                onChange={event => setSelected(event.target.checked ? newLeads.map(row => row.key) : [])} /> Select all new ({newLeads.length})</label>
              <button className="discovery-start" type="button" disabled={busy || selected.length === 0} onClick={() => void importSelected()}>
                {busy ? "Importing..." : `Import selected (${selected.length})`}
              </button>
            </div>
            <div className="discovery-table-scroll"><table className="discovery-table"><thead><tr><th>Import</th><th>Company</th><th>Category</th><th>Website</th><th>Published email</th><th>Match status</th></tr></thead><tbody>
              {shownRows.map(row => <tr key={row.key}>
                <td><input type="checkbox" aria-label={`Import ${row.company}`} disabled={busy || row.import_status !== "NEW"} checked={selected.includes(row.key)} onChange={() => toggle(row.key)} /></td>
                <td><strong>{row.company}</strong><div className="import-subline">{row.address || "Address not listed"}</div></td>
                <td>{row.category || "Unknown"}</td>
                <td>{row.website ? <span title={row.website}>{row.website.length > 32 ? row.website.slice(0, 32) + "..." : row.website}</span> : "Not listed"}</td>
                <td>{bestEmail(row) ? <span className="discovery-email-value" title={row.emails || row.email}>{bestEmail(row)}</span> : <span className="discovery-email-empty">{row.email ? "Only a website-software address" : row.email_status === "no_website" ? "No website" : row.email_status === "not_found" ? "Not found" : "Not scanned"}</span>}</td>
                <td><span className={`import-status import-${row.import_status.toLowerCase()}`}>{row.import_status.replaceAll("_", " ")}</span><div className="import-subline">{row.match_reason}</div></td>
              </tr>)}
            </tbody></table></div>
            <p className="discovery-note">New leads are added to the Lead Hunter database alongside the existing prospects. Imported records start as pending, unresearched, and not approved for contact.</p>
          </section>
        </>}
      </main>
    </div>
  );
}
