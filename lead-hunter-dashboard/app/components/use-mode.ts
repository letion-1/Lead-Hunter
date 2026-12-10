"use client";

import { useEffect, useState } from "react";

/** "hosted" when the dashboard runs online with sign-in, "local" on this PC. */
export function useMode(): "local" | "hosted" | null {
  const [mode, setMode] = useState<"local" | "hosted" | null>(null);
  useEffect(() => {
    fetch("/api/health", { cache: "no-store" }).then(r => r.json())
      .then((j: { mode?: string }) => setMode(j.mode === "hosted" ? "hosted" : "local")).catch(() => undefined);
  }, []);
  return mode;
}
