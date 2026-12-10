/** Display labels only; API status values are preserved unchanged. */
const labels: Record<string, string> = {
  MANUAL_REVIEW: "Review assessment",
  VERIFY_EVIDENCE: "Verify evidence",
  MORE_RESEARCH_NEEDED: "Research needed",
  CHECK_POSSIBLE_DUPLICATE: "Possible duplicate",
  ai_review_required: "AI review required",
  source_quote_unverified: "Verify source quote",
  insufficient_evidence: "More evidence needed",
  evidence_only: "Website evidence collected",
  not_analyzed: "Not analyzed",
  pending: "Pending review",
  PENDING: "Pending review",
  SHORTLIST: "Shortlisted",
  NEEDS_RESEARCH: "Research requested",
  REJECTED: "Rejected",
  DRAFT: "Internal draft",
  APPROVED: "Approved for outreach",
  completed: "Completed",
  failed: "Failed",
  running: "Running",
  INVALIDATED: "Approval voided by edit",
  REVOKED: "Approval revoked",
};
export function statusLabel(status: string | null | undefined): string {
  if (!status) return "Not started";
  return labels[status] || status.replace(/[_-]+/g, " ").replace(/^./, s => s.toUpperCase());
}
export function statusTone(status: string | null | undefined): "success" | "warning" | "neutral" {
  if (["DRAFT", "SHORTLIST", "APPROVED"].includes(status || "")) return "success";
  if (["source_quote_unverified", "CHECK_POSSIBLE_DUPLICATE", "VERIFY_EVIDENCE", "ai_review_required", "MANUAL_REVIEW"].includes(status || "")) return "warning";
  return "neutral";
}
