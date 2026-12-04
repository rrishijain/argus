import fs from "fs";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";
import { VAULT_ROOT } from "./config";
import { homeEnv } from "./homeEnv";

// ---------------------------------------------------------------------------
// Ad Studio server side. The console never holds a key: it asks for a batch,
// scripts/ad_studio.py renders with KIE and later pushes PAUSED drafts to Meta,
// and this module only spawns that script and reads the manifest it writes.
//
// State: <vault>/system/ad-studio/
//   brand.json                 every claim an ad may make (Rishi edits it)
//   latest.json                { id } of the newest batch
//   batches/<id>/manifest.json progressive: each ad flips queued -> ready
//   batches/<id>/ad-N.png      the renders
// ---------------------------------------------------------------------------

export const STUDIO_ROOT = path.join(VAULT_ROOT, "system", "ad-studio");
const BATCH_ID = /^[A-Za-z0-9_-]{6,64}$/;

export class StudioError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

export interface StudioAd {
  n: number;
  angle: string;
  style: string;
  style_label: string;
  headline: string;
  sub: string;
  primary_text: string;
  description: string;
  cta: string;
  status: "queued" | "rendering" | "ready" | "failed";
  /** the post (1:1): what the Meta push uses */
  image: string | null;
  /** the story (9:16) render of the same ad, when it succeeded */
  story?: string | null;
  /** this ad's own trip to Meta (auto-pushed as soon as it renders) */
  meta?: { status: "pushing" | "in_meta" | "failed"; ad_id?: string; creative_id?: string; error?: string } | null;
  error: string;
  started_at?: string;
  finished_at?: string;
}

export interface StudioMeta {
  status: "preparing" | "ready" | "running" | "planned" | "done" | "failed";
  phase: string;
  plan_only: boolean;
  mock: boolean;
  account?: string;
  campaign_id: string | null;
  adset_id: string | null;
  ads: { n: number; ad_id: string; creative_id: string }[];
  names?: { campaign: string; adset: string };
  reference?: { adset_id: string; adset_name: string | null; campaign_name?: string | null; page_id: string; lead_gen_form_id: string | null };
  error: string;
  url: string | null;
}

export interface StudioBatch {
  id: string;
  status: "starting" | "rendering" | "ready" | "failed";
  phase: string;
  created_at: string;
  updated_at: string;
  topic: string;
  model: string;
  mock: boolean;
  brand_review: boolean;
  /** ads go into the ARGUS Creatives campaign as they render */
  auto_push?: boolean;
  offer: string;
  credits_before?: number | null;
  credits_after?: number | null;
  ads: StudioAd[];
  meta: StudioMeta | null;
  error: string;
}

function readJson<T>(p: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8")) as T;
  } catch {
    return null;
  }
}

function batchDir(id: string) {
  if (!BATCH_ID.test(id)) throw new StudioError("Invalid batch id.");
  return path.join(STUDIO_ROOT, "batches", id);
}

export function readBatch(id: string): StudioBatch | null {
  return readJson<StudioBatch>(path.join(batchDir(id), "manifest.json"));
}

export function latestBatch(): StudioBatch | null {
  const latest = readJson<{ id: string }>(path.join(STUDIO_ROOT, "latest.json"));
  if (!latest?.id || !BATCH_ID.test(latest.id)) return null;
  return readBatch(latest.id);
}

/** a batch counts as busy only while its manifest keeps moving */
function busy(b: StudioBatch | null): boolean {
  if (!b) return false;
  const fresh = Date.now() - Date.parse(b.updated_at) < 5 * 60_000;
  if ((b.status === "starting" || b.status === "rendering") && fresh) return true;
  return (b.meta?.status === "running" || b.meta?.status === "preparing") && fresh;
}

function run(args: string[], tag: string) {
  const logDir = path.join(STUDIO_ROOT, "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const log = fs.openSync(path.join(logDir, `${tag}.log`), "a", 0o600);
  try {
    const child = spawn(
      homeEnv("AD_STUDIO_PYTHON") || homeEnv("CREATIVE_INTEL_PYTHON") || "python3",
      [path.join(process.cwd(), "scripts", "ad_studio.py"), ...args, "--vault", VAULT_ROOT],
      { cwd: process.cwd(), detached: true, stdio: ["ignore", log, log], env: { ...process.env } },
    );
    child.on("error", () => {
      /* manifest stays at "starting"; busy() expires it after 5 minutes */
    });
    child.unref();
  } finally {
    fs.closeSync(log);
  }
}

export function startGenerate(opts: { count?: number; topic?: string }): StudioBatch {
  if (busy(latestBatch())) throw new StudioError("A batch is already running.", 409);
  const count = Number.isInteger(opts.count) && opts.count! >= 1 && opts.count! <= 6 ? opts.count! : 0;
  const topic = (opts.topic ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 200);
  const id = `${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(3).toString("hex")}`;
  const dir = batchDir(id);
  fs.mkdirSync(dir, { recursive: true });
  const now = new Date().toISOString();
  const batch: StudioBatch = {
    id, status: "starting", phase: "Starting the studio", created_at: now, updated_at: now, topic,
    model: "", mock: false, brand_review: false, offer: "", ads: [], meta: null, error: "",
  };
  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(batch, null, 2));
  fs.writeFileSync(path.join(STUDIO_ROOT, "latest.json"), JSON.stringify({ id }));
  const args = ["--task", "generate", "--batch", id];
  if (count) args.push("--count", String(count));
  if (topic) args.push("--topic", topic);
  run(args, id);
  return batch;
}

export function startPublish(id: string, planOnly: boolean): StudioBatch {
  const b = readBatch(id);
  if (!b) throw new StudioError("No such batch.", 404);
  if (b.status !== "ready") throw new StudioError("Wait for the renders to finish.", 409);
  if (busy(b)) throw new StudioError("This batch is busy.", 409);
  // one live push per batch: a second click never makes a second campaign
  if (!planOnly && b.meta?.status === "done" && !b.meta.plan_only) throw new StudioError("Already pushed to Meta.", 409);
  b.meta = {
    status: "running", phase: planOnly ? "Planning the Meta push" : "Starting the Meta push", plan_only: planOnly,
    mock: false, campaign_id: null, adset_id: null, ads: [], error: "", url: null,
  };
  b.updated_at = new Date().toISOString();
  fs.writeFileSync(path.join(batchDir(id), "manifest.json"), JSON.stringify(b, null, 2));
  run(["--task", "publish", "--batch", id, ...(planOnly ? ["--plan"] : [])], `${id}-publish`);
  return b;
}

export function readStudioImage(id: string, file: string): { buf: Buffer } {
  if (!/^ad-\d{1,2}(-story)?\.png$/.test(file)) throw new StudioError("Invalid image.", 400);
  try {
    return { buf: fs.readFileSync(path.join(batchDir(id), file)) };
  } catch {
    throw new StudioError("Image not found.", 404);
  }
}
