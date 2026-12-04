import fs from "fs";
import os from "os";
import path from "path";
import crypto from "crypto";
import { spawn } from "child_process";
import { VAULT_ROOT } from "./config";
import { homeEnv } from "./homeEnv";

// ---------------------------------------------------------------------------
// Edited Videos (Publish deck): every finished edit in Rishi's video-editing
// folder, grouped by workstream, playable on the console. The videos stay in
// that folder and stream from it; only thumbnails and Auto Edit job status
// live in the vault (<vault>/system/video-library/).
//
// "Edit a new video" runs the Auto Edit pipeline in that folder
// (pipeline/tools/autoedit/autoedit.py, HANDOFF section 50): silences cut,
// captions, title card, music bed at -14 LUFS, 9:16 (+4:5). Local only:
// nothing here uploads or posts anywhere.
// ---------------------------------------------------------------------------

export const VE_DIR =
  homeEnv("VIDEO_EDIT_DIR") || path.join(os.homedir(), "Desktop", "DS Company Details", "Video Editing - Digital Scholar");
const LIB_ROOT = path.join(VAULT_ROOT, "system", "video-library");
const THUMBS = path.join(LIB_ROOT, "thumbs");
const JOBS = path.join(LIB_ROOT, "jobs");
const INBOX = path.join(VE_DIR, "Auto_Edit", "inbox");
const FFMPEG = path.join(VE_DIR, "pipeline", "bin", "ffmpeg");
const PYTHON = path.join(VE_DIR, "pipeline", ".venv", "bin", "python");
const AUTOEDIT = path.join(VE_DIR, "pipeline", "tools", "autoedit", "autoedit.py");
const VIDEO_EXT = new Set([".mp4", ".mov", ".m4v"]);
const UPLOAD_EXT = new Set([".mp4", ".mov", ".m4v", ".mkv", ".webm"]);
const SKIP_DIR = /^(_review|_older_versions|_work|_tmp|node_modules|\..*)$/i;

export class LibraryError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

/** Finished deliverables only, newest workstreams first. Paths are relative to VE_DIR. */
const COLLECTIONS: { key: string; label: string; dirs: string[]; deep?: boolean; match?: RegExp }[] = [
  { key: "auto", label: "Auto Edits", dirs: ["Auto_Edit/output"], deep: true, match: /_DSedit_/ },
  { key: "launchfilm", label: "Launch-film ads", dirs: ["LaunchFilm_Ads_2026-12-04"] },
  { key: "paperglow", label: "Paper & Glow sale", dirs: ["EOY_50Off_PaperGlow"], deep: true },
  { key: "siren-agentic", label: "Agentic AI Siren ads", dirs: ["AgenticAi_Education_SirenAds"], deep: true },
  { key: "siren-4m", label: "4-Month Siren ads", dirs: ["4Months_SirenAds_NonOffer"], deep: true },
  { key: "testimonials", label: "Landing testimonials", dirs: ["Landing_Testimonials_9x16"] },
  { key: "remakes", label: "Competitor remakes", dirs: ["Competitor_Remakes"], deep: true },
  { key: "referral", label: "Referral kit", dirs: ["Referral_Kit/videos"] },
  { key: "meta43", label: "Meta ads · November reels", dirs: ["Meta_Ads_November43/without offer", "Meta_Ads_November43/with offer"] },
  { key: "social", label: "Social reels", dirs: ["Social_Media_Content", "Social_Reels_Organic"] },
  { key: "eoy56", label: "EOY 56 ads", dirs: ["DS_56Ads/edited 56 ads"], deep: true },
  { key: "eoy-statics", label: "EOY sale motion ads", dirs: ["2027 End of Year Sale Static Ads Offer"], deep: true },
  { key: "brunson", label: "Success stories · Brunson ads", dirs: ["."] },
  { key: "youtube", label: "YouTube ads", dirs: ["YouTube_HD_Ads", "YouTubeAds/success stories"], deep: true },
  { key: "fourreels", label: "Four Instagram reels", dirs: ["Four Instagram Reels - Music Cut"] },
];

export interface LibraryVideo {
  id: string;           // base64url of the path relative to VE_DIR
  name: string;
  collection: string;
  folder: string;
  size: number;
  mtime: number;
  shape: "story" | "post" | "square" | "wide";
}

export interface LibraryCollection {
  key: string;
  label: string;
  count: number;
}

function encode(rel: string) {
  return Buffer.from(rel, "utf-8").toString("base64url");
}

function shapeOf(name: string): LibraryVideo["shape"] {
  const n = name.toLowerCase();
  if (/4x5|postsize|_post|post size/.test(n)) return "post";
  if (/1x1|square/.test(n)) return "square";
  if (/16x9|_yt|youtube|1920x1080/.test(n)) return "wide";
  return "story";
}

