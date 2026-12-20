"use client";

// Websites service, Phase 4: proposals, invoices and monthly care plans for website clients.
// Everything starts as a draft you edit. Approve it, then Send emails its link from your
// Outlook (only when you press Send). An owner who accepts a proposal online becomes Won,
// their care plan starts and the invoice is drafted for you.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import WorkspaceSidebar from "../../components/workspace-sidebar";

type Item = { title: string; detail: string; qty: number; price: number };
type Data = {
  customer: { name: string; company: string; email: string; address: string }; items: Item[]; care: { label: string; monthly: number } | null;
  intro: string; notes: string; vat_rate: number; small_business: boolean; valid_days: number; due_days: number; service_period: string; issue_date: string;
};
type Doc = {
  id: number; lead_number: string; company: string; kind: "proposal" | "invoice"; number: string; status: "DRAFT" | "APPROVED" | "SENT" | "ACCEPTED" | "PAID" | "VOID";
  language: "de" | "en"; data: Data; source: string; sent_to: string; sent_at: string; accepted_at: string; accepted_by: string; paid_at: string; created_at: string;
  hash: string; url: string; live: boolean; blocker: string; totals: { net: number; vat: number; gross: number; monthly: number };
};
type Plan = { lead_number: string; company: string; label: string; monthly: number; active: boolean; started_at: string; last_invoiced: string };
type Candidate = { lead_number: string; company: string; stage: string; asked_at: string; package: string; care: string };
type Payload = { docs: Doc[]; plans: Plan[]; candidates: Candidate[];
  setup: { missing: string; prices: { small: number; medium: number; large: number }; care: number; logo: boolean; uploadedLogo: boolean; sendMode: "live" | "test" } };
type Tab = "open" | "proposal" | "invoice" | "all";

const STATUS: Record<Doc["status"], string> = { DRAFT: "Draft", APPROVED: "Approved, not sent", SENT: "Sent", ACCEPTED: "Accepted", PAID: "Paid", VOID: "Void" };
const STAGE: Record<string, string> = { interested: "Interested", call_booked: "Call booked", won: "Won" };
const eur = (n: number) => new Intl.NumberFormat("de-DE", { style: "currency", currency: "EUR" }).format(n || 0);

const post = async (body: object) => {
  const response = await fetch("/api/websites/clients", { method: "POST", headers: { "Content-Type": "application/json", "x-intrigue-local": "1" }, body: JSON.stringify(body) });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json.error || "Something went wrong.");
  return json;
};

