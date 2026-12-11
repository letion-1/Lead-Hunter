"use client";

import { useSyncExternalStore } from "react";
import { DEFAULT_THEME, THEME_KEY, THEMES, isThemeId, type ThemeId } from "./themes";

function apply(id: ThemeId) {
  if (id === DEFAULT_THEME) document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", id);
}

const listeners = new Set<() => void>();
function subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; }
function readTheme(): ThemeId {
  const current = document.documentElement.getAttribute("data-theme");
  return isThemeId(current) ? current : DEFAULT_THEME;
}

export default function ThemePicker() {
  const theme = useSyncExternalStore(subscribe, readTheme, () => DEFAULT_THEME as ThemeId);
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
