"use client";
// "Ask Lead Hunter": type what you want in plain words, check the AI's plan, then let it
// search, add and rank the businesses. Nothing is sent to anyone.
import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { Icon } from "./icons";

type Search = { industry: string; city: string; country: string; why: string };
type Plan = { question: string; summary: string; service: string; perSearch: number; searches: Search[]; source: "ai" | "starter"; emailOnly?: boolean };
type SearchState = Search & { state: "waiting" | "searching" | "done" | "failed" | "skipped"; found: number; added: number; message: string };
type Hunt = { id: string; status: "queued" | "running" | "completed" | "failed" | "stopped"; plan: Plan; searches: SearchState[];
  step: string; added: number; known?: number; noEmail?: number; version?: number; researched: number; startedAt: string; finishedAt: string; message: string };
type Status = { hunt: Hunt | null; active: boolean; aiConfigured: boolean; profileReady: boolean; worker: boolean; workerSeen: string };

const EXAMPLES = [
  "For my AI videos, find me clients who are likely to need this",
  "Find real estate agents in Köln who would buy AI property videos",
  "Which businesses in Düsseldorf need better social media videos?",
  "Find real estate agents in the USA who would need AI videos",
];
const STATE_LABEL: Record<SearchState["state"], string> = { waiting: "Waiting", searching: "Searching…", done: "Done", failed: "Failed", skipped: "Skipped" };
// Keep in step with HUNT_VERSION in app/lib/hunt.ts (that file is server-only).
const CURRENT_HUNT = 2;

/** Prospects showing only the businesses this search added. */
export function batchHref(hunt: { startedAt: string; finishedAt: string; plan: { question: string } }): string {
  // A little slack either side: the PC that adds the leads may have a clock a minute or two off.
  const shift = (iso: string, minutes: number) => new Date(Date.parse(iso) + minutes * 60_000).toISOString();
  const query = new URLSearchParams({ from: shift(hunt.startedAt, -2), ...(hunt.finishedAt ? { to: shift(hunt.finishedAt, 2) } : {}), title: hunt.plan.question.slice(0, 120) });
  return `/?${query}`;
}

const headers = { "Content-Type": "application/json", "X-Intrigue-Local": "1" };

async function post(body: unknown) {
  const response = await fetch("/api/hunt", { method: "POST", headers, body: JSON.stringify(body) });
  const result = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(result.error || "Something went wrong. Please try again.");
  return result;
}

