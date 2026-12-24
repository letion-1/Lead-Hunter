// The Video studio as an MCP server, so Claude and Codex can use it as a connector.
//
// Transport: MCP "streamable HTTP" in its simple stateless form. Every request is one
// JSON-RPC message (or a batch) POSTed to /api/mcp, answered with plain JSON.
//
// Access: the workspace's VIDEO_CONNECTOR_KEY (Settings > Video studio). It is sent as
// "Authorization: Bearer <key>" (Codex) or as the last part of the address,
// /api/mcp/<key> (Claude custom connectors). Empty key = connector off.
//
// Money: the same rules as the website. create_* and price_step only price; nothing is
// spent until generate / run_step is called with the exact quote_hash, and the tool
// descriptions tell the assistant to get the person's yes on that price first. The
// per-click spending limit (VIDEO_MAX_SPEND_USD) still applies.
import { timingSafeEqual } from "node:crypto";
import {
  busy, createQuick, listProjects, quote, readProject, removeProject, saveFace, saveSong, setQuickAudioStart, startRun, storyboard,
  type Action, type Project,
} from "../video-store";
import { auditHere, listWorkspaces, tenantFor, workspaceById } from "./control";
import { signedMediaUrl } from "./files";
import { setting, loadSettings } from "./settings";
import { beginRequest, enterTenant, hostedMode, leaveTenant } from "./tenant";
import { imageModels, maxSpend, stillModelId, videoModelId, videoModels } from "./video-ai";
import { ASPECTS, MAX_PHOTOS, RECIPES, STYLES } from "./video-presets";

const PROTOCOL = "2025-06-18";
const MAX_FETCH = 60 * 1024 * 1024;
type Json = Record<string, unknown>;

// ------------------------------------------------------------------ access
const same = (a: string, b: string) => {
  const x = Buffer.from(a); const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

/** Find the workspace whose connector key this is and make it current. False when none. */
export async function enterByKey(key: string): Promise<boolean> {
  if (key.length < 24) return false;
  const workspaces = hostedMode() ? await listWorkspaces() : [await workspaceById(1)].filter(Boolean);
  for (const workspace of workspaces) {
    if (!workspace) continue;
    beginRequest();
    enterTenant(tenantFor(workspace, null, "owner"));
    await loadSettings();
    const own = setting("VIDEO_CONNECTOR_KEY") || "";
    if (own.length >= 24 && same(own, key)) return true;
    leaveTenant();
  }
  return false;
}

// ------------------------------------------------------------------ inputs
const str = (v: unknown, max = 3000) => typeof v === "string" ? v.slice(0, max) : "";
const list = (v: unknown) => Array.isArray(v) ? v : [];

/** A file from a public https address (photos, songs). No local or private addresses. */
async function download(url: string): Promise<Buffer> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { throw new Error(`Not a web address: ${url.slice(0, 80)}`); }
  const host = parsed.hostname.toLowerCase();
  if (parsed.protocol !== "https:" || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")
    || /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.includes(":")) throw new Error(`Use a public https address, not ${parsed.host}.`);
  const response = await fetch(parsed, { redirect: "follow", signal: AbortSignal.timeout(60000) });
  if (!response.ok) throw new Error(`${parsed.host} answered ${response.status}.`);
  if (Number(response.headers.get("content-length") || 0) > MAX_FETCH) throw new Error("The file is larger than 60 MB.");
  const data = Buffer.from(await response.arrayBuffer());
  if (data.length > MAX_FETCH) throw new Error("The file is larger than 60 MB.");
  return data;
}
const fromBase64 = (v: string) => Buffer.from(v.replace(/^data:[^;,]+;base64,/, ""), "base64");

async function fileInput(item: unknown): Promise<Buffer> {
  if (typeof item === "string") return /^https:\/\//i.test(item) ? download(item) : fromBase64(item);
  const o = (item || {}) as Json;
  if (typeof o.url === "string") return download(o.url);
  if (typeof o.base64 === "string") return fromBase64(o.base64);
  throw new Error("Give each file as an https address or base64.");
}

