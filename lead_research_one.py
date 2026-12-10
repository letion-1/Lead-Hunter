"""INTRIGUE Lead Hunter: research one prospect.

Reads the business's public website (up to 6 pages, robots.txt respected), detects
evidence-backed signals, matches them to INTRIGUE services, optionally asks the AI for
sharper opportunities (every AI quote is verified on the page), scores the prospect and
stores it all in the database.

Never sends messages and never changes prospects, reviews, proposals or approvals.

  .venv\\Scripts\\python lead_research_one.py --lead-number 4 [--ai]
"""
from __future__ import annotations

import argparse
import json
import re
import sys
from datetime import datetime, timezone

import requests

import lead_db
import opportunity
import research_engine

LEAD_ID = re.compile(r"(?:[0-9]{1,5}|imp-[a-f0-9]{24})")


def legacy_fields(opps: list[opportunity.Opportunity]) -> dict:
    """Fields the proposal workflow reads (one verified quote of 6-20 words from the AI review)."""
    for opp in opps:
        if opp.source == "rules":
            continue
        for item in opp.evidence:
            quote = item.get("quote", "")
            if item.get("signal") == "ai" and 6 <= len(quote.split()) <= 20:
                return {
                    "ai_status": "ai_review_required", "source_url": item["url"], "source_quote": quote,
                    "fit_hypothesis": {"high": "high", "medium": "medium"}.get(opp.confidence, "low"),
                    "confidence": opp.confidence, "potential_opportunity": opp.hypothesis,
                    "discovery_question": opp.insight_question, "suggested_service": opp.service,
                }
    return {}


CARRIED = ("ai_status", "source_url", "source_quote", "fit_hypothesis", "confidence", "potential_opportunity",
           "discovery_question", "observed", "ai_summary", "ai_model", "suggested_service")


def carry_over(previous: dict | None, pages: list[dict]) -> dict:
    """An evidence-only re-run keeps an earlier AI finding if its quote is still on the website."""
    if not previous or previous.get("ai_status") != "ai_review_required":
        return {}
    if not opportunity.quote_on_page(previous.get("source_url", ""), previous.get("source_quote", ""), pages, 6, 20):
        return {}
    kept = {k: previous[k] for k in CARRIED if previous.get(k)}
    kept["ai_carried_from"] = previous.get("updated_at", "")
    return kept


def rescore(number: str, conn) -> dict | None:
    """Recompute opportunities and score from stored research (no website visit, no AI call)."""
    lead, data = lead_db.get_prospect(conn, number), lead_db.get_research(conn, number)
    if not lead or not data or "signals" not in data:
        return None
    status = str(data.get("evidence_status") or "")
    if research_engine.retry_after_hours(status) is not None:
        lead_db.save_research(conn, number, data, [], None)  # unreadable: unscored until retried
        return None
    signals = research_engine.signals_by_id(data["signals"])
    pages = data.get("pages") or []
    opps = opportunity.match_services(lead, signals, status)
    verified = 0
    if isinstance(data.get("ai_review"), dict):
        opps, verified, _ = opportunity.merge_ai(opps, data["ai_review"], pages)
    score = opportunity.score_prospect(lead, signals, opps, status, verified)
    lead_db.save_research(conn, number, data, [o.as_dict() for o in opps], score)
    return score


def x_post_page(lead: dict) -> research_engine.Page | None:
    """The public X post that made this business a lead, read as one more evidence page."""
    text = (lead.get("source_quote") or "").strip()
    url = (lead.get("discovery_source_url") or "").strip()
    if not str(lead.get("data_source") or "").startswith("x_") or not text or not url.startswith("https://x.com/"):
        return None
    return research_engine.Page(url=url, kind="x_post", title="Post on X", text=text)


def research(number: str, use_ai: bool, conn=None, fetcher=None, post=requests.post) -> dict:
    own = conn is None
    conn = conn or lead_db.connect()
    try:
        lead = lead_db.get_prospect(conn, number)
        if lead is None:
            raise ValueError("Prospect not found in the database")
        key, model = opportunity.openrouter_settings()
        if use_ai and not key:
            raise ValueError("OPENROUTER_API_KEY is not configured")

        site = research_engine.crawl(lead.get("website") or "", fetcher)
        x_post = x_post_page(lead)
        if x_post and site.pages:  # only alongside a readable website, so the status stays meaningful
            site.pages.append(x_post)
        signals = research_engine.signals_by_id(research_engine.detect_signals(site))
        pages = [p.excerpt() for p in site.pages]
        opps = opportunity.match_services(lead, signals, site.status)

        output = {
            "lead_number": number, "company": lead.get("company", ""), "website": lead.get("website", ""),
            "updated_at": datetime.now(timezone.utc).isoformat(), "evidence_status": site.status,
            "pages_read": len(pages), "pages": pages, "signals": list(signals.values()),
            "ai_status": "evidence_only", "ai_summary": "", "ai_model": "", "ai_rejected_quotes": 0,
            "source_url": "", "source_quote": "", "fit_hypothesis": "", "confidence": "",
            "potential_opportunity": "", "discovery_question": "", "observed": "",
            "draft_for_manual_review": "", "contact_permission": "NOT_ASSESSED_DO_NOT_SEND",
        }
        verified = 0
        if use_ai:
            if not pages:
                output["ai_status"] = "insufficient_evidence"
            else:
                review = opportunity.ai_review(lead, pages, signals, key, model, post=post)
                opps, verified, rejected = opportunity.merge_ai(opps, review, pages)
                summary = str(review.get("summary") or "")[:600]
                output.update({"ai_summary": summary, "observed": summary, "ai_model": model, "ai_review": review,
                               "ai_rejected_quotes": rejected, "ai_status": "source_quote_unverified"})
                output.update(legacy_fields(opps))
        else:
            output.update(carry_over(lead_db.get_research(conn, number), pages))

        # A timeout or a block says nothing about the business: store the attempt, but leave
        # the prospect unscored so it is retried later instead of ranking low.
        if research_engine.retry_after_hours(site.status) is not None:
            opps, score = [], None
        else:
            score = opportunity.score_prospect(lead, signals, opps, site.status, verified)
        lead_db.save_research(conn, number, output, [o.as_dict() for o in opps], score)
        return {"ok": True, "lead_number": number, "evidence_status": site.status, "pages_read": len(pages),
                "ai_status": output["ai_status"], "score": score["score"] if score else None,
                "opportunities": len(opps), "top_service": score["top_service"] if score else ""}
    finally:
        if own:
            conn.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Research one prospect")
    parser.add_argument("--lead-number", required=True)
    parser.add_argument("--ai", action="store_true", help="Also run the AI review (needs OPENROUTER_API_KEY)")
    args = parser.parse_args()
    if not LEAD_ID.fullmatch(args.lead_number):
        raise SystemExit("Invalid lead number")
    try:
        print(json.dumps(research(args.lead_number, args.ai)))
    except Exception as err:
        # Avoid printing tokens or URL query strings in logs.
        print(f"Research failed: {type(err).__name__}: {str(err)[:150]}", file=sys.stderr)
        raise SystemExit(1)
