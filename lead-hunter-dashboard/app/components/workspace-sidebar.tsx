"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { useMode } from "./use-mode";

type IconName = "overview" | "opportunities" | "prospects" | "discover" | "import" | "research" | "proposals" | "arrow" | "menu" | "close";

function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  const base = { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.7, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true as const };
  switch (name) {
    case "overview": return <svg {...base}><rect x="3" y="3" width="8" height="8" rx="1.5"/><rect x="13" y="3" width="8" height="5" rx="1.5"/><rect x="13" y="10" width="8" height="11" rx="1.5"/><rect x="3" y="13" width="8" height="8" rx="1.5"/></svg>;
    case "opportunities": return <svg {...base}><path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/></svg>;
    case "prospects": return <svg {...base}><circle cx="9" cy="8" r="3"/><path d="M3.5 20v-2a5.5 5.5 0 0 1 11 0v2M17 5.5a3 3 0 0 1 0 5.7M17 15a4.5 4.5 0 0 1 3.5 4.5V20"/></svg>;
    case "discover": return <svg {...base}><circle cx="11" cy="11" r="7.5"/><path d="m16.5 16.5 5 5M11 7v8M7 11h8"/></svg>;
    case "import": return <svg {...base}><path d="M12 3v12m-4-4 4 4 4-4M4 16v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg>;
    case "research": return <svg {...base}><path d="M9 3a6 6 0 0 0-3 11.2V19a2 2 0 0 0 2 2h3M15 3a6 6 0 0 1 3 11.2V19a2 2 0 0 1-2 2h-3M9 3v18M15 3v18M9 10h6M9 15h6"/></svg>;
    case "proposals": return <svg {...base}><path d="M7 3h7l5 5v13H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2ZM14 3v6h5M9 13h6M9 17h6"/></svg>;
    case "arrow": return <svg {...base}><path d="M5 12h14m-6-6 6 6-6 6"/></svg>;
    case "menu": return <svg {...base}><path d="M4 7h16M4 12h16M4 17h16"/></svg>;
    default: return <svg {...base}><path d="M5 5l14 14M19 5 5 19"/></svg>;
  }
}

const navigation: { section: string; items: { href: string; label: string; icon: IconName; hint: string }[] }[] = [
  { section: "WORKSPACE", items: [
    { href: "/overview", label: "Overview", icon: "overview", hint: "Your acquisition pulse" },
    { href: "/opportunities", label: "Top opportunities", icon: "opportunities", hint: "Ranked with reasons" },
    { href: "/analytics", label: "Analytics", icon: "overview", hint: "What converts, who to contact next" },
    { href: "/", label: "Prospects", icon: "prospects", hint: "Review and qualify" },
  ] },
  { section: "ACQUISITION FLOW", items: [
    { href: "/discovery", label: "Discover", icon: "discover", hint: "Find businesses" },
    { href: "/discovery/import", label: "Import leads", icon: "import", hint: "Validate and add" },
    { href: "/research", label: "AI Research", icon: "research", hint: "Gather evidence" },
    { href: "/proposals", label: "Outreach", icon: "proposals", hint: "Write, approve and send first emails" },
    { href: "/social", label: "Social", icon: "discover", hint: "Posts, videos, publishing" },
    { href: "/connections", label: "Connections", icon: "import", hint: "Outlook, Sheets, do-not-contact" },
    { href: "/settings", label: "Settings", icon: "menu", hint: "Workspaces, team, keys, audit log" },
  ] },
];

export default function WorkspaceSidebar() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const mode = useMode();
  useEffect(() => { setOpen(false); }, [pathname]);

  return <>
    <div className="mobile-workspace-bar">
      <Link href="/overview" className="mobile-brand"><span className="mobile-mark">I.</span><span>INTRIGUE <b>Lead Hunter</b></span></Link>
      <button className="mobile-nav-toggle" type="button" aria-label={open ? "Close navigation" : "Open navigation"} aria-expanded={open} onClick={() => setOpen(value => !value)}><Icon name={open ? "close" : "menu"}/></button>
    </div>
    {open && <button type="button" aria-label="Close navigation" className="nav-scrim" onClick={() => setOpen(false)}/>}
    <aside className={`sidebar${open ? " sidebar-open" : ""}`} aria-label="Main navigation">
      <Link href="/overview" className="brand" aria-label="INTRIGUE Lead Hunter Overview">
        <span className="brand-symbol">I<span>.</span></span>
        <span className="brand-copy"><strong>INTRIGUE</strong><small>LEAD HUNTER</small></span>
      </Link>
      <div className="workspace-tag"><span className="status-spark"/> {mode === "hosted" ? "ONLINE WORKSPACE" : "LOCAL WORKSPACE"} <span className="tag-version">V2.1</span></div>
      <nav className="nav-sections" aria-label="Workspace pages">
        {navigation.map(group => <div className="nav-group" key={group.section}>
          <div className="side-label">{group.section}</div>
          {group.items.map(item => {
            const active = item.href === "/" ? pathname === "/" : pathname === item.href;
            return <Link key={item.href} href={item.href} aria-current={active ? "page" : undefined} className={`nav-link${active ? " nav-link-active" : ""}`}>
              <span className="nav-icon"><Icon name={item.icon}/></span>
              <span className="nav-copy"><strong>{item.label}</strong><small>{item.hint}</small></span>
              {active && <span className="nav-link-current"/>}
            </Link>;
          })}
        </div>)}
      </nav>
      <div className="side-bottom">
        <div className="safety-head"><span className="safety-dot"/> SAFE MODE ACTIVE</div>
        <p>No automatic emails, calls or posting. Each email is sent only when you approve it and click Send.</p>
        <div className="side-bottom-foot">INTRIGUE STUDIOS <Icon name="arrow" size={14}/></div>
      </div>
    </aside>
  </>;
}