// ------------------------------------------------------------------ outputs
async function mediaLink(project: Project, file: string): Promise<string> {
  const signed = await signedMediaUrl(file, 24 * 3600).catch(() => null);
  if (signed) return signed;
  const base = (setting("LEAD_HUNTER_PUBLIC_URL") || process.env.LEAD_HUNTER_PUBLIC_URL || "http://localhost:3000").replace(/\/$/, "");
  return `${base}/api/video/media?id=${project.id}&file=${encodeURIComponent(file)}&download=1`;
}

async function summary(project: Project) {
  const quick = project.settings.quick;
  const shots = await Promise.all(project.shots.map(async (s, n) => {
    const out: Json = { shot: n + 1, id: s.id, seconds: s.seconds, what: s.beat.slice(0, 300),
      picture: s.still.state, video: s.clip.state };
    if (s.still.error) out.picture_error = s.still.error;
    if (s.clip.error) out.video_error = s.clip.error;
    if (s.still.state === "ready" && s.still.file) out.picture_url = await mediaLink(project, s.still.file);
    if (s.clip.state === "ready" && s.clip.file) out.video_url = await mediaLink(project, s.clip.file);
    return out;
  }));
  return {
    id: project.id, title: project.title, kind: quick ? `quick ${quick}` : "shot-by-shot video", busy: busy(project), spent_usd: project.spent_usd,
    aspect: project.settings.aspect, resolution: project.settings.resolution, model: project.settings.model,
    song: project.settings.song_name || undefined, photos: project.settings.faces.length,
    finished: project.finish.state === "ready" && project.finish.file ? await mediaLink(project, project.finish.file) : project.finish.state,
    shots,
  };
}

const text = (value: unknown) => ({ content: [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value, null, 2) }] });
const problem = (message: string) => ({ content: [{ type: "text", text: message }], isError: true });

// ------------------------------------------------------------------ tools
const PRICE_RULE = "Nothing is generated and nothing is spent. Show the person the price and ask before calling generate.";
const SPEND_RULE = "This spends money from the person's OpenRouter credit. Call it ONLY after the person has seen this exact price and said yes in this conversation.";
const photosSchema = { type: "array", maxItems: MAX_PHOTOS, description: "Up to 10 photos, in order: @image1 is the first. Each an https address or base64 (data URL allowed).",
  items: { anyOf: [{ type: "string" }, { type: "object", properties: { url: { type: "string" }, base64: { type: "string" } } }] } };

export const TOOLS = [
  { name: "studio_info", description: "Video models (with lengths and qualities), picture models, formats, styles and suggestion presets, and the per-click spending limit. Call first.",
    inputSchema: { type: "object", properties: {} } },
  { name: "create_picture", description: `Prepare one picture from a prompt and optional photos, and return its price and quote_hash. In the prompt, @image1..@image10 point at the photos. ${PRICE_RULE}`,
    inputSchema: { type: "object", required: ["prompt"], properties: {
      prompt: { type: "string" }, photos: photosSchema,
      aspect: { type: "string", enum: ASPECTS.map(a => a.id), default: "9:16" },
      model: { type: "string", description: "Picture model id from studio_info (default Nano Banana)." } } } },
  { name: "create_video", description: `Prepare one video clip from a prompt, optional photos and optional audio to lip-sync to, and return its price and quote_hash. @image1..@image10 in the prompt point at the photos. ${PRICE_RULE}`,
    inputSchema: { type: "object", required: ["prompt"], properties: {
      prompt: { type: "string" }, photos: photosSchema,
      start_from_first_photo: { type: "boolean", description: "Use the first photo as the opening frame." },
      audio: { anyOf: [{ type: "string" }, { type: "object", properties: { url: { type: "string" }, base64: { type: "string" } } }],
        description: "A song or voice to lip-sync to (https address or base64). Only `seconds` of it from audio_start are used." },
      audio_start: { type: "number", description: "Where in the audio the clip starts, in seconds." },
      seconds: { type: "integer", description: "Length; see studio_info for the model's range. Default 5." },
      resolution: { type: "string", enum: ["480p", "720p", "1080p"], default: "720p" },
      aspect: { type: "string", enum: ASPECTS.map(a => a.id), default: "9:16" },
      model: { type: "string", description: "Video model id from studio_info (default Seedance 2.5)." },
      sound: { type: "boolean", description: "Let the model make sound (ignored with audio). Default true." } } } },
  { name: "generate", description: `Start a prepared picture or video (from create_picture / create_video). ${SPEND_RULE} Then check it with get_result.`,
    inputSchema: { type: "object", required: ["id", "quote_hash"], properties: { id: { type: "integer" }, quote_hash: { type: "string" } } } },
  { name: "get_result", description: "Status of a picture, video or shot-by-shot project, with download links when ready. Videos take 1 to 5 minutes; pictures about one.",
    inputSchema: { type: "object", required: ["id"], properties: { id: { type: "integer" } } } },
  { name: "list_results", description: "Recent pictures, videos and shot-by-shot projects with their status and links.",
    inputSchema: { type: "object", properties: { limit: { type: "integer", default: 10, maximum: 30 } } } },
  { name: "delete", description: "Delete a picture, video or project and its files. Only when the person asks.",
    inputSchema: { type: "object", required: ["id"], properties: { id: { type: "integer" } } } },
  { name: "plan_shots", description: "Shot-by-shot projects (full music videos, ads): let the AI plan the shots from the project's brief or lyrics. Costs less than a cent. For a music video the song must already be uploaded on the website.",
    inputSchema: { type: "object", required: ["id"], properties: { id: { type: "integer" } } } },
  { name: "price_step", description: `Shot-by-shot projects: price one step (stills = pictures, clips = animate, finish = join with the song or music). Optionally only some shot ids. ${PRICE_RULE}`,
    inputSchema: { type: "object", required: ["id", "step"], properties: { id: { type: "integer" }, step: { type: "string", enum: ["stills", "clips", "finish"] },
      shots: { type: "array", items: { type: "string" }, description: "Shot ids from get_result; empty = every shot that needs it." } } } },
  { name: "run_step", description: `Shot-by-shot projects: run a step priced with price_step. ${SPEND_RULE}`,
    inputSchema: { type: "object", required: ["id", "step", "quote_hash"], properties: { id: { type: "integer" }, step: { type: "string", enum: ["stills", "clips", "finish"] },
      shots: { type: "array", items: { type: "string" } }, quote_hash: { type: "string" } } } },
];