export default function WebsiteClientsPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [tab, setTab] = useState<Tab>("open");
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState<(Data & { language: "de" | "en" }) | null>(null);
  const [busy, setBusy] = useState("");

  const load = useCallback(async () => {
    const response = await fetch("/api/websites/clients", { cache: "no-store" });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(json.error || "Could not load.");
    setData(json as Payload);
  }, []);

  useEffect(() => {
    // Draft this month's care-plan invoices first (safe to repeat), then show everything.
    void post({ action: "care_month" }).then(r => { if (r.made) setNote(`Drafted ${r.made} care-plan invoice${r.made === 1 ? "" : "s"} for this month. Check and approve them below.`); })
      .catch(() => undefined).finally(() => void load().catch(e => setError(e.message)));
  }, [load]);

  async function act(key: string, body: object, done?: string) {
    setBusy(key); setError(""); setNote("");
    try {
      const result = await post(body);
      if (done) setNote(done);
      await load();
      return result;
    } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  }

  function startEdit(doc: Doc) {
    setEditing(doc.id);
    setDraft({ ...doc.data, items: doc.data.items.map(i => ({ ...i })), customer: { ...doc.data.customer }, care: doc.data.care ? { ...doc.data.care } : null, language: doc.language });
  }
  async function saveEdit(doc: Doc) {
    if (!draft) return;
    const result = await act(`save${doc.id}`, { action: "save", id: doc.id, data: draft }, doc.status === "APPROVED" ? "Saved. It changed, so it is a draft again: approve it once more." : "Saved.");
    if (result) { setEditing(null); setDraft(null); }
  }
  async function create(body: object, label: string) {
    const result = await act(label, body);
    if (result?.doc) { setTab("open"); startEdit({ ...result.doc, company: "", hash: "", url: "", live: false, blocker: "", totals: { net: 0, vat: 0, gross: 0, monthly: 0 } }); }
  }
  async function send(doc: Doc) {
    const to = doc.data.customer.email;
    const live = data?.setup.sendMode === "live";
    if (!window.confirm(live ? `Email the link to ${to} now from your Outlook?` : `Send mode is test: the email goes only to your test address, not to ${to}. Send the test?`)) return;
    await act(`send${doc.id}`, { action: "send", id: doc.id }, live ? `Sent to ${to}.` : "Test email sent to your test address. Nothing went to the customer.");
  }
  async function uploadLogo(file: File) {
    setBusy("logo"); setError("");
    try {
      const form = new FormData(); form.append("logo", file);
      const response = await fetch("/api/websites/clients", { method: "POST", headers: { "x-intrigue-local": "1" }, body: form });
      const json = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(json.error || "Could not save the logo.");
      setNote("Logo saved. It is on every proposal and invoice now.");
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(""); }
  }

  const docs = (data?.docs || []).filter(doc => tab === "all" ? true : tab === "open" ? ["DRAFT", "APPROVED", "SENT"].includes(doc.status) : doc.kind === tab);
  const unpaid = (data?.docs || []).filter(d => d.kind === "invoice" && (d.status === "SENT" || d.status === "APPROVED"));
  const monthly = (data?.plans || []).filter(p => p.active).reduce((sum, p) => sum + p.monthly, 0);

  return <div className="shell">
    <WorkspaceSidebar/>
    <main className="main opportunities-main">
      <header className="topbar compact-topbar"><div>
        <p className="eyebrow">Websites service</p>
        <h1>Website clients</h1>
        <p className="subtitle">Proposals, invoices and monthly care plans. Everything starts as a draft for you to check. Approve it, then press Send to email the link from your Outlook. When an owner accepts a proposal online, they become Won, their care plan starts and the invoice is drafted for you.</p>
      </div><span className="mode-label">Sent only when you press Send</span></header>

      <section className="compact-metrics">
        <div className="metric-button"><strong>{(data?.candidates || []).length}</strong><span>Waiting for a proposal</span></div>
        <div className="metric-button"><strong>{unpaid.length}</strong><span>Unpaid invoices ({eur(unpaid.reduce((s, d) => s + (d.data.small_business ? d.totals.net : d.totals.gross), 0))})</span></div>
        <div className="metric-button"><strong>{eur(monthly)}</strong><span>Care plans a month, net</span></div>
      </section>

      {error && <div className="error" role="alert">{error}</div>}
      {note && <div className="notice" role="status">{note}</div>}

      {data && (data.setup.missing || !data.setup.logo) && <section className="opp-run">
        <div>
          <h2>Before your first invoice</h2>
          {data.setup.missing && <p className="muted">{data.setup.missing} German invoices must show your name and address, your tax number, the date, a running number, what you did and when, and the VAT (or the § 19 note if you are a Kleinunternehmer). Lead Hunter adds the rest. This is not legal advice, so check it once with your Steuerberater.</p>}
          {!data.setup.logo && <p className="muted">Add your logo so it is on every proposal and invoice.</p>}
        </div>
        <div className="opp-run-controls">
          <Link className="button-secondary" href="/settings">Open Settings</Link>
        </div>
      </section>}

      <section className="opp-run">
        <div>
          <h2>Waiting for a proposal</h2>
          <p className="muted">Owners who pressed &ldquo;Make this website mine&rdquo;, or whom you marked Interested, Call booked or Won. The proposal is filled in from their answer, with your prices from Settings (now {eur(data?.setup.prices.small || 0)}, {eur(data?.setup.prices.medium || 0)} and {eur(data?.setup.prices.large || 0)}, care plan {eur(data?.setup.care || 0)} a month, all net). Change any line before you approve it.</p>
        </div>
        {!data ? <p className="empty">Loading…</p> : !data.candidates.length ? <p className="muted">Nobody is waiting. When an owner asks for their website, they show up here.</p> :
          <ul className="web-request-list">{data.candidates.map(c => <li key={c.lead_number}>
            <div className="web-request-head"><strong>{c.company}</strong><span className="muted">{c.asked_at ? `Asked ${new Date(c.asked_at).toLocaleDateString()}` : STAGE[c.stage] || ""}</span></div>
            <div className="opp-actions">
              <button type="button" className="button-gold" disabled={!!busy} onClick={() => void create({ action: "propose", lead: c.lead_number }, `p${c.lead_number}`)}>{busy === `p${c.lead_number}` ? "Writing…" : "Make the proposal"}</button>
              <button type="button" className="button-quiet" disabled={!!busy} onClick={() => void create({ action: "invoice", lead: c.lead_number }, `i${c.lead_number}`)}>Invoice without a proposal</button>
            </div>
          </li>)}</ul>}
      </section>

      <div className="opp-filters" role="toolbar" aria-label="Show">
        {(["open", "proposal", "invoice", "all"] as Tab[]).map(value => <button key={value} type="button" className={tab === value ? "active" : ""} onClick={() => setTab(value)}>
          {{ open: "To do", proposal: "Proposals", invoice: "Invoices", all: "All" }[value]}
        </button>)}
      </div>

      {!data ? null : docs.length === 0 ? <p className="empty">Nothing here yet.</p> : <ol className="opp-list">
        {docs.map(doc => {
          const total = doc.data.small_business ? doc.totals.net : doc.totals.gross;
          return <li key={doc.id} className="opp-card client-card">
            <div className="opp-body">
              <div className="opp-head">
                <div>
                  <h3>{doc.kind === "proposal" ? "Proposal" : "Invoice"} {doc.number || <span className="muted">(number when approved)</span>} · {doc.company}</h3>
                  <p className="muted">
                    <span className={`opp-chip client-${doc.status.toLowerCase()}`}>{STATUS[doc.status]}</span>
                    {eur(total)}{doc.data.small_business ? "" : " incl. VAT"}{doc.kind === "proposal" && doc.data.care ? ` + ${eur(doc.data.care.monthly)} a month` : ""}
                    {doc.source.startsWith("care:") ? " · care plan" : ""}
                    {doc.sent_at ? ` · sent ${new Date(doc.sent_at).toLocaleDateString()}` : ""}
                    {doc.accepted_at ? ` · accepted ${new Date(doc.accepted_at).toLocaleDateString()}${doc.accepted_by ? ` by ${doc.accepted_by}` : ""}` : ""}
                    {doc.paid_at ? ` · paid ${new Date(doc.paid_at).toLocaleDateString()}` : ""}
                  </p>
                </div>
              </div>
              {doc.status === "DRAFT" && doc.blocker && editing !== doc.id && <p className="muted">Before you can approve it: {doc.blocker}</p>}

              {editing === doc.id && draft && <DocEditor kind={doc.kind} value={draft} onChange={setDraft}/>}

              <div className="opp-actions">
                {editing === doc.id ? <>
                  <button type="button" className="button-gold" disabled={!!busy} onClick={() => void saveEdit(doc)}>Save</button>
                  <button type="button" className="button-quiet" onClick={() => { setEditing(null); setDraft(null); }}>Cancel</button>
                </> : <>
                  <a className="button-secondary" href={`/api/websites/clients?preview=${doc.id}`} target="_blank" rel="noreferrer">Look at it</a>
                  {["DRAFT", "APPROVED"].includes(doc.status) && <button type="button" className="button-quiet" onClick={() => startEdit(doc)}>Edit</button>}
                  {doc.status === "DRAFT" && <button type="button" className="button-gold" disabled={!!busy || !!doc.blocker}
                    onClick={() => void act(`a${doc.id}`, { action: "approve", id: doc.id, hash: doc.hash }, doc.kind === "invoice" ? "Approved. It has its invoice number now." : "Approved. Its link works now.")}>Approve</button>}
                  {doc.live && ["APPROVED", "SENT"].includes(doc.status) && <button type="button" className="button-gold" disabled={!!busy || !doc.data.customer.email} title={doc.data.customer.email ? "" : "Add the customer's email first"}
                    onClick={() => void send(doc)}>{busy === `send${doc.id}` ? "Sending…" : doc.status === "SENT" ? "Send again" : `Send to ${doc.data.customer.email || "…"}`}</button>}
                  {doc.live && <button type="button" className="button-quiet" onClick={() => void navigator.clipboard.writeText(doc.url).then(() => setNote("Link copied. Anyone with it can open this document."))}>Copy link</button>}
                  {doc.kind === "invoice" && ["APPROVED", "SENT"].includes(doc.status) && <button type="button" className="button-quiet" disabled={!!busy} onClick={() => void act(`pd${doc.id}`, { action: "paid", id: doc.id }, "Marked as paid.")}>Mark paid</button>}
                  {doc.kind === "proposal" && doc.status === "ACCEPTED" && <button type="button" className="button-quiet" disabled={!!busy} onClick={() => void act(`if${doc.id}`, { action: "invoice_from", id: doc.id }, "The invoice is drafted below.")}>Its invoice</button>}
                  {doc.status === "DRAFT" && !(doc.kind === "invoice" && doc.number) ? <button type="button" className="button-quiet" disabled={!!busy} onClick={() => { if (window.confirm("Delete this draft?")) void act(`d${doc.id}`, { action: "delete", id: doc.id }, "Deleted."); }}>Delete</button>
                    : !["PAID", "VOID"].includes(doc.status) && <button type="button" className="button-quiet" disabled={!!busy} onClick={() => { if (window.confirm("Void it? Its link stops working. Invoice numbers are kept, so there are no gaps.")) void act(`v${doc.id}`, { action: "void", id: doc.id }, "Voided."); }}>Void</button>}
                </>}
              </div>
            </div>
          </li>;
        })}
      </ol>}

      <section className="opp-run">
        <div>
          <h2>Care plans</h2>
          <p className="muted">Hosting, updates and small changes for a monthly fee. A plan starts when the owner accepts a proposal with one. On the first visit each month, this page drafts that month&apos;s invoice for every active plan, for you to approve and send.</p>
        </div>
        {!data?.plans.length ? <p className="muted">No care plans yet.</p> : <ul className="web-request-list">{data.plans.map(plan => <li key={plan.lead_number}>
          <div className="web-request-head"><strong>{plan.company}</strong><span className="muted">{plan.active ? "Active" : "Paused"} · since {new Date(plan.started_at).toLocaleDateString()}{plan.last_invoiced ? ` · last invoice ${plan.last_invoiced}` : ""}</span></div>
          <div className="opp-actions">
            <label className="opp-check">Per month (net, EUR)
              <input type="number" min={0} step="1" defaultValue={plan.monthly} style={{ width: 90 }}
                onBlur={e => { const value = Number(e.target.value); if (value !== plan.monthly) void act(`c${plan.lead_number}`, { action: "care", lead: plan.lead_number, monthly: value }, "Care plan price saved. It applies from the next invoice."); }}/>
            </label>
            <button type="button" className="button-quiet" disabled={!!busy} onClick={() => void act(`c${plan.lead_number}`, { action: "care", lead: plan.lead_number, active: !plan.active }, plan.active ? "Paused. No more monthly invoices until you resume it." : "Resumed.")}>{plan.active ? "Pause" : "Resume"}</button>
          </div>
        </li>)}</ul>}
      </section>

      <section className="opp-run">
        <div>
          <h2>Your logo</h2>
          <p className="muted">Shown at the top of every proposal and invoice. PNG with a transparent background works best (under 400 KB). {data?.setup.uploadedLogo ? "Your uploaded logo is used." : data?.setup.logo ? "The INTRIGUE Studios logo is used." : "No logo yet: your business name is shown in letters."}</p>
        </div>
        <div className="opp-run-controls">
          <label className="button-secondary">{busy === "logo" ? "Saving…" : "Upload a logo"}
            <input type="file" accept="image/png,image/jpeg,image/webp" hidden onChange={e => { const file = e.target.files?.[0]; if (file) void uploadLogo(file); e.target.value = ""; }}/>
          </label>
          {data?.setup.uploadedLogo && <button type="button" className="button-quiet" disabled={!!busy} onClick={() => void act("rl", { action: "remove_logo" }, "Your uploaded logo was removed.")}>Remove uploaded logo</button>}
        </div>
      </section>
    </main>
  </div>;
}

