"use client";

// Websites service: find local businesses that need a new website, rank them, make a demo
// website for each, and write the website email that links it. Separate from AI video.
// Nothing is sent from this page: emails wait on Outreach for a person to approve them.
import { useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import PhoneFold from "../components/phone-fold";
import HeroVideos from "./hero-videos";
import WorkspaceSidebar from "../components/workspace-sidebar";

type Problem = { id: string; label: string; points: number };
type Need = {
  score: number | null; level: "high" | "medium" | "low" | "unknown"; kind: string; problems: Problem[]; summary: string;
  pay: { level: "likely" | "maybe" | "unsure"; reason: string }; next: "" | "research" | "speed";
};
type Speed = { method: "pagespeed" | "basic"; status: "ok" | "failed"; mobile_score: number | null; load_seconds: number | null; detail: string; checked_at: string };
type Lead = {
  franchise?: boolean; lead_number: string; company: string; website: string; phone: string; email: string; category: string; address: string;
  google_maps: string; review_count: string; review_rating: string; created_at?: string; contacted: boolean; reached?: boolean; need: Need; speed: Speed | null;
  demo: { slug: string; status: "DRAFT" | "APPROVED"; source: "ai" | "template"; views: number; last_viewed_at: string; updated_at: string; hero: "video" | "ai" | "stock" | "none"; hero_issue: string; logo?: boolean | null } | null;
};
type SearchState = { industry: string; city: string; state: string; found: number; added: number; message: string };
type Hunt = { status: string; step: string; added: number; message: string; searches: SearchState[]; startedAt: string };
type Payload = {
  leads: Lead[]; speedKey: boolean; trades: { de: string[]; en: string[] }; hunt: Hunt | null; huntActive: boolean; otherHunt: boolean;
  research: { status: string; total: number; done: number } | null; worker: boolean; workerSeen: string;
  workspace: string; aiConfigured: boolean; photosConfigured: boolean; aiPhoto: boolean;
  emails: Record<string, MailState>; requests: OwnerRequest[]; booking: string;
};
type MailState = { address: string; draft: "" | "DRAFT" | "APPROVED"; other: boolean; current: boolean; hash: string };
type OwnerRequest = { id: number; lead_number: string; slug: string; name: string; email: string; phone: string; package: string; care: string; changes: string; status: "new" | "seen"; created_at: string };
const PACKAGE_TEXT: Record<string, string> = { small: "A simple one-page site", medium: "A few pages with a contact form", large: "Bookings, a shop or many pages", unsure: "Not sure yet" };
const CARE_TEXT: Record<string, string> = { yes: "Wants a monthly care plan", no: "No care plan", unsure: "Care plan: not sure yet" };
type Tab = "ready" | "high" | "medium" | "unknown" | "all";
type Who = "site_email" | "email" | "all";

const ENGLISH = /united states|usa|united kingdom|uk|england|canada|australia|ireland|new zealand|singapore|uae|emirates/i;
const COUNTRIES = ["Germany", "Austria", "Switzerland", "Netherlands", "United Kingdom", "Ireland", "United States", "Canada", "Australia", "United Arab Emirates", "Singapore"];
const PAY_LABEL = { likely: "Can likely pay", maybe: "Might pay", unsure: "Unsure" } as const;
const READY_LABEL = "Old website + email";
const LEVEL_LABEL = { high: "Needs one badly", medium: "Could use a better one", low: "Site looks OK", unknown: "Not checked yet" } as const;
const SHOW_STEP = 60;
/** A website of their own (also a free-builder or dead Google one), not nothing or only a social page. */
const OWN_KINDS = new Set(["own", "free_builder", "google_site"]);
/** Same words as INDUSTRIES.real_estate in app/lib/demo-videos.ts. */
const REAL_ESTATE = /immobil|makler|hausverwalt|real ?estate|realt(or|y)|estate agen|propert(y|ies)|broker|letting|architekt|architect|home ?builder|custom homes?/i;
const openHeroVideos = () => { const box = document.getElementById("hero-videos") as HTMLDetailsElement | null; if (box) { box.open = true; box.scrollIntoView({ behavior: "smooth", block: "center" }); } };
/** "Last updated 2016" alone (25 points) is enough of a reason to write. */
const READY_SCORE = 25;
const PAY_BONUS = { likely: 15, maybe: 7, unsure: 0 } as const;

function safeLink(raw: string): string | undefined {
  try { const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`); return ["https:", "http:"].includes(url.protocol) ? url.href : undefined; }
  catch { return undefined; }
}
function cityOf(address: string): string {
  // Same rules as cityOf in lib/demo-site.ts (that file is server-only).
  const parts = address.split(",").map(p => p.trim()).filter(Boolean);
  for (const part of parts.slice(1)) {
    const german = part.match(/^\d{4,5}\s+([^,\d]+)/);
    if (german) return german[1].trim();
  }
  if (parts.length === 1) return parts[0].match(/\b\d{4,5}\s+([^,\d]+)/)?.[1].trim() || "";
  const state = parts.findIndex((part, i) => i > 0 && /^[A-Z]{2}\s*\d{5}(-\d{4})?$/.test(part));
  if (state > 0) return parts[state - 1];
  return parts.length >= 2 ? parts[parts.length - 2].replace(/\b[A-Z]{2}\s*\d{5}(-\d{4})?\b/, "").replace(/\s+[A-Z0-9]{2,4}\s?[A-Z0-9]{3}$/, "").trim() : "";
}
/** Lower case, accents and punctuation gone, so "cafe muller" finds "Café Müller". */
const plainText = (value: string) => value.normalize("NFKD").replace(/\p{Mn}/gu, "").toLowerCase().replace(/ß/g, "ss").replace(/['’]/g, "").replace(/[^\p{L}\p{N}]+/gu, " ").trim();
const post = async (body: object, url = "/api/websites") => {
  const response = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "x-intrigue-local": "1" }, body: JSON.stringify(body) });
  const json = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(json.error || "Something went wrong.");
  return json;
};

export default function WebsitesPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [error, setError] = useState("");
  const [note, setNote] = useState("");
  const [tick, setTick] = useState(0);
  const [tab, setTab] = useState<Tab>("ready");
  const [hideContacted, setHideContacted] = useState(true);
  const [scope, setScope] = useState<"search" | "all">("search");
  // Ticked businesses (published demo, an email, no draft yet) to write website emails for in one go.
  const [ticked, setTicked] = useState<string[]>([]);
  const [shown, setShown] = useState(SHOW_STEP);
  const [industry, setIndustry] = useState("");
  // Finding one business looks through all of them, whatever the filters say.
  const [search, setSearch] = useState("");
  // Opened from Prospects or Outreach (?lead=): show just that business.
  const [only, setOnly] = useState("");
  const linkRead = useRef(false);
  const listTop = useRef<HTMLDivElement>(null);

  // Search form
  const [countries, setCountries] = useState<string[]>(["Germany"]);
  const [city, setCity] = useState("");
  const [picked, setPicked] = useState<string[]>([]);
  const [custom, setCustom] = useState("");
  const [perSearch, setPerSearch] = useState(20);
  const [who, setWho] = useState<Who>("site_email");
  const [starting, setStarting] = useState(false);

  // Speed checks run one business at a time from this page.
  const [speedQueue, setSpeedQueue] = useState<string[]>([]);
  const [speedDone, setSpeedDone] = useState(0);
  const [speedTotal, setSpeedTotal] = useState(0);

  // Demo websites: made one at a time (each takes 10 to 30 seconds).
  const [demoQueue, setDemoQueue] = useState<{ lead: string; note: string; newPhoto?: boolean }[]>([]);
  const [newPhoto, setNewPhoto] = useState(false);
  const [demoDone, setDemoDone] = useState(0);
  const [demoTotal, setDemoTotal] = useState(0);
  const [demoCount, setDemoCount] = useState(5);
  const [noteFor, setNoteFor] = useState("");
  const [noteText, setNoteText] = useState("");
  const [copied, setCopied] = useState("");
  const [mailQueue, setMailQueue] = useState<string[]>([]);
  const [mailDone, setMailDone] = useState(0);
  const [mailTotal, setMailTotal] = useState(0);
  const [mailFailed, setMailFailed] = useState(0);

  // Businesses with only a phone number: add or find an email, or call / message them yourself.
  const [addingFor, setAddingFor] = useState("");
  const [emailText, setEmailText] = useState("");
  const [busyLead, setBusyLead] = useState("");
  const [kitFor, setKitFor] = useState("");
  const [kit, setKit] = useState<{ script: string[]; message: string; phone: string; published: boolean } | null>(null);

  useEffect(() => {
    let active = true;
    fetch("/api/websites", { cache: "no-store" })
      .then(async response => {
        const json = await response.json();
        if (!response.ok) throw new Error(json.error || "Could not load the Websites list.");
        if (!active) return;
        setData(json); setError("");
        if (!linkRead.current) { linkRead.current = true; setOnly(new URLSearchParams(window.location.search).get("lead") || ""); }
      })
      .catch(e => { if (active) setError(e instanceof Error ? e.message : String(e)); });
    return () => { active = false; };
  }, [tick]);

  useEffect(() => { if (only) listTop.current?.scrollIntoView({ block: "start" }); }, [only]);

  const busy = Boolean(data?.huntActive || data?.research?.status === "running");
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => setTick(value => value + 1), 5000);
    return () => window.clearInterval(timer);
  }, [busy]);

  useEffect(() => {
    if (!speedQueue.length) return;
    let cancelled = false;
    const [lead, ...rest] = speedQueue;
    post({ action: "speed", leads: [lead] })
      .then(() => "", e => e instanceof Error ? e.message : String(e))
      .then(failure => {
        if (cancelled) return;
        if (failure) setNote(failure);
        setSpeedDone(value => value + 1);
        // A refused key or a used-up daily limit stops the run instead of failing every business.
        setSpeedQueue(/key|limit/i.test(failure) ? [] : rest);
        if (!rest.length || rest.length % 3 === 0) setTick(value => value + 1);
      });
    return () => { cancelled = true; };
  }, [speedQueue]);

  useEffect(() => {
    if (!demoQueue.length) return;
    let cancelled = false;
    const [job, ...rest] = demoQueue;
    post({ action: "build", lead: job.lead, note: job.note, newPhoto: job.newPhoto === true }, "/api/websites/demos")
      .then(() => "", e => e instanceof Error ? e.message : String(e))
      .then(failure => {
        if (cancelled) return;
        if (failure) setNote(failure);
        setDemoDone(value => value + 1);
        setDemoQueue(rest);
        setTick(value => value + 1);
      });
    return () => { cancelled = true; };
  }, [demoQueue]);

  useEffect(() => {
    if (!mailQueue.length) return;
    let cancelled = false;
    const [lead, ...rest] = mailQueue;
    post({ action: "write_email", leads: [lead] })
      .then(() => "", e => e instanceof Error ? e.message : String(e))
      .then(failure => {
        if (cancelled) return;
        if (failure) { setMailFailed(value => value + 1); setNote(failure); }
        setMailDone(value => value + 1);
        setMailQueue(rest);
        if (!rest.length || rest.length % 3 === 0) setTick(value => value + 1);
      });
    return () => { cancelled = true; };
  }, [mailQueue]);

  const english = ENGLISH.test(countries[0] || "");
  const several = countries.length > 1;
  const suggestions = data ? (english ? data.trades.en : data.trades.de) : [];
  // The lists leave out franchise offices; a search still finds the ones you made a demo for.
  const listed = useMemo(() => (data?.leads || []).filter(lead => !lead.franchise), [data]);
  const industries = useMemo(() => {
    const count = new Map<string, number>();
    for (const lead of listed) if (lead.category) count.set(lead.category, (count.get(lead.category) || 0) + 1);
    return [...count.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [listed]);
  // "This search": only the businesses the last search added (a minute or two of slack: the PC's clock may be off).
  const since = data?.hunt?.startedAt ? new Date(Date.parse(data.hunt.startedAt) - 2 * 60_000).toISOString() : "";
  const fromSearch = (lead: Lead) => Boolean(since && lead.created_at && lead.created_at >= since);
  const searchOnly = scope === "search" && Boolean(since);
  const leads = useMemo(() => listed.filter(lead => !(hideContacted && (lead.contacted || lead.reached)) && (!industry || lead.category === industry)
    && (!searchOnly || fromSearch(lead))),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [listed, hideContacted, industry, searchOnly, since]);
  // The easiest wins to email: a website of their own with real problems, and an address to write to.
  // Ranked by how weak the site is, with a nudge for businesses that look able to pay.
  const ready = useMemo(() => leads.filter(l => OWN_KINDS.has(l.need.kind) && (l.need.score ?? 0) >= READY_SCORE && Boolean(data?.emails?.[l.lead_number]?.address))
    .map(l => ({ l, rank: (l.need.score ?? 0) + PAY_BONUS[l.need.pay.level] })).sort((a, b) => b.rank - a.rank).map(x => x.l), [leads, data]);
  // Has an email and a website, but the website has not been read yet: "Check websites" may add them to the list above.
  const readyUnchecked = useMemo(() => leads.filter(l => OWN_KINDS.has(l.need.kind) && l.need.score === null && data?.emails?.[l.lead_number]?.address).length, [leads, data]);
  const counts = useMemo(() => ({
    high: leads.filter(l => l.need.level === "high").length,
    medium: leads.filter(l => l.need.level === "medium").length,
    low: leads.filter(l => l.need.level === "low").length,
    unknown: leads.filter(l => l.need.level === "unknown").length,
  }), [leads]);
  const words = useMemo(() => plainText(search).split(" ").filter(Boolean), [search]);
  const finding = Boolean(only || words.length);
  const found = useMemo(() => {
    if (only) return (data?.leads || []).filter(l => l.lead_number === only);
    if (!words.length) return [];
    const hits = (data?.leads || []).map(l => {
      const name = plainText(l.company);
      const all = `${name} ${plainText(l.website)} ${plainText(`${l.email} ${data?.emails?.[l.lead_number]?.address || ""}`)}`;
      return { l, name: words.every(w => name.includes(w)), all: words.every(w => all.includes(w)) };
    });
    // Matches on the name first, then on the website or email address.
    return [...hits.filter(h => h.name), ...hits.filter(h => !h.name && h.all)].map(h => h.l);
  }, [data, only, words]);
  const list = useMemo(() => finding ? found : tab === "ready" ? ready : tab === "all" ? leads : leads.filter(l => l.need.level === tab), [finding, found, leads, ready, tab]);
  const toResearch = useMemo(() => leads.filter(l => l.need.next === "research").map(l => l.lead_number), [leads]);
  const toSpeed = useMemo(() => leads.filter(l => l.need.next === "speed" && l.need.level !== "high").slice(0, 30).map(l => l.lead_number), [leads]);
  const speedRunning = speedQueue.length > 0;
  const demoRunning = demoQueue.length > 0;
  const building = demoQueue[0]?.lead || "";
  // On "Old website + email" the demos follow that list; otherwise the businesses that need a website most.
  const demoCandidates = useMemo(() => (tab === "ready" ? ready : leads.filter(l => l.need.level === "high")).filter(l => !l.demo).map(l => l.lead_number), [leads, ready, tab]);
  const mailRunning = mailQueue.length > 0;
  const writing = mailQueue[0] || "";
  const mailOf = (lead: string): MailState => data?.emails?.[lead] || { address: "", draft: "", other: false, current: false, hash: "" };
  // Published demo, an address, not emailed, and no website email yet (or one whose demo changed since).
  const mailReady = useMemo(() => new Set((data?.leads || []).filter(l => {
    const m = data?.emails?.[l.lead_number];
    return l.demo?.status === "APPROVED" && !l.contacted && m?.address && (!m.draft || (m.draft === "DRAFT" && !m.current));
  }).map(l => l.lead_number)), [data]);
  const mailCandidates = useMemo(() => leads.map(l => l.lead_number).filter(lead => mailReady.has(lead)), [leads, mailReady]);
  const waiting = useMemo(() => Object.values(data?.emails || {}).filter(m => m.draft && m.current).length, [data]);
  const newRequests = (data?.requests || []).filter(r => r.status === "new");
  const companyOf = (lead: string) => data?.leads.find(l => l.lead_number === lead)?.company || "A business";
  const publicLink = (slug: string) => `${typeof window === "undefined" ? "" : window.location.origin}/s/${data?.workspace || "default"}/${slug}`;

  function toggleCountry(name: string) {
    setCountries(list => list.includes(name) ? (list.length > 1 ? list.filter(c => c !== name) : list) : list.length >= 4 ? list : [...list, name]);
  }
  function toggleTrade(trade: string) {
    setPicked(list => list.includes(trade) ? list.filter(t => t !== trade) : list.length >= 6 ? list : [...list, trade]);
  }
  async function startSearch() {
    const trades = [...picked, ...custom.split(",").map(t => t.trim()).filter(Boolean)].slice(0, 6);
    setStarting(true); setError(""); setNote("");
    try {
      await post({ action: "search", trades, city: several ? "" : city, countries, perSearch, emailOnly: who !== "all", ownSiteOnly: who === "site_email" });
      setNote(data?.worker ? "Search started. Your PC worker runs it; this page updates by itself." : "Search started. This page updates by itself.");
      setTick(value => value + 1);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setStarting(false); }
  }
  async function checkWebsites() {
    setError(""); setNote("");
    try {
      const result = await post({ action: "research", leads: toResearch.slice(0, 200) });
      setNote(result.result === "queued" ? "Queued: it starts as soon as the current check finishes." : `Checking ${Math.min(200, toResearch.length)} websites. This page updates by itself.`);
      window.setTimeout(() => setTick(value => value + 1), 1500);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  function makeDemos(list: string[], note = "", photo = false) {
    setNote(""); setDemoDone(0); setDemoTotal(list.length); setDemoQueue(list.map(lead => ({ lead, note, newPhoto: photo })));
  }
  async function demoAction(lead: string, action: "approve" | "unpublish" | "delete") {
    setError(""); setNote("");
    try {
      await post({ action, lead }, "/api/websites/demos");
      if (action === "approve") setNote("Published. Copy the link to use it; nothing was sent to the business.");
      setTick(value => value + 1);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  async function uploadLogo(lead: string, file: File | undefined) {
    if (!file) return;
    setError(""); setNote("");
    try {
      const form = new FormData();
      form.set("lead", lead); form.set("file", file);
      const response = await fetch("/api/websites/demos/logo", { method: "POST", body: form });
      const body = await response.json().catch(() => ({})) as { error?: string };
      if (!response.ok) throw new Error(body.error || "The logo could not be added.");
      setNote("Logo added. The demo shows it now, also if it is published (no Rebuild needed).");
      setTick(value => value + 1);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  async function copyLink(slug: string) {
    try { await navigator.clipboard.writeText(publicLink(slug)); setCopied(slug); window.setTimeout(() => setCopied(""), 2000); }
    catch { setNote(publicLink(slug)); }
  }
  function writeEmails(list: string[]) {
    setTicked(current => current.filter(lead => !list.includes(lead)));
    setNote(""); setError(""); setMailDone(0); setMailFailed(0); setMailTotal(list.length); setMailQueue(list);
  }
  async function leadAction(lead: string, action: string, extra: object = {}) {
    setBusyLead(lead); setError(""); setNote("");
    try { return await post({ action, leads: [lead], ...extra }); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); return null; }
    finally { setBusyLead(""); }
  }
  async function saveEmail(lead: string) {
    const result = await leadAction(lead, "set_email", { email: emailText });
    if (result) { setAddingFor(""); setEmailText(""); setNote(`Saved ${result.email}. ${data?.leads.find(l => l.lead_number === lead)?.demo?.status === "APPROVED" ? "You can write the website email now." : "Publish the demo, then write the website email."}`); setTick(v => v + 1); }
  }
  async function findEmail(lead: string) {
    const result = await leadAction(lead, "find_email");
    if (result) { setNote(result.email ? `Found and saved ${result.email}.` : result.note); if (result.email) setTick(v => v + 1); }
  }
  async function openKit(lead: string) {
    if (kitFor === lead) { setKitFor(""); setKit(null); return; }
    const result = await leadAction(lead, "contact_kit");
    if (result) { setKitFor(lead); setKit(result); }
  }
  async function markContacted(lead: string) {
    if (await leadAction(lead, "contacted", { how: "phone or message" })) { setNote("Marked as contacted. It's on Replies & pipeline now."); setKitFor(""); setKit(null); setTick(v => v + 1); }
  }
  async function markSeen(ids: number[]) {
    try { await post({ action: "seen", ids }); setTick(value => value + 1); } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  }
  function checkSpeed(leadsToCheck: string[]) {
    setNote(""); setSpeedDone(0); setSpeedTotal(leadsToCheck.length); setSpeedQueue(leadsToCheck);
  }

  const hunt = data?.hunt;
  const isNew = fromSearch;
  const listReady = list.filter(l => mailReady.has(l.lead_number)).map(l => l.lead_number);
  // Where the businesses from the last search ended up, so a short list is explained.
  const fresh = listed.filter(isNew);
  const readySet = new Set(ready.map(l => l.lead_number));
  // Each business counted once: here, no website of their own, no email, not checked yet, or a website that looks fine.
  const freshSplit = { ready: 0, noSite: 0, noEmail: 0, unchecked: 0, fine: 0 };
  for (const l of fresh) {
    const key = readySet.has(l.lead_number) ? "ready" : !OWN_KINDS.has(l.need.kind) ? "noSite"
      : !data?.emails?.[l.lead_number]?.address ? "noEmail" : l.need.score === null ? "unchecked" : "fine";
    freshSplit[key]++;
  }

  return <div className="shell">
    <WorkspaceSidebar />
    <main className="main opportunities-main">
      <header className="topbar compact-topbar"><div>
        <p className="eyebrow">New service</p>
        <h1>Websites</h1>
        <p className="subtitle">Local businesses with no website, only a Facebook page, or an old or slow one, ranked by how much they need a new one. Separate from your AI video outreach. Website emails you write here wait on Outreach for your approval; nothing is sent from this page.</p>
      </div><span className="mode-label">Nothing sent from here</span></header>

      {data && data.requests.length > 0 && <section className="opp-run web-requests">
        <div>
          <h2>Owners who want their website{newRequests.length ? <span className="opp-chip web-new">{newRequests.length} new</span> : null}</h2>
          <p className="muted">They pressed &ldquo;Make this website mine&rdquo; on their demo. Each one is also on <a href="/replies">Replies &amp; pipeline</a> as Interested, and their follow-ups have stopped. Reply to them yourself or call them.</p>
        </div>
        <ul className="web-request-list">
          {data.requests.slice(0, 20).map(r => <li key={r.id} className={r.status === "new" ? "is-new" : ""}>
            <div className="web-request-head">
              <strong>{companyOf(r.lead_number)}</strong>
              <span className="muted">{new Date(r.created_at).toLocaleString()}</span>
            </div>
            <p>{[r.name, r.email, r.phone].filter(Boolean).join(" · ")}</p>
            <p className="muted">{PACKAGE_TEXT[r.package] || r.package} · {CARE_TEXT[r.care] || r.care}</p>
            {r.changes && <blockquote>{r.changes}</blockquote>}
            <div className="opp-actions">
              <a className="button-secondary" href={`mailto:${r.email}`}>Email {r.name || "them"}</a>
              {r.phone && <a className="button-quiet" href={`tel:${r.phone.replace(/[^\d+]/g, "")}`}>Call</a>}
              {data.booking && <button type="button" className="button-quiet" onClick={() => void navigator.clipboard.writeText(data.booking).then(() => setNote("Booking link copied."))}>Copy booking link</button>}
              {r.status === "new" && <button type="button" className="button-quiet" onClick={() => void markSeen([r.id])}>Mark as seen</button>}
              <Link className="button-quiet" href="/websites/clients">Make the proposal</Link>
            </div>
          </li>)}
        </ul>
      </section>}

      <section className="compact-metrics">
        <button type="button" className={`metric-button${tab === "high" ? " active" : ""}`} onClick={() => setTab("high")}><strong>{data ? counts.high : "…"}</strong><span>Need one badly</span></button>
        <button type="button" className={`metric-button${tab === "medium" ? " active" : ""}`} onClick={() => setTab("medium")}><strong>{data ? counts.medium : "…"}</strong><span>Could use a better one</span></button>
        <button type="button" className={`metric-button${tab === "unknown" ? " active" : ""}`} onClick={() => setTab("unknown")}><strong>{data ? counts.unknown : "…"}</strong><span>Not checked yet</span></button>
        <button type="button" className={`metric-button${tab === "all" ? " active" : ""}`} onClick={() => setTab("all")}><strong>{data ? leads.length : "…"}</strong><span>All businesses</span></button>
      </section>
      {error && <div className="error" role="alert">{error}</div>}
      {note && <div className="notice" role="status">{note}</div>}

      <section className="opp-run">
        <div>
          <h2>Find businesses that need a website</h2>
          <p className="muted">Pick kinds of business, one or more countries, and cities (separate them with commas). Leave the city empty, or pick several countries, to search the biggest cities. Up to 6 searches run, mixing kinds and cities. Lead Hunter searches Google Maps, adds the ones not in your list yet, then checks their websites.</p>
        </div>
        {hunt && <div className="opp-progress" role="status">
          {data?.huntActive ? <>
            <strong>{hunt.step || "Working"}</strong>
            <small className="muted">Each city takes about 5 to 15 minutes, because Lead Hunter also looks up every email. The new businesses show up under <b>{READY_LABEL}</b> at the end, once their websites are checked.</small>
          </> : <strong>Last search: {hunt.message || hunt.status}</strong>}
          <ul className="web-search-log">
            {hunt.searches.map((s, i) => <li key={i}>
              <span>{s.industry} in {s.city}</span>
              <span className="muted">{s.state === "done" ? [`${s.found} found`, `${s.added} added`, s.message].filter(Boolean).join(" · ")
                : s.state === "searching" ? "Searching…" : s.state === "waiting" ? "Waiting" : s.state === "skipped" ? "Skipped" : `Failed${s.message ? `: ${s.message}` : ""}`}</span>
            </li>)}
          </ul>
        </div>}
        {data?.otherHunt && <p className="muted">A client search from the Ask box is running. You can start this one when it has finished.</p>}
        <div className="web-trades" role="group" aria-label="Kinds of business">
          {suggestions.map(trade => <button key={trade} type="button" className={`web-trade${picked.includes(trade) ? " active" : ""}`} aria-pressed={picked.includes(trade)} onClick={() => toggleTrade(trade)}>{trade}</button>)}
        </div>
        <div className="opp-run-controls">
          <label>Other kinds <input value={custom} onChange={e => setCustom(e.target.value)} placeholder={english ? "e.g. dog groomer, florist" : "z. B. Hundesalon, Florist"} maxLength={140}/></label>
        </div>
        <div className="web-trades" role="group" aria-label="Countries (pick up to 4)">
          <span className="muted web-group-label">Countries</span>
          {COUNTRIES.map(c => <button key={c} type="button" className={`web-trade${countries.includes(c) ? " active" : ""}`} aria-pressed={countries.includes(c)} onClick={() => toggleCountry(c)}>{c}</button>)}
        </div>
        <div className="opp-run-controls">
          {several ? <small className="muted">With several countries, Lead Hunter searches the biggest cities of each one, taking turns. The kinds of business you picked are searched in each country&apos;s own words (Friseur in Germany, hair salon in the UK).</small>
            : <label>Cities <input value={city} onChange={e => setCity(e.target.value)} placeholder={english ? "e.g. Manchester, Leeds (empty = biggest cities)" : "z. B. Düsseldorf, Köln (leer = größte Städte)"} maxLength={300}/></label>}
          <label>Per kind
            <select value={perSearch} onChange={e => setPerSearch(Number(e.target.value))}>
              {[10, 20, 30, 50].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <label>Keep
            <select value={who} onChange={e => setWho(e.target.value as Who)}>
              <option value="site_email">Has a website and an email (best for emails)</option>
              <option value="email">Has an email</option>
              <option value="all">Everyone, also without an email</option>
            </select>
          </label>
          <button type="button" className="button-gold" disabled={starting || busy || (!picked.length && !custom.trim())} onClick={() => void startSearch()}>{starting ? "Starting…" : "Find businesses"}</button>
        </div>
        <small className="muted">Businesses with no website usually list only a phone number, so the search keeps the ones with a website of their own and an email by default. Their old website gives you the reason to write, and you can email them for free.</small>
      </section>

      <PhoneFold label="Check websites, make demos, write emails" busy={data?.research?.status === "running" || speedRunning || demoRunning || mailRunning}>
      <section className="opp-run">
        <div>
          <h2>Check their websites</h2>
          <p className="muted">Reads each website (a few pages, politely) to see if it works on phones, how old it is and whether it is secure. The phone speed check uses Google PageSpeed.</p>
        </div>
        {data?.research?.status === "running" && <div className="opp-progress" role="status">
          <strong>Checking websites: {data.research.done} of {data.research.total}</strong>
          <div className="opp-bar"><span style={{ width: `${data.research.total ? (100 * data.research.done) / data.research.total : 0}%` }}/></div>
        </div>}
        {speedRunning && <div className="opp-progress" role="status">
          <strong>Phone speed: {speedDone} of {speedTotal} checked</strong>
          <div className="opp-bar"><span style={{ width: `${speedTotal ? (100 * speedDone) / speedTotal : 0}%` }}/></div>
          <button type="button" className="button-quiet" onClick={() => setSpeedQueue([])}>Stop</button>
        </div>}
        <div className="opp-run-controls">
          <button type="button" className="button-gold" disabled={!toResearch.length || data?.research?.status === "running"} onClick={() => void checkWebsites()}>
            {toResearch.length ? `Check ${Math.min(200, toResearch.length)} websites` : "All websites checked"}
          </button>
          <button type="button" className="button-secondary" disabled={!toSpeed.length || speedRunning} onClick={() => checkSpeed(toSpeed)}>
            {toSpeed.length ? `Check phone speed (${toSpeed.length})` : "Phone speed checked"}
          </button>
        </div>
        {data && !data.speedKey && <details className="web-help">
          <summary>Phone speed check: add a free Google key for real phone results</summary>
          <p className="muted">Without a key, Lead Hunter only times how long the homepage takes to arrive. With a key, Google tests the site like a phone and says how many seconds it takes to show. The key is free (about 25,000 checks a day).</p>
          <ol>
            <li>Open <a href="https://console.cloud.google.com/apis/library/pagespeedonline.googleapis.com" target="_blank" rel="noreferrer">PageSpeed Insights API in Google Cloud</a> and sign in.</li>
            <li>If asked, create a project (any name), then press <b>Enable</b>.</li>
            <li>Go to <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer">Credentials</a>, press <b>Create credentials</b>, then <b>API key</b>, and copy it.</li>
            <li>In Lead Hunter open <a href="/settings">Settings</a>, find <b>Google PageSpeed key</b>, paste it and save.</li>
          </ol>
        </details>}
      </section>

      <section className="opp-run">
        <div>
          <h2>Demo websites</h2>
          <p className="muted">Lead Hunter builds a one-page website for a business from its Google listing{data?.aiConfigured ? ", with AI writing the words" : ""}{data?.aiPhoto ? " and one AI photo made for it (about $0.04 each)" : ""}. You preview it, then publish it to get a link you can send. It stays private until you publish, and nothing is sent to the business.</p>
        </div>
        {demoRunning && <div className="opp-progress" role="status">
          <strong>Making demo {Math.min(demoDone + 1, demoTotal)} of {demoTotal}</strong>
          <div className="opp-bar"><span style={{ width: `${demoTotal ? (100 * demoDone) / demoTotal : 0}%` }}/></div>
          <button type="button" className="button-quiet" onClick={() => setDemoQueue([])}>Stop after this one</button>
        </div>}
        <div className="opp-run-controls">
          <label>Make demos for the top
            <select value={demoCount} onChange={e => setDemoCount(Number(e.target.value))}>
              {[1, 3, 5, 10, 20].map(n => <option key={n} value={n}>{n}</option>)}
            </select>
          </label>
          <button type="button" className="button-gold" disabled={demoRunning || !demoCandidates.length} onClick={() => makeDemos(demoCandidates.slice(0, demoCount))}>
            {demoCandidates.length ? `Make ${Math.min(demoCount, demoCandidates.length)} demo${Math.min(demoCount, demoCandidates.length) === 1 ? "" : "s"}` : "Every top business has a demo"}
          </button>
        </div>
        <HeroVideos wanted={[...picked, custom].some(t => REAL_ESTATE.test(t)) || leads.some(l => REAL_ESTATE.test(l.category || ""))}/>
        {data && (!data.aiConfigured || !data.photosConfigured) && <small className="muted">
          {!data.aiConfigured && "Without an OpenRouter key the words come from a template for the trade. "}
          {!data.photosConfigured && <>For photos, add a free <a href="https://unsplash.com/oauth/applications" target="_blank" rel="noreferrer">Unsplash Access Key</a> in <a href="/settings">Settings</a> (Unsplash Access Key). Without it the demos use {data.aiPhoto ? "the AI hero photo and colour panels" : "colour panels"} instead of photos.</>}
        </small>}
      </section>

      <section className="opp-run">
        <div>
          <h2>Website emails</h2>
          <p className="muted">For each business with a published demo, Lead Hunter writes a short email: one thing it noticed about their website (or that they have none), the demo link{data?.booking ? ", and your booking link" : ""}. The emails wait on <a href="/proposals?filter=WEBSITE">Outreach</a>, where you read, approve and send them like your other emails. Your AI video emails are not changed.</p>
        </div>
        {mailRunning && <div className="opp-progress" role="status">
          <strong>Writing email {Math.min(mailDone + 1, mailTotal)} of {mailTotal}</strong>
          <div className="opp-bar"><span style={{ width: `${mailTotal ? (100 * mailDone) / mailTotal : 0}%` }}/></div>
          <button type="button" className="button-quiet" onClick={() => setMailQueue([])}>Stop after this one</button>
        </div>}
        {!mailRunning && mailTotal > 0 && <p className="muted" role="status">Wrote {mailTotal - mailFailed} of {mailTotal}. <a href="/proposals?filter=WEBSITE">Review them on Outreach</a>.</p>}
        <div className="opp-run-controls">
          <button type="button" className="button-gold" disabled={mailRunning || !mailCandidates.length} onClick={() => writeEmails(mailCandidates.slice(0, 50))}>
            {mailCandidates.length ? `Write ${Math.min(50, mailCandidates.length)} website email${Math.min(50, mailCandidates.length) === 1 ? "" : "s"}` : "No published demo waiting for an email"}
          </button>
          {waiting > 0 && <a className="button-secondary" href="/proposals?filter=WEBSITE">{waiting} waiting on Outreach</a>}
        </div>
        {data && !data.booking && <small className="muted">Add your booking link (Calendly or Outlook Bookings) in <a href="/settings">Settings</a> under <b>Booking link</b>, so emails and demos offer a call.</small>}
      </section>
      </PhoneFold>

      <div className="web-find" role="search" ref={listTop}>
        <input type="search" aria-label="Find a business by name" placeholder="Find a business by name" value={search} maxLength={120}
          onChange={e => { setSearch(e.target.value); setOnly(""); setShown(SHOW_STEP); }}/>
        {finding && <>
          <span className="muted" role="status">{!data ? "" : only ? (found.length ? `Showing only ${found[0].company}` : "This business is not on the Websites list") : `${found.length} found in all your businesses`}</span>
          <button type="button" className="button-quiet" onClick={() => { setSearch(""); setOnly(""); setShown(SHOW_STEP); }}>Show the full list</button>
        </>}
      </div>
      {!finding && since && <div className="opp-filters web-scope" role="toolbar" aria-label="Which businesses">
        <button type="button" className={scope === "search" ? "active" : ""} onClick={() => { setScope("search"); setShown(SHOW_STEP); }}>
          Last search{hunt?.searches?.length ? `: ${[...new Set(hunt.searches.map(s => s.industry))].join(", ")}` : ""} ({fresh.length})
        </button>
        <button type="button" className={scope === "all" ? "active" : ""} onClick={() => { setScope("all"); setShown(SHOW_STEP); }}>All your businesses ({listed.length})</button>
        {data?.huntActive && hunt?.step && <span className="muted web-scope-step" role="status">Now: {hunt.step}</span>}
      </div>}
      {!finding && <div className="opp-filters" role="toolbar" aria-label="Filter">
        {(["ready", "high", "medium", "unknown", "all"] as Tab[]).map(value => <button key={value} type="button" className={tab === value ? "active" : ""} onClick={() => { setTab(value); setShown(SHOW_STEP); }}>
          {value === "all" ? "All" : value === "ready" ? `${READY_LABEL} (${ready.length})` : LEVEL_LABEL[value]}
        </button>)}
        <label className="opp-check web-hide">Industry
          <select value={industry} onChange={e => { setIndustry(e.target.value); setShown(SHOW_STEP); }}>
            <option value="">All industries</option>
            {industries.map(([name, n]) => <option key={name} value={name}>{name} ({n})</option>)}
          </select>
        </label>
        <label className="opp-check web-hide"><input type="checkbox" checked={hideContacted} onChange={e => setHideContacted(e.target.checked)}/> Hide businesses you already contacted</label>
      </div>}

      {!finding && tab === "ready" && fresh.length > 0 && <p className="muted web-fresh" role="status">
        The last search added {fresh.length} {fresh.length === 1 ? "business" : "businesses"}: {[
          `${freshSplit.ready} here`,
          freshSplit.unchecked ? `${freshSplit.unchecked} not checked yet` : "",
          freshSplit.fine ? `${freshSplit.fine} with a website that looks fine` : "",
          freshSplit.noSite ? `${freshSplit.noSite} with no website of their own` : "",
          freshSplit.noEmail ? `${freshSplit.noEmail} without a usable email` : "",
        ].filter(Boolean).join(", ")}.
      </p>}
      {listReady.length > 0 && <div className="web-tick-bar" role="toolbar" aria-label="Write website emails">
        <span><b>{ticked.length}</b> of {listReady.length} ready {listReady.length === 1 ? "business" : "businesses"} ticked (published demo and an email)</span>
        <button type="button" className="button-quiet" onClick={() => setTicked(ticked.length === listReady.length ? [] : listReady)}>{ticked.length === listReady.length ? "Untick all" : "Tick all"}</button>
        <button type="button" className="button-gold" disabled={!ticked.length || mailRunning} onClick={() => writeEmails(ticked.slice(0, 50))}>
          Write {ticked.length ? Math.min(50, ticked.length) : ""} website email{ticked.length === 1 ? "" : "s"}
        </button>
        <small className="muted">They wait on <a href="/proposals?filter=WEBSITE">Outreach</a>, where you approve and send them.</small>
      </div>}
      {!data ? <p className="empty">Loading…</p> : list.length === 0 ? <p className="empty">
        {finding ? "No business found. Rejected leads and offices of big franchises (such as RE/MAX or Coldwell Banker) are not listed here; look for them on Prospects."
          : searchOnly && data?.huntActive ? "The search is still running. Businesses show up here city by city, once their websites are checked."
          : tab === "ready" ? (readyUnchecked
          ? `No business here yet. ${readyUnchecked} with a website and an email ${readyUnchecked === 1 ? "is" : "are"} not checked yet: press "Check websites" above.`
          : "No business with an old website and an email yet. Find businesses above with \"Has a website and an email\", then check their websites.")
          : tab === "high" ? "No business in this group yet. Find businesses above, or check the websites you already have." : "No business in this group."}
      </p> : <ol className="opp-list">
        {list.slice(0, shown).map((lead, index) => {
          const site = safeLink(lead.website);
          const maps = safeLink(lead.google_maps);
          const reviews = lead.review_count ? `${lead.review_count} reviews${lead.review_rating ? `, ${Number(lead.review_rating.replace(",", ".")).toFixed(1)}★` : ""}` : "";
          return <li key={lead.lead_number} className="opp-card">
            <div className="opp-rank">{mailReady.has(lead.lead_number)
              ? <label className="web-tick" title="Tick to write its website email with the others">
                <input type="checkbox" aria-label={`Write the website email for ${lead.company}`} checked={ticked.includes(lead.lead_number)}
                  onChange={e => setTicked(list => e.target.checked ? [...list, lead.lead_number] : list.filter(l => l !== lead.lead_number))}/>
                {index + 1}
              </label> : index + 1}</div>
            <div className="opp-body">
              <div className="opp-head">
                <div>
                  <h3>{lead.company}{lead.contacted && <span className="opp-chip web-contacted">Emailed before</span>}</h3>
                  <p className="muted">{isNew(lead) && <span className="opp-chip web-new">New</span>}{lead.category && <span className="opp-chip web-industry">{lead.category}</span>}{[cityOf(lead.address), reviews].filter(Boolean).join(" · ")}</p>
                </div>
                <div className={`opp-score web-score web-${lead.need.level}`} title="How much they need a new website, out of 100">
                  {lead.need.score === null ? <small>Not checked</small> : <><strong>{lead.need.score}</strong><small>/100</small></>}
                </div>
              </div>
              <div className="opp-service">
                <span className={`web-level web-${lead.need.level}`}>{LEVEL_LABEL[lead.need.level]}</span>
                {lead.need.problems.map(p => <span key={p.id} className="opp-chip web-problem">{p.label}</span>)}
              </div>
              <p className="opp-title">{lead.need.summary}</p>
              <p className="muted web-pay"><b className={`web-pay-${lead.need.pay.level}`}>{PAY_LABEL[lead.need.pay.level]}</b> · {lead.need.pay.reason}</p>
              {lead.speed && lead.speed.status === "failed" && <p className="muted">Speed check: {lead.speed.detail}</p>}
              <div className="web-demo">
                {building === lead.lead_number ? <span className="muted">Making the demo website…</span>
                  : !lead.demo ? <button type="button" className="button-secondary" disabled={demoRunning} onClick={() => makeDemos([lead.lead_number])}>Make demo website</button>
                  : <>
                    <span className={`web-level ${lead.demo.status === "APPROVED" ? "web-low" : "web-medium"}`}>{lead.demo.status === "APPROVED" ? "Demo published" : "Demo ready to check"}</span>
                    <a className="button-quiet" href={`/api/websites/demos?preview=${encodeURIComponent(lead.lead_number)}`} target="_blank" rel="noopener noreferrer">Preview</a>
                    {lead.demo.status === "APPROVED" ? <>
                      <button type="button" className="button-quiet" onClick={() => void copyLink(lead.demo!.slug)}>{copied === lead.demo.slug ? "Copied" : "Copy link"}</button>
                      <span className="muted web-views">{lead.demo.views ? `Opened ${lead.demo.views} time${lead.demo.views === 1 ? "" : "s"}, last ${new Date(lead.demo.last_viewed_at).toLocaleString()}` : "Not opened yet"}</span>
                    </> : <button type="button" className="button-gold" onClick={() => void demoAction(lead.lead_number, "approve")}>Publish</button>}
                    {lead.demo.hero !== "video" && (lead.demo.hero !== "ai" || lead.demo.hero_issue) && <span className="web-hero-issue">{lead.demo.hero_issue || "This demo has no AI hero picture yet."}
                      {REAL_ESTATE.test(lead.category || "") && <a className="button-quiet" href="#hero-videos" onClick={() => openHeroVideos()}>Add your hero video</a>}
                      {data?.aiPhoto && <button type="button" className="button-quiet" disabled={demoRunning} onClick={() => makeDemos([lead.lead_number], "", true)}>Make the AI picture (about $0.04)</button>}</span>}
                    {lead.demo.logo === false && <span className="web-hero-issue">No logo found on their website, so the demo shows their first letter.
                      <label className="button-quiet">Upload their logo<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden onChange={e => { void uploadLogo(lead.lead_number, e.target.files?.[0]); e.target.value = ""; }}/></label></span>}
                    <PhoneFold label="Change demo" small>
                    {lead.demo.status === "APPROVED" && <button type="button" className="button-quiet" onClick={() => void demoAction(lead.lead_number, "unpublish")}>Unpublish</button>}
                    <button type="button" className="button-quiet" disabled={demoRunning} onClick={() => { setNoteFor(noteFor === lead.lead_number ? "" : lead.lead_number); setNoteText(""); }}>Rebuild</button>
                    {lead.demo.logo !== false && <label className="button-quiet">Change logo<input type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml" hidden onChange={e => { void uploadLogo(lead.lead_number, e.target.files?.[0]); e.target.value = ""; }}/></label>}
                    <button type="button" className="button-quiet" onClick={() => void demoAction(lead.lead_number, "delete")}>Delete demo</button>
                    </PhoneFold>
                  </>}
                {noteFor === lead.lead_number && <div className="opp-run-controls web-note">
                  <label>What should change? <input value={noteText} onChange={e => setNoteText(e.target.value)} maxLength={400} placeholder={english ? "e.g. focus on wedding hair, friendlier tone" : "z. B. Fokus auf Brautfrisuren, lockerer Ton"}/></label>
                  {data?.aiPhoto && <label className="opp-check"><input type="checkbox" checked={newPhoto} onChange={e => setNewPhoto(e.target.checked)}/> New AI photo (about $0.04)</label>}
                  <button type="button" className="button-secondary" onClick={() => { makeDemos([lead.lead_number], noteText, newPhoto); setNoteFor(""); setNewPhoto(false); }}>Rebuild demo</button>
                </div>}
                {lead.demo?.status === "APPROVED" && <code className="web-link">{publicLink(lead.demo.slug)}</code>}
                {lead.demo?.status === "APPROVED" && !lead.contacted && (() => {
                  const m = mailOf(lead.lead_number);
                  if (writing === lead.lead_number) return <span className="muted web-mail">Writing the email…</span>;
                  if (!m.address) return null;
                  if (m.draft === "APPROVED" && m.current) return <span className="web-mail"><span className="web-level web-low">Email approved</span> <a className="button-quiet" href={`/proposals?lead=${encodeURIComponent(lead.lead_number)}`}>Send it on Outreach</a></span>;
                  if (m.draft && m.current) return <span className="web-mail"><span className="web-level web-medium">Email written</span> <a className="button-quiet" href={`/proposals?lead=${encodeURIComponent(lead.lead_number)}`}>Read and approve</a></span>;
                  return <span className="web-mail">
                    {m.draft && !m.current && <span className="muted">The demo changed since the email was written. </span>}
                    <button type="button" className="button-secondary" disabled={mailRunning} onClick={() => writeEmails([lead.lead_number])}>{m.draft ? "Write the email again" : m.other ? "Write website email (replaces the other draft)" : "Write website email"}</button>
                  </span>;
                })()}
              </div>
              <div className="opp-actions web-contact">
                {(() => {
                  const address = mailOf(lead.lead_number).address;
                  if (address) return <a className="button-quiet" href={`mailto:${address}`}>{address}</a>;
                  return <>
                    <span className="opp-chip web-noemail">No email found</span>
                    <button type="button" className="button-quiet" onClick={() => { setAddingFor(addingFor === lead.lead_number ? "" : lead.lead_number); setEmailText(""); }}>Add email</button>
                    {lead.website && <button type="button" className="button-quiet" disabled={busyLead === lead.lead_number} onClick={() => void findEmail(lead.lead_number)}>{busyLead === lead.lead_number ? "Looking…" : "Find email on their page"}</button>}
                    {lead.phone && <button type="button" className="button-secondary" disabled={busyLead === lead.lead_number} onClick={() => void openKit(lead.lead_number)}>{kitFor === lead.lead_number ? "Hide call script" : "Call script & message"}</button>}
                  </>;
                })()}
                {lead.phone && <a className="button-quiet" href={`tel:${lead.phone.replace(/[^\d+]/g, "")}`}>{lead.phone}</a>}
                <PhoneFold label="More" small>
                {site && <a className="button-quiet" href={site} target="_blank" rel="noopener noreferrer">Open their site</a>}
                {maps && <a className="button-quiet" href={maps} target="_blank" rel="noopener noreferrer">Google Maps</a>}
                {lead.need.next === "speed" && <button type="button" className="button-quiet" disabled={speedRunning} onClick={() => checkSpeed([lead.lead_number])}>Check phone speed</button>}
                </PhoneFold>
              </div>
              {addingFor === lead.lead_number && <div className="opp-run-controls web-note">
                <label>Their email (for example from a call or their Instagram) <input type="email" value={emailText} onChange={e => setEmailText(e.target.value)} placeholder="owner@business.com"/></label>
                <button type="button" className="button-secondary" disabled={!emailText.trim() || busyLead === lead.lead_number} onClick={() => void saveEmail(lead.lead_number)}>Save email</button>
              </div>}
              {kitFor === lead.lead_number && kit && <div className="web-kit">
                <p className="muted">Lead Hunter doesn&apos;t text or call for you. Call them yourself, then send the message yourself once they say yes (or on their Instagram or Facebook page). Cold texts and WhatsApp messages break the rules in many countries.</p>
                <h4>When you call {kit.phone && <a href={`tel:${kit.phone.replace(/[^\d+]/g, "")}`}>{kit.phone}</a>}</h4>
                <ol>{kit.script.map((line, i) => <li key={i}>{line}</li>)}</ol>
                <h4>The message with the demo link</h4>
                {!kit.published && <p className="muted">Publish the demo first: then the message has its link.</p>}
                <textarea readOnly rows={8} value={kit.message}/>
                <div className="opp-actions">
                  <button type="button" className="button-secondary" onClick={() => void navigator.clipboard.writeText(kit.message).then(() => setNote("Message copied."), () => setNote(kit.message))}>Copy message</button>
                  <button type="button" className="button-quiet" onClick={() => setAddingFor(lead.lead_number)}>They gave me an email</button>
                  <button type="button" className="button-quiet" disabled={busyLead === lead.lead_number} onClick={() => void markContacted(lead.lead_number)}>Reached them, no email</button>
                </div>
              </div>}
            </div>
          </li>;
        })}
      </ol>}
      {list.length > shown && <p className="empty"><button type="button" className="button-secondary" onClick={() => setShown(value => value + SHOW_STEP)}>Show more ({list.length - shown} left)</button></p>}
    </main>
  </div>;
}