function priceText(id: number, q: Awaited<ReturnType<typeof quote>>) {
  if (q.blocker) return problem(`Cannot price this yet: ${q.blocker}`);
  return text({ id, price_usd: q.total_usd, lines: q.lines, note: q.note, quote_hash: q.hash,
    next: `Ask the person: generate for $${q.total_usd.toFixed(2)}? If yes, call generate (or run_step) with this id and quote_hash.` });
}

async function createQuickItem(kind: "image" | "video", args: Json) {
  const photos = list(args.photos).slice(0, MAX_PHOTOS);
  const project = await createQuick({ kind, prompt: args.prompt, aspect: args.aspect, model: args.model, image_model: kind === "image" ? args.model : "",
    seconds: args.seconds, resolution: args.resolution, audio: args.sound !== false, first_frame: args.start_from_first_photo === true && photos.length > 0 });
  try {
    for (const photo of photos) {
      const saved = await saveFace(project.id, await fileInput(photo));
      if ("error" in saved) throw new Error(saved.error);
    }
    if (kind === "video" && args.audio) {
      const saved = await saveSong(project.id, "audio", await fileInput(args.audio), 0);
      if ("error" in saved) throw new Error(saved.error);
      await setQuickAudioStart(project.id, Number(args.audio_start) || 0);
    }
    const current = (await readProject(project.id))!;
    const q = await quote(current, kind === "video" ? "clips" : "stills");
    if (q.blocker) { await removeProject(project.id); return problem(`Cannot make this: ${q.blocker}`); }
    return priceText(project.id, q);
  } catch (error) {
    await removeProject(project.id);
    throw error;
  }
}

const steps: Action[] = ["stills", "clips", "finish"];
async function project(args: Json): Promise<Project> {
  const found = await readProject(Number(args.id));
  if (!found) throw new Error("No picture, video or project with that id.");
  return found;
}

