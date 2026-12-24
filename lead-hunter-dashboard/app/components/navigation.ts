import type { IconName } from "./icons";

export type NavItem = { href: string; label: string; icon: IconName; hint: string };
export type NavGroup = { section: string; items: NavItem[] };

// Ordered the way the work happens: find, win, measure, set up.
export const navigation: NavGroup[] = [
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

const item = (href: string) => navigation.flatMap(group => group.items).find(entry => entry.href === href)!;

// On a phone the pages used every day sit in the bar at the bottom...
export const phoneBar: (NavItem & { short: string })[] = [
  { ...item("/overview"), short: "Home" },
  { ...item("/"), short: "Prospects" },
  { ...item("/proposals"), short: "Outreach" },
  { ...item("/replies"), short: "Replies" },
];
// ...and everything else is one tap away behind Menu.
export const phoneMenu: NavGroup[] = [
  { section: "Find clients", items: ["/discovery", "/opportunities", "/research", "/discovery/import"].map(item) },
  { section: "Create and promote", items: ["/studio", "/ads", "/social"].map(item) },
  { section: "Websites service", items: ["/websites", "/websites/clients"].map(item) },
  { section: "Results and setup", items: ["/analytics", "/connections", "/settings"].map(item) },
];
