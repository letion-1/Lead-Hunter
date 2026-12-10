"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import type { Lead } from "./lead-dashboard";

type Decision =
  | "PENDING"
  | "SHORTLIST"
  | "NEEDS_RESEARCH"
  | "REJECTED";

type HistoryEvent = { id: number; decision: Decision; notes: string; reviewer: string; source: string; created_at: string };

const decisionLabels: Record<Decision, string> = {
  PENDING: "Pending",
  SHORTLIST: "Shortlisted",
  NEEDS_RESEARCH: "Needs more research",
  REJECTED: "Rejected",
};

const decisions: Decision[] = [
  "PENDING",
  "SHORTLIST",
  "NEEDS_RESEARCH",
  "REJECTED",
];

function initialDecision(value: string): Decision {
  return decisions.includes(value as Decision)
    ? (value as Decision)
    : "PENDING";
}

export default function LeadReviewControls({
  lead,
}: {
  lead: Lead;
}) {
  const router = useRouter();

  const [decision, setDecision] = useState<Decision>(
    initialDecision(lead.human_decision)
  );
  const [notes, setNotes] = useState(
    lead.reviewer_notes || ""
  );
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const [history, setHistory] = useState<HistoryEvent[]>([]);

  useEffect(() => {
    let active = true;
    fetch(`/api/leads/review?lead=${encodeURIComponent(lead.lead_number)}`, { cache: "no-store" })
      .then(response => response.ok ? response.json() : { history: [] })
      .then((json: { history?: HistoryEvent[] }) => { if (active) setHistory(json.history || []); })
      .catch(() => { if (active) setHistory([]); });
    return () => { active = false; };
  }, [lead.lead_number]);

  async function saveReview(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();
    setSaving(true);
    setMessage("");

    try {
      const response = await fetch("/api/leads/review", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-intrigue-local": "1" },
        body: JSON.stringify({
          lead_number: lead.lead_number,
          company: lead.company,
          decision,
          notes,
        }),
      });

      const result = await response.json();

      if (!response.ok || !result.ok) {
        throw new Error(
          result.error || "Could not save review"
        );
      }

      setHistory(result.history || []);
      setMessage("Saved to the Lead Hunter database.");
      router.refresh();
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Save failed."
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="review-editor" onSubmit={saveReview}>
      <h3>Review management</h3>

      <label htmlFor="human-decision">
        Human decision
      </label>
      <select
        id="human-decision"
        value={decision}
        onChange={event => {
          setDecision(event.target.value as Decision);
          setMessage("");
        }}
      >
        <option value="PENDING">Pending</option>
        <option value="SHORTLIST">
          Shortlist for further research
        </option>
        <option value="NEEDS_RESEARCH">
          Needs more research
        </option>
        <option value="REJECTED">
          Reject prospect
        </option>
      </select>

      <label htmlFor="reviewer-notes">
        Reviewer notes
      </label>
      <textarea
        id="reviewer-notes"
        rows={5}
        maxLength={2000}
        placeholder="Observations, questions, and next steps..."
        value={notes}
        onChange={event => {
          setNotes(event.target.value);
          setMessage("");
        }}
      />

      <div className="review-footer">
        <span>{notes.length}/2000 characters</span>
        <button disabled={saving} type="submit">
          {saving ? "Saving..." : "Save review"}
        </button>
      </div>

      {message && (
        <p className="review-message" role="status">
          {message}
        </p>
      )}

      <p className="review-safety">
        Shortlisting does not authorize emails, calls,
        or automated outreach. Outreach needs a separate
        approval of the exact proposal in Proposal Studio.
        Moving a prospect off the shortlist withdraws that approval.
      </p>

      {history.length > 0 && (
        <div className="review-history">
          <h4>Decision history</h4>
          <ol>
            {history.slice(0, 10).map(event => (
              <li key={event.id}>
                <strong>{decisionLabels[event.decision] || event.decision}</strong>
                <span> · {new Date(event.created_at).toLocaleString()} · {event.reviewer}{event.source === "legacy_import" ? " (imported)" : ""}</span>
                {event.notes && <p>{event.notes}</p>}
              </li>
            ))}
          </ol>
        </div>
      )}
    </form>
  );
}
