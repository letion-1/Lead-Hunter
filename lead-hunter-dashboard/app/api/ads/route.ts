// Ad campaigns: list, build from a website, edit, approve, create in Meta (paused),
// launch and pause. Launching spends money, so it needs an approved plan, a confirmation
// and an owner or admin; see ads-store.ts.
import {
  approvalBlocker, approve, createInMeta, events, launchBlocker, launchCampaign, listCampaigns, metaBlocker, pauseCampaign, planHash,
  readCampaign, remove, revoke, savePlan, startBuild, startMorePictures, type Campaign,
} from "../../ads-store";
import { adminOnly, isAdmin, isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { adsReady, adsSetupGaps, COUNTRIES, libraryReady, managerLink } from "../../lib/meta-ads";
import { imageModel } from "../../lib/ads-ai";
import { readProfile } from "../../lib/business-profile";
import { openJobs } from "../../lib/jobs";
import { setting } from "../../lib/settings";

export const maxDuration = 300;
const HASH = /^[a-f0-9]{64}$/;

async function view(campaign: Campaign) {
  return { ...campaign, content_hash: planHash(campaign), approval_blocker: approvalBlocker(campaign), meta_blocker: metaBlocker(campaign),
    launch_blocker: launchBlocker(campaign), manager_link: campaign.meta ? managerLink(campaign.meta) : "", events: await events(campaign.id) };
}

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const campaigns = await listCampaigns();
  return Response.json({
    campaigns: await Promise.all(campaigns.map(view)),
    setup: { ai: Boolean(setting("OPENROUTER_API_KEY")), library: libraryReady(), meta: adsReady(), gaps: adsSetupGaps(), image_model: imageModel(),
      max_budget: Math.max(5, Number(setting("ADS_DAILY_BUDGET_MAX")) || 50), website: (await readProfile()).website, worker_jobs: (await openJobs("ads_build")).length },
    countries: COUNTRIES,
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 60000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
  try {
    if (body.action === "build") {
      if (!setting("OPENROUTER_API_KEY")) return Response.json({ error: "Add the OpenRouter key in Settings > AI first." }, { status: 409 });
      const campaign = await startBuild({ website: String(body.website || ""), brief: String(body.brief || ""), country: String(body.country || "DE"),
        language: body.language === "en" ? "en" : "de" });
      return Response.json({ campaign: await view(campaign) });
    }
    const id = Number(body.id);
    if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Invalid campaign" }, { status: 400 });
    const needsHash = ["approve", "create", "launch"].includes(String(body.action));
    if (needsHash && (body.confirm !== true || typeof body.content_hash !== "string" || !HASH.test(body.content_hash))) {
      return Response.json({ error: "Confirm the exact campaign." }, { status: 400 });
    }
    if (body.action === "launch" && !isAdmin()) return adminOnly();
    const hash = String(body.content_hash || "");
    let outcome;
    switch (body.action) {
      case "save": outcome = await savePlan(id, (body.plan && typeof body.plan === "object" ? body.plan : {}) as Record<string, unknown>); break;
      case "pictures": outcome = await startMorePictures(id, String(body.ad || "")); break;
      case "approve": outcome = await approve(id, hash); break;
      case "revoke": outcome = await revoke(id); break;
      case "create": outcome = await createInMeta(id, hash); break;
      case "launch": outcome = await launchCampaign(id, hash); break;
      case "pause": outcome = await pauseCampaign(id); break;
      case "delete": outcome = await remove(id); break;
      default: return Response.json({ error: "Unknown action" }, { status: 400 });
    }
    const current = await readCampaign(id);
    if ("error" in outcome) return Response.json({ error: outcome.error, campaign: current ? await view(current) : null }, { status: outcome.code });
    return Response.json({ campaign: current ? await view(current) : null, note: outcome.note || "" });
  } catch (error) {
    console.error("Ads request failed", error);
    return Response.json({ error: error instanceof Error ? error.message : "Request failed" }, { status: 500 });
  }
}
