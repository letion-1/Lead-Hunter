"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Lead } from "./lead-dashboard";

type Decision =
  | "PENDING"
  | "SHORTLIST"
  | "NEEDS_RESEARCH"
  | "REJECTED";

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

  async function saveReview(
    event: React.FormEvent<HTMLFormElement>
  ) {
    event.preventDefault();
    setSaving(true);
    setMessage("");

    try {
      const response = await fetch("/api/leads/review", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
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

      setMessage("Saved locally.");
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
        or automated outreach.
      </p>
    </form>
  );
}
