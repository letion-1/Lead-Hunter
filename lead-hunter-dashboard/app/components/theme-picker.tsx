"use client";

import { useSyncExternalStore } from "react";

export const THEME_KEY = "lh-theme";
const THEMES = [
  { id: "midnight", name: "Midnight", note: "Navy glass sidebar, warm canvas, gold. The INTRIGUE look.", side: "#0f1b2f", canvas: "#f3f1ec", card: "#ffffff", accent: "#c3a46a" },
  { id: "porcelain", name: "Porcelain", note: "All light and airy, frosted white sidebar, gold accents.", side: "#ffffff", canvas: "#f5f5f7", card: "#ffffff", accent: "#c3a46a" },
  { id: "night", name: "Night", note: "Dark mode with champagne gold. Easy on the eyes at night.", side: "#060c17", canvas: "#0b1424", card: "#1a2840", accent: "#d6b97f" },
] as const;
type ThemeId = (typeof THEMES)[number]["id"];

function apply(id: ThemeId) {
  if (id === "midnight") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", id);
}

const listeners = new Set<() => void>();
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
function readTheme(): ThemeId {
  const current = document.documentElement.getAttribute("data-theme");
  return current === "porcelain" || current === "night" ? current : "midnight";
}

export default function ThemePicker() {
  const theme = useSyncExternalStore(subscribe, readTheme, () => "midnight" as ThemeId);
  function choose(id: ThemeId) {
    apply(id);
    try { localStorage.setItem(THEME_KEY, id); } catch { /* private mode: still applies for this visit */ }
    listeners.forEach(listener => listener());
  }
  return <section className="card">
    <h2>Appearance</h2>
    <p className="muted">Choose a colour palette. It is saved in this browser only and changes nothing else.</p>
    <div className="theme-options" role="group" aria-label="Colour palette">
      {THEMES.map(t => <button key={t.id} type="button" className="theme-option" aria-pressed={theme === t.id} onClick={() => choose(t.id)}>
        <span className="theme-preview" style={{ background: t.canvas, ["--p-card" as string]: t.card, ["--p-accent" as string]: t.accent }}>
          <i style={{ background: t.side }}/><b/>
        </span>
        <strong>{t.name}</strong>
        <small>{t.note}</small>
      </button>)}
    </div>
  </section>;
}
