"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import FalconMark from "./falcon-mark";
import { useMode } from "./use-mode";
import { Icon, type IconName } from "./icons";

type NavItem = { href: string; label: string; icon: IconName; hint: string };

// Ordered the way the work happens: find, win, measure, set up.
const navigation: { section: string; items: NavItem[] }[] = [
  { section: "Home", items: [
    { href: "/overview", label: "Overview", icon: "home", hint: "Your start page and next step" },
  ] },
  { section: "Find", items: [
    { href: "/discovery", label: "Discover", icon: "compass", hint: "Find businesses" },
    { href: "/discovery/import", label: "Import leads", icon: "tray", hint: "Validate and add" },
    { href: "/opportunities", label: "Top opportunities", icon: "spark", hint: "Ranked with reasons" },
    { href: "/websites", label: "Websites", icon: "globe", hint: "Businesses that need a new website" },
  ] },
  { section: "Win", items: [
    { href: "/", label: "Prospects", icon: "people", hint: "Review and qualify" },
    { href: "/research", label: "AI Research", icon: "flask", hint: "Gather evidence" },
    { href: "/proposals", label: "Outreach", icon: "paperplane", hint: "Write, approve and send first emails" },
    { href: "/replies", label: "Replies & pipeline", icon: "inbox", hint: "Replies, follow-ups, deals" },
    { href: "/websites/clients", label: "Website clients", icon: "globe", hint: "Proposals, invoices, care plans" },
    { href: "/social", label: "Social", icon: "megaphone", hint: "Posts, videos, publishing" },
    { href: "/ads", label: "Ads", icon: "target", hint: "Competitor research, Meta campaigns" },
  ] },
  { section: "Create", items: [
    { href: "/studio", label: "Video studio", icon: "film", hint: "AI video ads and clips, price shown before each step" },
  ] },
  { section: "Measure", items: [
    { href: "/analytics", label: "Analytics", icon: "chart", hint: "What converts, who to contact next" },
  ] },
  { section: "Set up", items: [
    { href: "/connections", label: "Connections", icon: "plug", hint: "Outlook, Sheets, do-not-contact" },
    { href: "/settings", label: "Settings", icon: "gear", hint: "My business, team, keys, appearance" },
  ] },
];

export default function WorkspaceSidebar() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const mode = useMode();
  useEffect(() => { setOpen(false); }, [pathname]);

  return <>
    <div className="mobile-workspace-bar">
      <Link href="/overview" className="mobile-brand"><span className="mobile-mark"><FalconMark/></span><span>LEAD HUNTER <b>BY INTRIGUE</b></span></Link>
      <button className="mobile-nav-toggle" type="button" aria-label={open ? "Close navigation" : "Open navigation"} aria-expanded={open} onClick={() => setOpen(value => !value)}><Icon name={open ? "close" : "menu"}/></button>
    </div>
    {open && <button type="button" aria-label="Close navigation" className="nav-scrim" onClick={() => setOpen(false)}/>}
    <aside className={`sidebar${open ? " sidebar-open" : ""}`} aria-label="Main navigation">
      <Link href="/overview" className="brand" aria-label="INTRIGUE Lead Hunter Overview">
        <span className="brand-symbol"><FalconMark/></span>
        <span className="brand-copy"><strong>LEAD HUNTER</strong><small>BY INTRIGUE</small></span>
      </Link>
      <div className="workspace-tag"><span className="status-spark"/> {mode === "hosted" ? "Online workspace" : "Local workspace"} <span className="tag-version">v3</span></div>
      <nav className="nav-sections" aria-label="Workspace pages">
        {navigation.map(group => <div className="nav-group" key={group.section}>
          <div className="side-label">{group.section}</div>
          {group.items.map(item => {
            const active = item.href === "/" ? pathname === "/" : pathname === item.href;
            return <Link key={item.href} href={item.href} title={item.hint} aria-current={active ? "page" : undefined} className={`nav-link${active ? " nav-link-active" : ""}`}>
              <span className="nav-icon"><Icon name={item.icon}/></span>
              <span className="nav-copy"><strong>{item.label}</strong><small>{item.hint}</small></span>
            </Link>;
          })}
        </div>)}
      </nav>
      <div className="side-bottom">
        <div className="safety-card">
          <div className="safety-head"><span className="safety-dot"/> Safe mode on</div>
          <p>Nothing is emailed, called or posted automatically. You approve each one first.</p>
        </div>
        <a className="side-bottom-foot" href="https://intriguestudios.de" target="_blank" rel="noreferrer">INTRIGUE STUDIOS <Icon name="arrow" size={13}/></a>
      </div>
    </aside>
  </>;
}
