"use client";

// Looks again every `ms` while `on` is true, but only while the page is in view: a tab left open
// in the background used to keep downloading data all day. Coming back to it looks at once.
import { useEffect, useRef } from "react";

export function usePolling(on: boolean, ms: number, look: () => void): void {
  const latest = useRef(look);
  useEffect(() => { latest.current = look; });
  useEffect(() => {
    if (!on) return;
    const run = () => { if (!document.hidden) latest.current(); };
    const timer = window.setInterval(run, ms);
    document.addEventListener("visibilitychange", run);
    return () => { window.clearInterval(timer); document.removeEventListener("visibilitychange", run); };
  }, [on, ms]);
}
