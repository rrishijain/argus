import fs from "fs";
import os from "os";
import path from "path";
import { VAULT_ROOT } from "./config";
import { VE_DIR } from "./videoLibrary";
import { homeEnv } from "./homeEnv";

// ---------------------------------------------------------------------------
// Social Command (Publish deck → "Social Command"): one read-only screen over
// the social pipeline that already runs from the video-editing folder.
//
//   social_publishing/dashboard/latest.json + history.json   numbers (collect.py)
//   Social_Media_Content/_publishing/yt/status.json          what is scheduled where
//   Social_Media_Content/_publishing/yt/names.py             post order + names
//   <vault>/system/metrics/ig-latest.json                    @rrishijain (metrics-pull)
//   <vault>/system/publish-ledger.json                       ARGUS publishers
//
// Nothing here posts, schedules or calls a platform. A scheduled slot whose
// time has passed counts as "live" (the platform's own scheduler posts it).
// ---------------------------------------------------------------------------

const PUB = () => path.join(VE_DIR, "Social_Media_Content", "_publishing", "yt");
const DASH = () => path.join(VE_DIR, "social_publishing", "dashboard");
const LI_AGENT_DIR = homeEnv("LINKEDIN_AGENT_DIR") || path.join(os.homedir(), "Desktop", "SocialMediaAgent_Batch80");
const TTL_MS = 60_000;

export type PlatformKey = "youtube" | "instagram" | "facebook" | "threads" | "linkedin" | "rishi";

export interface SocialPlatform {
  key: PlatformKey;
  label: string;
  handle: string;
  followers: number | null;
  followersLabel?: string;
  /** new followers over the window the spark covers, when the platform reports it */
  gained?: number | null;
  views: number | null;
  prevViews: number | null;
  viewsLabel: string;
  engagement: number | null;
  prevEngagement: number | null;
  live: number;
  scheduled: number;
  spark: number[];
  state: "ok" | "partial" | "off";
  note: string;
}

export interface SocialPost {
  n: number;
  reel: number;
  title: string;
  when: string;
  platforms: PlatformKey[];
  views: number | null;
  likes: number | null;
  link: string | null;
}

export interface SocialTop {
  platform: PlatformKey;
  title: string;
  views: number;
  link: string;
  when: string;
}

export interface SocialStage {
  key: string;
  label: string;
  count: number;
  total: number;
  detail: string;
}

export interface SocialAgent {
  name: string;
  does: string;
  state: "running" | "idle" | "attention";
  last: string | null;
  detail: string;
}

export interface SocialSnapshot {
  pulledAt: string | null;
  stale: boolean;
  platforms: SocialPlatform[];
  pipeline: SocialStage[];
  live: SocialPost[];
  next: SocialPost[];
  top: SocialTop[];
  agents: SocialAgent[];
  totals: { planned: number; live: number; scheduled: number; slotsLive: number; slotsTotal: number; weekViews: number; audience: number };
  error?: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
function readJson<T = any>(p: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8")) as T;
  } catch {
    return null;
  }
}

function mtime(p: string): string | null {
  try {
    return fs.statSync(p).mtime.toISOString();
  } catch {
    return null;
  }
}

const sum = (xs: (number | null | undefined)[]) => xs.reduce<number>((a, b) => a + (typeof b === "number" ? b : 0), 0);

/** "2026-12-04 11:00" in India time → ISO */
function ist(when: string): string {
  const t = Date.parse(`${when.replace(" ", "T")}:00+05:30`);
  return Number.isFinite(t) ? new Date(t).toISOString() : when;
}