export default function AskBox({ compact = false }: { compact?: boolean }) {
  const [question, setQuestion] = useState("");
  const [plan, setPlan] = useState<Plan | null>(null);
  const [status, setStatus] = useState<Status | null>(null);
  const [busy, setBusy] = useState<"" | "plan" | "start" | "stop">("");
  const [error, setError] = useState("");
  const [showLast, setShowLast] = useState(true);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/hunt", { cache: "no-store" });
      if (response.ok) setStatus(await response.json() as Status);
    } catch { /* the box still works without the status */ }
  }, []);
  useEffect(() => {
    const first = setTimeout(() => { void load(); }, 0);
    return () => clearTimeout(first);
  }, [load]);
  const active = Boolean(status?.active);
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => { void load(); }, 5000);
    return () => clearInterval(timer);
  }, [active, load]);

  async function ask(event?: React.FormEvent) {
    event?.preventDefault();
    if (question.trim().length < 3) { setError("Type what kind of clients you are looking for."); return; }
    setBusy("plan"); setError(""); setPlan(null);
    try { setPlan((await post({ action: "plan", question })).plan as Plan); }
    catch (e) { setError(e instanceof Error ? e.message : "The AI could not plan this."); }
    finally { setBusy(""); }
  }
  async function start() {
    if (!plan) return;
    setBusy("start"); setError("");
    try { await post({ action: "start", plan }); setPlan(null); setQuestion(""); setShowLast(true); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not start."); }
    finally { setBusy(""); }
  }
  async function stop() {
    setBusy("stop"); setError("");
    try { await post({ action: "stop" }); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Could not stop."); }
    finally { setBusy(""); }
  }
  const edit = (i: number, patch: Partial<Search>) => setPlan(p => p && { ...p, searches: p.searches.map((s, j) => j === i ? { ...s, ...patch } : s) });
  const remove = (i: number) => setPlan(p => p && { ...p, searches: p.searches.filter((_, j) => j !== i) });
  const add = () => setPlan(p => p && p.searches.length < 6 ? { ...p, searches: [...p.searches, { industry: "", city: p.searches[0]?.city || "Düsseldorf", country: p.searches[0]?.country || "Germany", why: "" }] } : p);

  const hunt = status?.hunt;
  const total = plan ? plan.searches.length * plan.perSearch : 0;

  return <section className={`ask-box${compact ? " ask-box-compact" : ""}`} aria-label="Ask Lead Hunter">
    <div className="ask-head">
      <span className="ask-icon"><Icon name="spark" /></span>
      <div><p className="eyebrow">Ask Lead Hunter</p><h2>Who should I sell to?</h2>
        <p className="subtitle">Ask in your own words. Name a place (a city or a country like the USA) and it searches there; if you name none, it uses your home market. You check the plan, then it finds and ranks them. Nothing is sent.</p></div>
    </div>

    {!active && <form className="ask-form" onSubmit={ask}>
      <textarea value={question} onChange={e => setQuestion(e.target.value)} maxLength={400} rows={2}
        placeholder="For example: for my AI videos, find me clients who are likely to need this"
        onKeyDown={e => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); void ask(); } }} />
      <button className="button-gold" type="submit" disabled={busy !== ""}>{busy === "plan" ? "Thinking…" : <>Ask <Icon name="arrow" size={15} /></>}</button>
    </form>}
    {!active && !plan && <div className="ask-examples">{EXAMPLES.map(text => <button type="button" key={text} onClick={() => setQuestion(text)}>{text}</button>)}</div>}
    {status && !status.profileReady && !plan && !active && <p className="ask-hint">Tip: fill in <Link href="/settings">Settings → My business</Link> first, so the AI knows what you sell.</p>}
    {error && <p className="error" role="alert">{error}</p>}

    {plan && <div className="ask-plan">
      <div className="ask-plan-head"><div><strong>Here is the plan</strong>
        <p>{plan.summary || "These searches fit your question."}</p></div></div>
      <p className="ask-hint">Change anything you like: the industry is what gets typed into Google Maps.</p>
      <div className="ask-rows">
        {plan.searches.map((s, i) => <div className="ask-row" key={i}>
          <label>Industry<input value={s.industry} maxLength={70} onChange={e => edit(i, { industry: e.target.value })} /></label>
          <label>City<input value={s.city} maxLength={70} onChange={e => edit(i, { city: e.target.value })} /></label>
          <label>Country<input value={s.country} maxLength={70} onChange={e => edit(i, { country: e.target.value })} /></label>
          <button type="button" className="ask-remove" onClick={() => remove(i)} aria-label={`Remove ${s.industry} in ${s.city}`}>×</button>
          {s.why && <small className="ask-why">{s.why}</small>}
        </div>)}
      </div>
      <div className="ask-plan-foot">
        {plan.searches.length < 6 && <button type="button" className="button-secondary" onClick={add}>+ Add a search</button>}
        <label className="ask-per">Businesses per search<select value={plan.perSearch} onChange={e => setPlan({ ...plan, perSearch: Number(e.target.value) })}>
          {[10, 20, 30, 50, 100].map(n => <option key={n} value={n}>{n}</option>)}</select></label>
        <label className="ask-per ask-email-only"><input type="checkbox" checked={plan.emailOnly !== false} onChange={e => setPlan({ ...plan, emailOnly: e.target.checked })} /> Only businesses with an email</label>
        <span className="ask-spacer" />
        <button type="button" className="button-secondary" onClick={() => setPlan(null)}>Cancel</button>
        <button type="button" className="button-gold" onClick={() => void start()} disabled={busy !== "" || !plan.searches.length}>
          {busy === "start" ? "Starting…" : <>Find these clients <Icon name="arrow" size={15} /></>}</button>
      </div>
      <p className="ask-hint">Up to {total} businesses. Each search takes a few minutes. New businesses are added to your list{plan.emailOnly !== false ? " (only those with an email)" : ""} and the AI reads their websites to rank them. Ones already in your list are skipped. No emails are written or sent until you do it in Outreach.</p>
    </div>}

    {hunt && (active || showLast) && !plan && <div className={`ask-run ask-run-${hunt.status}`} aria-live="polite">
      <div className="ask-run-head">
        <div><strong>{active ? "Finding clients" : hunt.status === "completed" ? "Search finished" : hunt.status === "stopped" ? "Search stopped" : "Search failed"}</strong>
          <p>{hunt.plan.question ? `“${hunt.plan.question}”` : ""}</p></div>
        {active ? <button type="button" className="button-secondary" onClick={() => void stop()} disabled={busy !== ""}>{busy === "stop" ? "Stopping…" : "Stop after this search"}</button>
          : <button type="button" className="button-secondary" onClick={() => setShowLast(false)}>Hide</button>}
      </div>
      {active && hunt.step && <p className="ask-step"><span className="ask-pulse" />{hunt.step}</p>}
      {active && hunt.status === "queued" && status?.worker && <p className="ask-hint">This runs on your PC. Make sure the Lead Hunter worker window is open there.</p>}
      {status?.worker && hunt.status !== "queued" && (hunt.version || 0) < CURRENT_HUNT && <div className="ask-outdated" role="alert">
        <strong>Your PC worker is out of date.</strong> It ran this search with older code, so it did not apply the newest settings
        {hunt.plan.emailOnly !== false ? <> (such as &ldquo;Only businesses with an email&rdquo;)</> : null}. On your PC, close the worker window, open PowerShell and run:
        <pre>{"cd C:\\Users\\HP\\Projects\\Lead-Hunter\ngit pull\ncd lead-hunter-dashboard\nnpm run worker"}</pre>
        Then search again. In Prospects, the &ldquo;With email&rdquo; tab shows only the leads that have one.
      </div>}
      <ul className="ask-searches">{hunt.searches.map((s, i) => <li key={i} className={`ask-s-${s.state}`}>
        <span className="ask-badge">{STATE_LABEL[s.state]}</span>
        <span><strong>{s.industry}</strong> in {s.city}</span>
        <small>{s.state === "done" ? `${s.added} new${s.message ? ` · ${s.message}` : ""}` : s.state === "failed" ? s.message : ""}</small>
      </li>)}</ul>
      {hunt.message && <p className={hunt.status === "failed" ? "error" : "ask-result"}>{hunt.message}</p>}
      {(hunt.added > 0 || hunt.status === "completed") && <div className="ask-run-foot">
        <span><strong>{hunt.added}</strong> new businesses added{hunt.known ? <> · <strong>{hunt.known}</strong> already known, skipped</> : null}{hunt.noEmail ? <> · <strong>{hunt.noEmail}</strong> without an email, skipped</> : null}</span>
        <span className="ask-run-actions">
          <Link className="button-secondary" href="/opportunities">Top opportunities</Link>
          {hunt.added > 0 && <Link className="button-gold" href={batchHref(hunt)}>See these {hunt.added} leads <Icon name="arrow" size={15} /></Link>}
        </span>
      </div>}
    </div>}
  </section>;
}