function walk(abs: string, deep: boolean, out: string[]) {
  let ents: fs.Dirent[];
  try {
    ents = fs.readdirSync(abs, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of ents) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(abs, e.name);
    if (e.isDirectory()) {
      if (deep && !SKIP_DIR.test(e.name)) walk(p, deep, out);
    } else if (VIDEO_EXT.has(path.extname(e.name).toLowerCase())) {
      out.push(p);
    }
  }
}

let cache: { at: number; videos: LibraryVideo[] } | null = null;

export function listLibrary(fresh = false): { root: string; collections: LibraryCollection[]; videos: LibraryVideo[] } {
  if (!cache || fresh || Date.now() - cache.at > 60_000) {
    const videos: LibraryVideo[] = [];
    const seen = new Set<string>();
    for (const c of COLLECTIONS) {
      const files: string[] = [];
      for (const d of c.dirs) walk(path.join(VE_DIR, d), !!c.deep, files);
      for (const abs of files) {
        if (seen.has(abs) || (c.match && !c.match.test(path.basename(abs)))) continue;
        seen.add(abs);
        let st: fs.Stats;
        try {
          st = fs.statSync(abs);
        } catch {
          continue;
        }
        const rel = path.relative(VE_DIR, abs);
        videos.push({
          id: encode(rel), name: path.basename(abs).replace(/\.[^.]+$/, ""), collection: c.key,
          folder: path.dirname(rel) === "." ? "" : path.dirname(rel), size: st.size, mtime: st.mtimeMs,
          shape: shapeOf(path.basename(abs)),
        });
      }
    }
    videos.sort((a, b) => b.mtime - a.mtime);
    cache = { at: Date.now(), videos };
  }
  const counts = new Map<string, number>();
  for (const v of cache.videos) counts.set(v.collection, (counts.get(v.collection) ?? 0) + 1);
  return {
    root: VE_DIR,
    collections: COLLECTIONS.filter((c) => counts.get(c.key)).map((c) => ({ key: c.key, label: c.label, count: counts.get(c.key)! })),
    videos: cache.videos,
  };
}

/** id -> absolute path, only for files the library lists (no path tricks reach the disk). */
export function resolveVideo(id: string): string {
  if (!/^[A-Za-z0-9_-]{4,1400}$/.test(id)) throw new LibraryError("Invalid video id.");
  let v = listLibrary().videos.find((x) => x.id === id);
  if (!v) v = listLibrary(true).videos.find((x) => x.id === id);
  if (!v) throw new LibraryError("Video not found.", 404);
  const abs = path.resolve(VE_DIR, Buffer.from(id, "base64url").toString("utf-8"));
  if (!abs.startsWith(path.resolve(VE_DIR) + path.sep)) throw new LibraryError("Video not found.", 404);
  return abs;
}

// --- thumbnails: one ffmpeg frame per video, cached in the vault, max 3 at a time ----------
let running = 0;
const waiting: (() => void)[] = [];
async function slot<T>(fn: () => Promise<T>): Promise<T> {
  if (running >= 3) await new Promise<void>((r) => waiting.push(r));
  running++;
  try {
    return await fn();
  } finally {
    running--;
    waiting.shift()?.();
  }
}

export async function thumbnail(id: string): Promise<Buffer> {
  const abs = resolveVideo(id);
  const st = fs.statSync(abs);
  const key = crypto.createHash("sha1").update(`${abs}|${st.size}|${st.mtimeMs}`).digest("hex");
  const out = path.join(THUMBS, `${key}.jpg`);
  if (fs.existsSync(out)) return fs.readFileSync(out);
  fs.mkdirSync(THUMBS, { recursive: true });
  await slot(
    () =>
      new Promise<void>((resolve) => {
        const p = spawn(FFMPEG, ["-v", "error", "-y", "-ss", "1.2", "-i", abs, "-frames:v", "1", "-vf", "scale=360:-2", "-q:v", "5", out], {
          stdio: "ignore",
        });
        p.on("error", () => resolve());
        p.on("close", () => resolve());
      })
  );
  if (!fs.existsSync(out)) throw new LibraryError("No thumbnail.", 404);
  return fs.readFileSync(out);
}

// --- Auto Edit jobs ---------------------------------------------------------------------------
export interface EditJob {
  id: string;
  status: "running" | "done" | "failed";
  phase: string;
  source: string;
  started_at: string;
  updated_at?: string;
  error?: string;
  result?: { formats: Record<string, string>; title: string; theme: string; music: string | null; source_s: number; output_s: number; lufs: number; render_seconds: number };
}

function readJob(id: string): EditJob | null {
  if (!/^[A-Za-z0-9-]{6,40}$/.test(id)) throw new LibraryError("Invalid job id.");
  try {
    return JSON.parse(fs.readFileSync(path.join(JOBS, `${id}.json`), "utf-8")) as EditJob;
  } catch {
    return null;
  }
}