function DocEditor({ kind, value, onChange }: { kind: Doc["kind"]; value: Data & { language: "de" | "en" }; onChange: (v: Data & { language: "de" | "en" }) => void }) {
  const set = (patch: Partial<Data & { language: "de" | "en" }>) => onChange({ ...value, ...patch });
  const setCustomer = (patch: Partial<Data["customer"]>) => set({ customer: { ...value.customer, ...patch } });
  const setItem = (index: number, patch: Partial<Item>) => set({ items: value.items.map((item, i) => i === index ? { ...item, ...patch } : item) });
  return <div className="client-editor">
    <div className="client-grid">
      <label>Business<input value={value.customer.company} onChange={e => setCustomer({ company: e.target.value })}/></label>
      <label>Contact person<input value={value.customer.name} onChange={e => setCustomer({ name: e.target.value })}/></label>
      <label>Email<input type="email" value={value.customer.email} onChange={e => setCustomer({ email: e.target.value })}/></label>
      <label>Language<select value={value.language} onChange={e => set({ language: e.target.value as "de" | "en" })}><option value="de">German</option><option value="en">English</option></select></label>
      <label className="wide">Address<textarea rows={2} value={value.customer.address} onChange={e => setCustomer({ address: e.target.value })}/></label>
    </div>
    <label className="wide">Opening text<textarea rows={2} value={value.intro} onChange={e => set({ intro: e.target.value })}/></label>
    <table className="client-items"><thead><tr><th>What</th><th>Details</th><th>Qty</th><th>Price (net)</th><th/></tr></thead><tbody>
      {value.items.map((item, index) => <tr key={index}>
        <td><input value={item.title} onChange={e => setItem(index, { title: e.target.value })}/></td>
        <td><textarea rows={2} value={item.detail} onChange={e => setItem(index, { detail: e.target.value })}/></td>
        <td><input type="number" min={1} step="1" value={item.qty} onChange={e => setItem(index, { qty: Number(e.target.value) })} style={{ width: 64 }}/></td>
        <td><input type="number" min={0} step="1" value={item.price} onChange={e => setItem(index, { price: Number(e.target.value) })} style={{ width: 100 }}/></td>
        <td><button type="button" className="button-quiet" onClick={() => set({ items: value.items.filter((_, i) => i !== index) })}>Remove</button></td>
      </tr>)}
    </tbody></table>
    <button type="button" className="button-quiet" onClick={() => set({ items: [...value.items, { title: "", detail: "", qty: 1, price: 0 }] })}>Add a line</button>
    <div className="client-grid">
      {kind === "proposal" ? <>
        <label>Care plan per month (net, 0 = none)<input type="number" min={0} step="1" value={value.care?.monthly || 0}
          onChange={e => { const monthly = Number(e.target.value); set({ care: monthly > 0 ? { label: value.care?.label || (value.language === "de" ? "Website-Pflege: Hosting, Updates, kleine Änderungen" : "Website care: hosting, updates, small changes"), monthly } : null }); }}/></label>
        {value.care && <label>Care plan name<input value={value.care.label} onChange={e => set({ care: { ...value.care!, label: e.target.value } })}/></label>}
        <label>Valid for (days)<input type="number" min={1} value={value.valid_days} onChange={e => set({ valid_days: Number(e.target.value) })}/></label>
      </> : <>
        <label>When the work was done (service period)<input value={value.service_period} placeholder={value.language === "de" ? "z. B. Januar 2027" : "e.g. January 2027"} onChange={e => set({ service_period: e.target.value })}/></label>
        <label>Days to pay<input type="number" min={0} value={value.due_days} onChange={e => set({ due_days: Number(e.target.value) })}/></label>
      </>}
      <label>VAT %<input type="number" min={0} max={30} value={value.vat_rate} disabled={value.small_business} onChange={e => set({ vat_rate: Number(e.target.value) })}/></label>
      <label className="opp-check"><input type="checkbox" checked={value.small_business} onChange={e => set({ small_business: e.target.checked })}/> No VAT (§ 19 Kleinunternehmer)</label>
    </div>
    <label className="wide">Notes<textarea rows={3} value={value.notes} onChange={e => set({ notes: e.target.value })}/></label>
  </div>;
}
