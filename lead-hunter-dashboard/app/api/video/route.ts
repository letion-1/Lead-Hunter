// Video studio: list projects and presets, create, storyboard, edit, price and run steps.
// Steps that cost money need the exact price the person saw (quote hash), a confirmation
// and an owner or admin; see video-store.ts.
import {
  busy, createProject, createQuick, events, fromAd, quote, readProject, releaseStopped, removeProject, saveProject, startRun, storyboard, studioEnabled, studioProjects,
  type Action, type Project,
} from "../../video-store";
import { createEdit, EDIT_STEPS, moveEdit } from "../../video-editor";
import { keepGenerations } from "../../video-gallery";
import { adminOnly, isAdmin, isLocalRequest, isLocalWrite, localOnly, readJsonObject } from "../../lib/local-request";
import { openJobs } from "../../lib/jobs";
import { setting } from "../../lib/settings";
import { FALLBACK_MODELS, imageModels, maxSpend, stillCost, stillModelId, videoModelId, videoModels } from "../../lib/video-ai";
import { ASPECTS, CAMERA, RECIPES, STYLES } from "../../lib/video-presets";

export const maxDuration = 300;
const HASH = /^[a-f0-9]{64}$/;
const ACTIONS: Action[] = ["stills", "clips", "finish", "upscale", ...EDIT_STEPS];

async function view(project: Project) {
  return { ...project, busy: busy(project), events: await events(project.id) };
}

export async function GET(request: Request) {
  if (!(await isLocalRequest(request))) return localOnly();
  const key = Boolean(setting("OPENROUTER_API_KEY"));
  const [{ models, live }, images] = await Promise.all([key ? videoModels() : { models: FALLBACK_MODELS, live: false },
    key ? imageModels() : [{ id: stillModelId(), label: stillModelId() }]]);
  const projects = await studioProjects();
  await keepGenerations(projects);
  return Response.json({
    projects: await Promise.all(projects.map(async project => view(await releaseStopped(project)))),
    presets: { camera: CAMERA, styles: STYLES, recipes: RECIPES, aspects: ASPECTS },
    image_models: images,
    models: models.map(m => ({ id: m.id, label: m.label, resolutions: m.resolutions, min: m.min, max: m.max, audio: m.audio })),
    setup: { enabled: studioEnabled(), ai: Boolean(setting("OPENROUTER_API_KEY")), lips: Boolean(setting("FAL_KEY")), live_prices: live, video_model: videoModelId(), still_model: stillModelId(),
      still_cost: stillCost(), max_spend: maxSpend(), admin: isAdmin(), worker_jobs: (await openJobs("video_studio")).length },
  }, { headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request) {
  if (!(await isLocalWrite(request))) return localOnly();
  const body = await readJsonObject(request, 80000);
  if (!body) return Response.json({ error: "Invalid JSON" }, { status: 400 });
  try {
    if (body.action === "create") {
      const project = await createProject({ title: String(body.title || ""), brief: String(body.brief || ""), recipe: String(body.recipe || ""),
        aspect: String(body.aspect || ""), style: String(body.style || "") });
      return Response.json({ project: await view(project) });
    }
    if (body.action === "quick") return Response.json({ project: await view(await createQuick(body)) });
    if (body.action === "from_ad") {
      const project = await fromAd(Number(body.campaign), String(body.ad || ""));
      return Response.json({ project: await view(project), note: "Made a video from the ad. Its pictures are the first frames; check the shots, then animate." });
    }
    if (body.action === "edit") return Response.json({ project: await view(await createEdit({ asset: Number(body.asset) || 0, project: Number(body.project) || 0 })) });
    const id = Number(body.id);
    if (!Number.isInteger(id) || id < 1) return Response.json({ error: "Invalid video" }, { status: 400 });
    const found = await readProject(id);
    const project = found && await releaseStopped(found);
    if (!project) return Response.json({ error: "Video not found." }, { status: 404 });
    const shots = Array.isArray(body.shots) ? body.shots.map(String).slice(0, 30) : [];
    let outcome;
    switch (body.action) {
      case "save": outcome = await saveProject(id, (body.project && typeof body.project === "object" ? body.project : {}) as Record<string, unknown>); break;
      case "storyboard":
        if (!setting("OPENROUTER_API_KEY")) return Response.json({ error: "Add the OpenRouter key in Settings > AI first." }, { status: 409 });
        outcome = { code: 200 as const, project: await storyboard(id), note: "The AI planned the shots. Change anything you like, then make the pictures." };
        break;
      case "quote": {
        const step = String(body.step) as Action;
        if (!ACTIONS.includes(step)) return Response.json({ error: "Unknown step" }, { status: 400 });
        return Response.json({ quote: await quote(project, step, shots) });
      }
      case "run": {
        const step = String(body.step) as Action;
        if (!ACTIONS.includes(step)) return Response.json({ error: "Unknown step" }, { status: 400 });
        if (body.confirm !== true || typeof body.quote_hash !== "string" || !HASH.test(body.quote_hash)) return Response.json({ error: "Confirm the price first." }, { status: 400 });
        if (!isAdmin()) return adminOnly();
        outcome = await startRun(id, step, shots, body.quote_hash);
        break;
      }
      case "undo": outcome = await moveEdit(id, -1); break;
      case "redo": outcome = await moveEdit(id, 1); break;
      case "delete": outcome = await removeProject(id, body.keep === true); break;
      default: return Response.json({ error: "Unknown action" }, { status: 400 });
    }
    const current = await readProject(id);
    if ("error" in outcome) return Response.json({ error: outcome.error, project: current ? await view(current) : null }, { status: outcome.code });
    return Response.json({ project: current ? await view(current) : null, note: outcome.note || "" });
  } catch (error) {
    console.error("Video studio request failed", error);
    return Response.json({ error: error instanceof Error ? error.message : "Request failed" }, { status: 500 });
  }
}