export function latestJob(): EditJob | null {
  try {
    const { id } = JSON.parse(fs.readFileSync(path.join(JOBS, "latest.json"), "utf-8"));
    return readJob(id);
  } catch {
    return null;
  }
}

export function getJob(id: string) {
  return readJob(id);
}

function busy(j: EditJob | null) {
  return !!j && j.status === "running" && Date.now() - Date.parse(j.updated_at || j.started_at) < 10 * 60_000;
}

export function listInbox(): { name: string; size: number }[] {
  try {
    return fs
      .readdirSync(INBOX, { withFileTypes: true })
      .filter((e) => e.isFile() && UPLOAD_EXT.has(path.extname(e.name).toLowerCase()))
      .map((e) => ({ name: e.name, size: fs.statSync(path.join(INBOX, e.name)).size }));
  } catch {
    return [];
  }
}

function safeName(name: string) {
  const base = path.basename(name).replace(/[^\w .()-]+/g, "_").replace(/^\.+/, "").slice(0, 120);
  if (!UPLOAD_EXT.has(path.extname(base).toLowerCase())) throw new LibraryError("Upload an .mp4, .mov, .m4v, .mkv or .webm video.");
  return base;
}

/** stream an upload straight into Auto_Edit/inbox/ (never buffered whole in memory) */
export async function saveUpload(name: string, body: ReadableStream<Uint8Array>): Promise<string> {
  fs.mkdirSync(INBOX, { recursive: true });
  const base = safeName(name);
  let target = path.join(INBOX, base);
  for (let i = 2; fs.existsSync(target); i++) target = path.join(INBOX, base.replace(/(\.[^.]+)$/, `-${i}$1`));
  const tmp = `${target}.part`;
  const out = fs.createWriteStream(tmp, { mode: 0o644 });
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!out.write(value)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
    await new Promise<void>((r, j) => {
      out.once("error", j);
      out.end(() => r());
    });
    fs.renameSync(tmp, target);
  } catch (e) {
    out.destroy();
    fs.rmSync(tmp, { force: true });
    throw e;
  }
  return path.basename(target);
}

export const THEMES = ["lemon", "sun", "mint", "pink", "ember", "red", "cyan", "brunson"];

export function startEdit(opts: { inbox: string; post?: boolean; title?: string; theme?: string; frame?: string; music?: string }): EditJob {
  if (busy(latestJob())) throw new LibraryError("An edit is already running.", 409);
  const src = path.join(INBOX, safeName(opts.inbox));
  if (!fs.existsSync(src)) throw new LibraryError("That clip is not in the inbox.", 404);
  if (!fs.existsSync(PYTHON) || !fs.existsSync(AUTOEDIT)) throw new LibraryError("Auto Edit is not installed in the video folder.", 500);
  const id = `${new Date().toISOString().slice(0, 10).replace(/-/g, "")}-${crypto.randomBytes(3).toString("hex")}`;
  fs.mkdirSync(path.join(JOBS, "logs"), { recursive: true });
  const statusFile = path.join(JOBS, `${id}.json`);
  const job: EditJob = { id, status: "running", phase: "Starting", source: path.basename(src), started_at: new Date().toISOString() };
  fs.writeFileSync(statusFile, JSON.stringify(job, null, 1));
  fs.writeFileSync(path.join(JOBS, "latest.json"), JSON.stringify({ id }));
  const args = [AUTOEDIT, src, "--no-open", "--status", statusFile];
  if (opts.post) args.push("--post");
  const title = (opts.title ?? "").replace(/[\u0000-\u001f]/g, " ").trim().slice(0, 60);
  if (title) args.push("--title", title);
  if (opts.theme && THEMES.includes(opts.theme)) args.push("--theme", opts.theme);
  if (opts.frame === "fit") args.push("--frame", "fit");
  if (opts.music === "none") args.push("--music", "none");
  const log = fs.openSync(path.join(JOBS, "logs", `${id}.log`), "a", 0o600);
  try {
    const child = spawn(PYTHON, args, { cwd: VE_DIR, detached: true, stdio: ["ignore", log, log], env: { ...process.env } });
    child.on("error", () => {
      fs.writeFileSync(statusFile, JSON.stringify({ ...job, status: "failed", phase: "Failed", error: "Could not start Python." }, null, 1));
    });
    child.unref();
  } finally {
    fs.closeSync(log);
  }
  cache = null;
  return { ...job, source: path.basename(src) };
}

/** id of a finished Auto Edit output file, so the screen can play it the moment it lands */
export function idForPath(abs: string): string | null {
  const rel = path.relative(VE_DIR, abs);
  return rel.startsWith("..") ? null : encode(rel);
}
