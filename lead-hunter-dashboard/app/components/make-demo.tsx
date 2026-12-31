"use client";

// "Make demo website" for one lead, used on Prospects and Outreach. The full card (rebuild, logo,
// website email) stays on Websites: /websites?lead=<number> opens it whatever its filters say.
// Nothing here contacts the business.
import { useCallback, useEffect, useState } from "react";

type Demo = { slug: string; status: "DRAFT" | "APPROVED" };
export type Demos = {
  loaded: boolean; demos: Record<string, Demo>; errors: Record<string, string>; queue: string[]; publishing: string;
  make: (lead: string) => void; publish: (lead: string) => void;
};

const call = async (body: object): Promise<Demo | null> => {
  const response = await fetch("/api/websites/demos", { method: "POST", headers: { "Content-Type": "application/json", "x-intrigue-local": "1" }, body: JSON.stringify(body) });
  const json = await response.json().catch(() => ({})) as { error?: string; demo?: Demo | null };
  if (!response.ok) throw new Error(json.error || "Something went wrong.");
  return json.demo ? { slug: json.demo.slug, status: json.demo.status } : null;
};
const text = (e: unknown) => e instanceof Error ? e.message : String(e);

/** Which leads have a demo, and a queue that makes new ones one at a time (10 to 30 seconds each). */
export function useDemos(): Demos {
  const [loaded, setLoaded] = useState(false);
  const [demos, setDemos] = useState<Record<string, Demo>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [queue, setQueue] = useState<string[]>([]);
  const [publishing, setPublishing] = useState("");

  useEffect(() => {
    let active = true;
    fetch("/api/websites/demos", { cache: "no-store" })
      .then(async response => { if (!response.ok) throw new Error(`HTTP ${response.status}`); return await response.json() as { demos: Record<string, Demo> }; })
      // Anything made while this was loading is newer than the list.
      .then(json => { if (active) { setDemos(made => ({ ...json.demos, ...made })); setLoaded(true); } })
      // Without the list the buttons stay hidden: "Make" could rebuild a demo that is already published.
      .catch(e => console.error("Could not load the demo websites", e));
    return () => { active = false; };
  }, []);

  const run = useCallback(async (lead: string, body: object) => {
    setErrors(all => ({ ...all, [lead]: "" }));
    try {
      const demo = await call({ ...body, lead });
      if (demo) setDemos(all => ({ ...all, [lead]: demo }));
    } catch (e) { setErrors(all => ({ ...all, [lead]: text(e) })); }
  }, []);

  const current = queue[0] || "";
  useEffect(() => {
    if (!current) return;
    let active = true;
    void run(current, { action: "build" }).then(() => { if (active) setQueue(list => list.slice(1)); });
    return () => { active = false; };
  }, [current, run]);

  const make = (lead: string) => setQueue(list => list.includes(lead) ? list : [...list, lead]);
  const publish = (lead: string) => { setPublishing(lead); void run(lead, { action: "approve" }).finally(() => setPublishing("")); };
  return { loaded, demos, errors, queue, publishing, make, publish };
}

const cardLink = (lead: string) => `/websites?lead=${encodeURIComponent(lead)}`;

/** One short line for a table row. */
export function DemoLine({ lead, company, state }: { lead: string; company: string; state: Demos }) {
  if (!state.loaded) return null;
  const demo = state.demos[lead];
  const place = state.queue.indexOf(lead);
  if (place >= 0) return <span className="table-subline" role="status">{place ? "Demo is next in line" : "Making the demo…"}</span>;
  return <>
    {demo ? <a className="table-next demo-line" href={cardLink(lead)} aria-label={`Demo website of ${company}`}>{demo.status === "APPROVED" ? "Demo published" : "Check demo"} →</a>
      : <button type="button" className="link-button demo-line" aria-label={`Make demo website for ${company}`} onClick={() => state.make(lead)}>Make demo website</button>}
    {state.errors[lead] && <span className="table-subline demo-error" role="alert">{state.errors[lead]}</span>}
  </>;
}

/** The full set of buttons for one open lead. */
export function DemoPanel({ lead, state, note = "" }: { lead: string; state: Demos; note?: string }) {
  if (!state.loaded) return null;
  const demo = state.demos[lead];
  const place = state.queue.indexOf(lead);
  return <div className="demo-panel" role="group" aria-label="Demo website">
    <strong>Demo website</strong>
    {place >= 0 ? <span className="muted" role="status">{place ? "Next in line. It starts when the one before it is done." : "Making it now. This takes 10 to 30 seconds, so keep this page open."}</span>
      : !demo ? <button type="button" className="button-secondary" onClick={() => state.make(lead)}>Make demo website</button>
      : <>
        <span className={`web-level ${demo.status === "APPROVED" ? "web-low" : "web-medium"}`}>{demo.status === "APPROVED" ? "Published" : "Ready to check"}</span>
        <a className="button-quiet" href={`/api/websites/demos?preview=${encodeURIComponent(lead)}`} target="_blank" rel="noopener noreferrer">Preview</a>
        {demo.status !== "APPROVED" && <button type="button" className="button-secondary" disabled={state.publishing === lead} onClick={() => state.publish(lead)}>{state.publishing === lead ? "Publishing…" : "Publish"}</button>}
        <a className={demo.status === "APPROVED" ? "button-secondary" : "button-quiet"} href={cardLink(lead)}>{demo.status === "APPROVED" ? "Link and website email" : "Open on Websites"}</a>
      </>}
    {state.errors[lead] && <span className="demo-error" role="alert">{state.errors[lead]}</span>}
    {note && <small className="muted">{note}</small>}
  </div>;
}
