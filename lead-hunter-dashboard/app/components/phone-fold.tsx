"use client";

import { useId, useState, type ReactNode } from "react";

/**
 * Keeps phone pages short: on a small screen the content waits behind one button. On wider
 * screens it is simply there and the button is gone (see "Phone" in globals.css).
 * `section`: a whole titled card; `small`: a few extra buttons; `busy`: keep it open while work runs.
 */
export default function PhoneFold({ label, children, section = false, small = false, busy = false }:
  { label: string; children: ReactNode; section?: boolean; small?: boolean; busy?: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const shown = open || busy;
  return <div className={`phone-fold${section ? " phone-fold-section" : ""}${small ? " phone-fold-small" : ""}${shown ? " phone-fold-open" : ""}`}>
    <button type="button" className="phone-fold-toggle" aria-expanded={shown} aria-controls={id} disabled={busy} onClick={() => setOpen(value => !value)}>
      <span>{label}</span><span className="phone-fold-caret" aria-hidden="true">›</span></button>
    <div className="phone-fold-body" id={id}>{children}</div>
  </div>;
}
