// The colour palettes offered in Settings > Appearance. Each id (except the default
// "midnight") matches a :root[data-theme="…"] block in globals.css.
export const THEME_KEY = "lh-theme";
export const DEFAULT_THEME = "midnight";

export const THEMES = [
  { id: "midnight", name: "Midnight", note: "Navy glass sidebar, warm canvas, gold. The INTRIGUE look.", side: "#0f1b2f", canvas: "#f3f1ec", card: "#ffffff", accent: "#c3a46a" },
  { id: "porcelain", name: "Porcelain", note: "All light and airy, frosted white sidebar, gold accents.", side: "#ffffff", canvas: "#f5f5f7", card: "#ffffff", accent: "#c3a46a" },
  { id: "night", name: "Night", note: "Dark mode with champagne gold. Easy on the eyes at night.", side: "#060c17", canvas: "#0b1424", card: "#1a2840", accent: "#d6b97f" },
  { id: "emerald", name: "Emerald", note: "Deep forest green with gold. Calm and premium.", side: "#0a241c", canvas: "#f0f2ec", card: "#ffffff", accent: "#c3a46a" },
  { id: "bordeaux", name: "Bordeaux", note: "Rich wine red with rose gold. Warm and confident.", side: "#2a0c16", canvas: "#f5efec", card: "#ffffff", accent: "#c48a6a" },
  { id: "ocean", name: "Ocean", note: "Deep sea blue with fresh teal. Clear and modern.", side: "#091e2d", canvas: "#edf3f5", card: "#ffffff", accent: "#2f9e9a" },
  { id: "graphite", name: "Graphite", note: "Neutral greys with a bright blue accent, like a Mac.", side: "#1c1c1e", canvas: "#f2f2f7", card: "#ffffff", accent: "#0a84ff" },
  { id: "sand", name: "Sand", note: "Light warm beige with terracotta. Soft and earthy.", side: "#fffaf2", canvas: "#f6f0e6", card: "#ffffff", accent: "#c0673f" },
] as const;

export type ThemeId = (typeof THEMES)[number]["id"];
export const THEME_IDS: readonly string[] = THEMES.map(theme => theme.id);
export const isThemeId = (value: string | null): value is ThemeId => value !== null && THEME_IDS.includes(value);