/** names.py: [(reel, name), ...] in posting order */
function postOrder(): { reel: number; name: string }[] {
  try {
    const src = fs.readFileSync(path.join(PUB(), "names.py"), "utf-8");
    return [...src.matchAll(/\((\d+),\s*"([^"]+)"\)/g)].map((m) => ({ reel: Number(m[1]), name: m[2] }));
  } catch {
    return [];
  }
}

const PLATFORM_OF: Record<string, PlatformKey> = { youtube: "youtube", instagram: "instagram", facebook: "facebook", linkedin: "linkedin" };

let cache: { at: number; snap: SocialSnapshot } | null = null;

export function readSocial(fresh = false): SocialSnapshot {
  if (!fresh && cache && Date.now() - cache.at < TTL_MS) return cache.snap;
  const snap = build();
  cache = { at: Date.now(), snap };
  return snap;
}

function build(): SocialSnapshot {
  const now = Date.now();
  const dash = readJson(path.join(DASH(), "latest.json")) ?? {};
  const history: any[] = readJson(path.join(DASH(), "history.json")) ?? [];
  const status: Record<string, Record<string, { status: string; when: string; link?: string }>> =
    readJson(path.join(PUB(), "status.json")) ?? {};
  const order = postOrder();
  const rishi = readJson(path.join(VAULT_ROOT, "system", "metrics", "ig-latest.json"));
  const ledger: any[] = readJson(path.join(VAULT_ROOT, "system", "publish-ledger.json"))?.entries ?? [];

  const ig = dash.instagram ?? {};
  const fb = dash.facebook ?? {};
  const th = dash.threads ?? {};
  const yt = dash.youtube ?? {};
  const li = dash.linkedin ?? {};
  const ytVideos: any[] = yt.videos ?? [];
  const igPosts: any[] = ig.posts ?? [];

  // ---- every post slot from the scheduler's own record ------------------------------
  const posts: (SocialPost & { slots: { p: PlatformKey; t: number }[] })[] = [];
  order.forEach(({ reel, name }, i) => {
    const s = status[String(reel)];
    if (!s) return;
    const slots = Object.entries(s)
      .filter(([p, v]) => PLATFORM_OF[p] && v?.when)
      .map(([p, v]) => ({ p: PLATFORM_OF[p], t: Date.parse(ist(v.when)) }));
    if (!slots.length) return;
    const t = Math.min(...slots.map((x) => x.t));
    const ytv = ytVideos.find((v) => String(v.reel) === String(reel));
    // the Instagram post that went out in this slot (the scheduler posts within a few minutes)
    const igp = igPosts.find((x) => Math.abs(Date.parse(x.when) - t) < 40 * 60_000);
    const views = ytv || igp ? sum([ytv?.views, igp?.views]) : null;
    posts.push({
      n: i + 1, reel, title: name.replace(/^Rishi - /, "Rishi: "), when: new Date(t).toISOString(),
      platforms: slots.map((x) => x.p), views, likes: igp?.likes ?? null,
      link: ytv?.link || igp?.link || s.youtube?.link || null, slots,
    });
  });
  const strip = ({ slots: _s, ...p }: (typeof posts)[number]) => p; // eslint-disable-line @typescript-eslint/no-unused-vars
  const livePosts = posts.filter((p) => Date.parse(p.when) <= now);
  const nextPosts = posts.filter((p) => Date.parse(p.when) > now);
  const slotsAll = posts.flatMap((p) => p.slots);
  const slotsLive = slotsAll.filter((x) => x.t <= now);
  const liveOn = (k: PlatformKey) => slotsLive.filter((x) => x.p === k).length;
  const schedOn = (k: PlatformKey) => slotsAll.filter((x) => x.p === k && x.t > now).length;

  // ---- platforms ---------------------------------------------------------------------
  const last7 = (rows: [string, number][] = []) => rows.slice(-7).map((r) => r[1]);
  const prev7 = (rows: [string, number][] = []) => rows.slice(-14, -7).map((r) => r[1]);
  const igDaily: [string, number][] = (ig.new_followers_daily ?? []).filter((r: [string, number], i: number, a: unknown[]) => !(i === a.length - 1 && r[1] === 0));
  const fbViews: [string, number][] = fb.daily?.page_media_view ?? [];
  const fbEng: [string, number][] = fb.daily?.page_post_engagements ?? [];
  const followersAt = (k: string) => {
    const rows = history.filter((h) => typeof h[k] === "number");
    return rows.length > 1 ? rows[rows.length - 1][k] - rows[0][k] : null;
  };

  const platforms: SocialPlatform[] = [
    {
      key: "youtube", label: "YouTube Shorts", handle: "Digital Scholar",
      followers: yt.subscribers ?? null, followersLabel: yt.subscribers_text, gained: followersAt("yt_subscribers"),
      views: yt.week_views_of_posts ?? null, prevViews: null, viewsLabel: "views on the new Shorts",
      engagement: null, prevEngagement: null, live: liveOn("youtube"), scheduled: schedOn("youtube"),
      spark: ytVideos.map((v) => v.views ?? 0),
      state: yt.error ? "off" : "ok", note: yt.error ? String(yt.error) : `${yt.public_videos ?? 0} public · ${yt.scheduled ?? 0} queued in Studio`,
    },
    {
      key: "instagram", label: "Instagram", handle: "@digital_scholar",
      followers: ig.followers ?? null, gained: igDaily.length ? sum(igDaily.map((r) => r[1])) : null,
      views: ig.week?.views ?? null, prevViews: ig.prev?.views ?? null, viewsLabel: "views this week",
      engagement: ig.week?.total_interactions ?? null, prevEngagement: ig.prev?.total_interactions ?? null,
      live: liveOn("instagram"), scheduled: schedOn("instagram"), spark: igDaily.map((r) => r[1]),
      state: ig.error ? "off" : "ok", note: ig.error ? String(ig.error) : `${(ig.week?.reach ?? 0).toLocaleString("en-IN")} reached · ${ig.week?.shares ?? 0} shares`,
    },
    {
      key: "facebook", label: "Facebook", handle: "Digital Scholar Page",
      followers: fb.followers ?? null, gained: followersAt("fb_followers"),
      views: fbViews.length ? sum(last7(fbViews)) : null, prevViews: fbViews.length >= 14 ? sum(prev7(fbViews)) : null, viewsLabel: "views this week",
      engagement: fbEng.length ? sum(last7(fbEng)) : null, prevEngagement: fbEng.length >= 14 ? sum(prev7(fbEng)) : null,
      live: liveOn("facebook"), scheduled: schedOn("facebook"), spark: fbViews.map((r) => r[1]),
      state: fb.error ? "off" : "ok", note: fb.error ? String(fb.error) : "Reels + story share via Business Suite",
    },
    {
      key: "linkedin", label: "LinkedIn", handle: "Digital Scholar page",
      followers: typeof li.followers === "number" ? li.followers : null,
      followersLabel: typeof li.followers === "number" ? undefined : "13,060",
      views: null, prevViews: null, viewsLabel: "views need the LinkedIn token",
      engagement: null, prevEngagement: null, live: liveOn("linkedin"), scheduled: schedOn("linkedin"), spark: [],
      state: li.error ? "partial" : "ok",
      note: li.error ? "Posting on schedule. Numbers need a LinkedIn API token (followers as of 22 Nov)." : "Main page",
    },
    {
      key: "threads", label: "Threads", handle: "@digital_scholar",
      followers: th.followers ?? null, gained: followersAt("threads_followers"),
      views: th.week?.views ?? null, prevViews: th.prev?.views ?? null, viewsLabel: "views this week",
      engagement: th.week ? sum([th.week.likes, th.week.replies, th.week.reposts]) : null,
      prevEngagement: th.prev ? sum([th.prev.likes, th.prev.replies, th.prev.reposts]) : null,
      live: 0, scheduled: 0, spark: [], state: th.error ? "off" : "ok", note: th.error ? String(th.error) : "Shared from Instagram",
    },
  ];
  if (rishi?.status === "ok") {
    const rp: any[] = rishi.posts ?? [];
    platforms.push({
      key: "rishi", label: "Instagram", handle: `@${rishi.handle ?? "rrishijain"}`,
      followers: rishi.followers ?? null, views: null, prevViews: null, viewsLabel: "interactions on recent posts",
      engagement: sum(rp.map((p) => sum([p.likes, p.comments]))), prevEngagement: null,
      live: 0, scheduled: 0, spark: rp.slice().reverse().map((p) => sum([p.likes, p.comments])),
      state: "ok", note: `${(rishi.posts_total ?? 0).toLocaleString("en-IN")} posts · AI news carousels by ARGUS`,
    });
  }

  // ---- what did best this week ------------------------------------------------------
  const weekAgo = now - 7 * 86_400_000;
  const top: SocialTop[] = [
    ...igPosts.filter((p) => Date.parse(p.when) >= weekAgo && p.views).map((p) => {
      const slot = posts.find((x) => Math.abs(Date.parse(x.when) - Date.parse(p.when)) < 40 * 60_000);
      return { platform: "instagram" as const, title: slot?.title || p.title || "Instagram post", views: p.views, link: p.link, when: p.when };
    }),
    ...ytVideos.filter((v) => Date.parse(v.when) >= weekAgo && v.views).map((v) => ({
      platform: "youtube" as const, title: (v.title || "").split(" | ")[0].replace(/&#39;/g, "'"), views: v.views, link: v.link, when: v.when,
    })),
  ].sort((a, b) => b.views - a.views).slice(0, 6);

  // ---- the pipeline, stage by stage -------------------------------------------------
  const reelsDir = path.join(VE_DIR, "..", "SocialMedia", "November Month");
  let edited = 0;
  try {
    edited = fs.readdirSync(reelsDir).filter((f) => /^Post \d+ .*\.mp4$/i.test(f)).length;
  } catch { /* folder moved */ }
  const planned = order.length || edited;
  let carded = 0;
  try {
    carded = fs.readdirSync(path.join(VE_DIR, "social_publishing", "posts")).filter((f) => /^Post\d+\.md$/.test(f)).length;
  } catch { /* not generated */ }
  const measured = livePosts.filter((p) => p.views !== null).length;
  const pipeline: SocialStage[] = [
    { key: "edit", label: "Edited", count: edited, total: planned, detail: "cut, captioned, music on the beat" },
    { key: "write", label: "Written", count: carded, total: planned, detail: "story caption per platform, keywords in rotation" },
    { key: "schedule", label: "Scheduled", count: posts.length, total: planned, detail: `${slotsAll.length} slots on 4 platforms` },
    { key: "live", label: "Live", count: livePosts.length, total: planned, detail: `${slotsLive.length} slots out so far` },
    { key: "measure", label: "Measured", count: measured, total: Math.max(livePosts.length, 1), detail: "views pulled back every day" },
  ];

  // ---- the agents that run it -------------------------------------------------------
  const pulledAt: string | null = dash.pulled_at ? new Date(Date.parse(dash.pulled_at.length === 22 ? `${dash.pulled_at.slice(0, 16)}:00${dash.pulled_at.slice(16)}` : dash.pulled_at)).toISOString() : mtime(path.join(DASH(), "latest.json"));
  const stale = !pulledAt || now - Date.parse(pulledAt) > 30 * 3_600_000;
  const lastLedger = (kind: string) => ledger.filter((e) => e.kind === kind && !e.dry_run).map((e) => e.ts).sort().pop() ?? null;
  const weeklyDir = path.join(VE_DIR, "social_publishing", "weekly");
  let lastWeekly: string | null = null;
  try {
    lastWeekly = fs.readdirSync(weeklyDir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().pop() ?? null;
  } catch { /* none yet */ }
  const liState = readJson(path.join(LI_AGENT_DIR, "data", "state.json"));
  const studio = readJson<{ id: string }>(path.join(VAULT_ROOT, "system", "ad-studio", "latest.json"));
  const studioBatch = studio?.id ? readJson(path.join(VAULT_ROOT, "system", "ad-studio", "batches", studio.id, "manifest.json")) : null;

  // a publisher that has not put anything live for a week is flagged, not shown as running
  const ledgerAgent = (name: string, does: string, last: string | null, detail: string): SocialAgent => {
    const days = last ? Math.floor((now - Date.parse(last)) / 86_400_000) : null;
    return days === null || days > 7
      ? { name, does, state: "attention", last, detail: days === null ? "nothing live yet" : `no live post in ${days} days` }
      : { name, does, state: "running", last, detail };
  };
  const agents: SocialAgent[] = [
    { name: "Edit engine", does: "Raw footage → finished vertical video", state: "idle", last: mtime(reelsDir), detail: `${edited} posts ready in the November set` },
    { name: "Caption writer", does: "Titles, descriptions, captions per platform", state: "idle", last: mtime(path.join(VE_DIR, "social_publishing", "posts", "INDEX.md")), detail: "checks keywords, length and wording rules" },
    { name: "Scheduler", does: "11 AM + 6 PM IST, four platforms", state: nextPosts.length ? "running" : "idle", last: mtime(path.join(PUB(), "status.json")), detail: `${nextPosts.length} posts queued` },
    { name: "Metrics collector", does: "Pulls every platform's numbers daily", state: stale ? "attention" : "running", last: pulledAt, detail: stale ? "last pull is over a day old" : "fresh" },
    { name: "Weekly digest", does: "Monday 9 AM email for approval", state: "running", last: lastWeekly ? `${lastWeekly}T03:30:00.000Z` : null, detail: "reads the reply, records holds and changes" },
    ledgerAgent("AI news carousels", "Daily carousel to @rrishijain", lastLedger("news-carousel"), "KIE renders, handle-checked before posting"),
    ledgerAgent("SEO blog publisher", "Blog posts to digitalscholar.in", lastLedger("blog"), "drafts and live posts, capped daily"),
    { name: "Ad Studio", does: "Creatives → ARGUS Creatives (paused)", state: "idle", last: studioBatch?.updated_at ?? null, detail: "renders with Rishi's face, one ad per creative" },
    {
      name: "LinkedIn AI-news agent", does: "Daily 9 AM post to Rishi's profile",
      state: liState ? "running" : "attention", last: liState ? mtime(path.join(LI_AGENT_DIR, "data", "state.json")) : null,
      detail: liState ? "verified sources only" : "not connected yet: needs the LinkedIn app login",
    },
  ];

  const audience = sum(platforms.map((p) => p.followers ?? (p.followersLabel ? Number(p.followersLabel.replace(/,/g, "")) || 0 : 0)));
  return {
    pulledAt, stale, platforms, pipeline,
    live: livePosts.slice(-12).reverse().map(strip),
    next: nextPosts.slice(0, 8).map(strip),
    top, agents,
    totals: {
      planned, live: livePosts.length, scheduled: nextPosts.length, slotsLive: slotsLive.length, slotsTotal: slotsAll.length,
      weekViews: sum(platforms.filter((p) => p.key !== "rishi").map((p) => p.views)), audience,
    },
    ...(order.length ? {} : { error: "Could not read the posting plan in the video-editing folder." }),
  };
}