export async function callTool(name: string, args: Json) {
  if (!setting("OPENROUTER_API_KEY") && !["studio_info", "get_result", "list_results", "delete"].includes(name))
    return problem("Add the OpenRouter key in Lead Hunter Settings > AI first.");
  switch (name) {
    case "studio_info": {
      const [{ models, live }, images] = await Promise.all([videoModels(), imageModels()]);
      return text({
        video_models: models.map(m => ({ id: m.id, name: m.label, seconds: `${m.min}-${m.max}`, resolutions: m.resolutions, makes_sound: m.audio })),
        default_video_model: videoModelId(), live_prices: live,
        picture_models: images, default_picture_model: stillModelId(),
        aspects: ASPECTS, max_spend_per_click_usd: maxSpend(),
        styles: STYLES.map(s => ({ id: s.id, name: s.label, prompt: s.prompt })),
        presets: RECIPES.map(r => ({ id: r.id, name: r.label, aspect: r.aspect, shots: r.shots.map(s => `${s.seconds}s: ${s.beat}`) })),
        tips: "Put a style prompt or a preset shot into your prompt. @image1..@image10 point at the photos in order.",
      });
    }
    case "create_picture": return createQuickItem("image", args);
    case "create_video": return createQuickItem("video", args);
    case "generate": {
      const p = await project(args);
      if (!p.settings.quick) return problem("This is a shot-by-shot project; use price_step and run_step.");
      const outcome = await startRun(p.id, p.settings.quick === "video" ? "clips" : "stills", [], str(args.quote_hash, 64));
      if ("error" in outcome) return problem(outcome.error);
      return text({ id: p.id, started: true, note: outcome.note, next: "Check with get_result in a minute or two." });
    }
    case "get_result": return text(await summary(await project(args)));
    case "list_results": {
      const all = await listProjects(Math.min(30, Math.max(1, Number(args.limit) || 10)));
      return text(await Promise.all(all.map(summary)));
    }
    case "delete": {
      const outcome = await removeProject(Number(args.id));
      return "error" in outcome ? problem(outcome.error) : text("Deleted.");
    }
    case "plan_shots": {
      const p = await project(args);
      return text(await summary(await storyboard(p.id)));
    }
    case "price_step": {
      const p = await project(args);
      const step = String(args.step) as Action;
      if (!steps.includes(step)) return problem("step is stills, clips or finish.");
      return priceText(p.id, await quote(p, step, list(args.shots).map(String)));
    }
    case "run_step": {
      const p = await project(args);
      const step = String(args.step) as Action;
      if (!steps.includes(step)) return problem("step is stills, clips or finish.");
      const outcome = await startRun(p.id, step, list(args.shots).map(String), str(args.quote_hash, 64));
      if ("error" in outcome) return problem(outcome.error);
      return text({ id: p.id, started: step, note: outcome.note });
    }
    default: return problem(`Unknown tool ${name}.`);
  }
}

// ------------------------------------------------------------------ JSON-RPC
type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Json };
const reply = (id: Rpc["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
const failure = (id: Rpc["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

export async function handle(message: Rpc): Promise<object | null> {
  const id = message.id;
  const notification = id === undefined || id === null;
  try {
    switch (message.method) {
      case "initialize": return reply(id, {
        protocolVersion: typeof message.params?.protocolVersion === "string" ? message.params.protocolVersion : PROTOCOL,
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "lead-hunter-video-studio", title: "Lead Hunter Video studio", version: "1.0.0" },
        instructions: "Make pictures and videos in the person's Lead Hunter Video studio (Seedance and other OpenRouter models). " +
          "Always price first (create_picture, create_video, price_step), show the price, and only call generate or run_step after the person says yes.",
      });
      case "ping": return notification ? null : reply(id, {});
      case "tools/list": return reply(id, { tools: TOOLS });
      case "tools/call": {
        const name = str(message.params?.name, 80);
        const args = (message.params?.arguments && typeof message.params.arguments === "object" ? message.params.arguments : {}) as Json;
        try {
          if (["create_picture", "create_video", "generate", "run_step", "delete", "plan_shots"].includes(name))
            await auditHere(`Connector ${name}`, str(args.prompt, 120) || (args.id ? `#${args.id}` : "")).catch(() => undefined);
          return reply(id, await callTool(name, args));
        } catch (error) {
          return reply(id, problem(error instanceof Error ? error.message : "The tool failed."));
        }
      }
      default:
        if (notification) return null; // notifications/initialized and the like
        return failure(id, -32601, `Method not found: ${message.method}`);
    }
  } catch (error) {
    return notification ? null : failure(id, -32603, error instanceof Error ? error.message : "Internal error");
  }
}
