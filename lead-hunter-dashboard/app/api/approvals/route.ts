// Human approval of a proposal for outreach. Approval pins the exact proposal
// content; it is voided by any edit, by un-shortlisting the prospect, or by revoking.
// Approval does not send anything: Lead Hunter has no sending capability yet, and
// any future sender must check isApprovedForOutreach() immediately before sending.
import { approvalHistory, getProspect, reviewerName } from "../../lib/db";
import { isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { approveDraft, revokeApproval } from "../../proposal-store";

const LEAD_ID = /^(?:[0-9]{1,5}|imp-[a-f0-9]{24})$/;

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const lead = new URL(request.url).searchParams.get("lead") || "";
  if (!LEAD_ID.test(lead)) return Response.json({ error: "Invalid lead" }, { status: 400 });
  if (!(await getProspect(lead))) return Response.json({ error: "Prospect not found" }, { status: 404 });
  return Response.json({ history: (await approvalHistory(lead)) }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 4000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
  const lead = body.lead_number;
  const reason = typeof body.reason === "string" ? body.reason.trim().slice(0, 500) : "";
  if (typeof lead !== "string" || !LEAD_ID.test(lead)) return Response.json({ error: "Invalid lead" }, { status: 400 });
  try {
    let outcome;
    if (body.action === "approve") {
      // The reviewer must confirm explicitly and approve the exact version they read.
      if (body.confirm !== true || typeof body.content_hash !== "string" || !/^[a-f0-9]{64}$/.test(body.content_hash)) {
        return Response.json({ error: "Approval must be confirmed for the version you reviewed." }, { status: 400 });
      }
      outcome = await approveDraft(lead, body.content_hash, reviewerName(), reason);
    } else if (body.action === "revoke") {
      outcome = await revokeApproval(lead, reviewerName(), reason || "Revoked by reviewer");
    } else {
      return Response.json({ error: "Invalid action" }, { status: 400 });
    }
    if ("error" in outcome) return Response.json({ error: outcome.error }, { status: outcome.code });
    return Response.json({ ok: true, proposal: outcome.proposal, history: (await approvalHistory(lead)) },
      { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Approval change failed", error);
    return Response.json({ error: "Could not change approval" }, { status: 500 });
  }
}
