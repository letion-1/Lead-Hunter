"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import FalconMark from "./falcon-mark";
import { useMode } from "./use-mode";
import { Icon } from "./icons";
import { navigation, phoneBar, phoneMenu } from "./navigation";

export default function WorkspaceSidebar() {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const mode = useMode();
  useEffect(() => { setOpen(false); }, [pathname]);
  // The page behind the phone menu stays still, and Escape closes the menu.
  useEffect(() => {
    if (!open) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setOpen(false); };
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", close);
    return () => { document.body.style.overflow = ""; window.removeEventListener("keydown", close); };
  }, [open]);
  const inBar = phoneBar.some(item => item.href === pathname);

  return <>
    <div className="mobile-workspace-bar">
      <Link href="/overview" className="mobile-brand"><span className="mobile-mark"><FalconMark/></span><span>LEAD HUNTER <b>BY INTRIGUE</b></span></Link>
    </div>
    {open && <nav className="phone-menu" id="phone-menu" aria-label="All pages">
      {phoneMenu.map(group => <div className="phone-menu-group" key={group.section}>
        <h2>{group.section}</h2>
        <div className="phone-menu-items">{group.items.map(item => <Link key={item.href} href={item.href} onClick={() => setOpen(false)}
          aria-current={pathname === item.href ? "page" : undefined} className="phone-menu-link"><Icon name={item.icon} size={22}/><span>{item.label}</span></Link>)}</div>
      </div>)}
    </nav>}
    <nav className="phone-bar" aria-label="Main pages">
      {phoneBar.map(item => <Link key={item.href} href={item.href} onClick={() => setOpen(false)} aria-current={!open && pathname === item.href ? "page" : undefined}>
        <Icon name={item.icon} size={23}/><span>{item.short}</span></Link>)}
      <button type="button" aria-expanded={open} aria-controls="phone-menu" className={open || !inBar ? "active" : ""} onClick={() => setOpen(value => !value)}>
        <Icon name={open ? "close" : "menu"} size={23}/><span>{open ? "Close" : "Menu"}</span></button>
    </nav>
    <aside className="sidebar" aria-label="Main navigation">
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
