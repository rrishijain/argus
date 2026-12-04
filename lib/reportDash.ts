import fs from "fs";
import path from "path";
import { VAULT_ROOT } from "./config";

// ---------------------------------------------------------------------------
// Live report dashboards (Report deck: SEO, Meta Ads · 4 Months, Google Ads).
// Read-only views over files the pulls already write:
//   system/metrics/history/{meta,google}-daily.csv   (metrics-pull, 90-day upsert)
//   system/metrics/marketing-latest.json              (verdicts, AEO, GSC status)
//   system/metrics/zoho-latest.json                    (lead quality + fees, counts only)
//   system/seo/audit-latest.json                       (key numbers of the last SEO audit)
//   system/publish-ledger.json                         (blog posts that went live)
//   system/ad-studio/                                  (ARGUS Creatives)
// Numbers are summed here for display; verdicts stay in marketing_context.py.
// ---------------------------------------------------------------------------

export type DashKind = "seo" | "meta4m" | "google";
export const DASH_KINDS: DashKind[] = ["seo", "meta4m", "google"];
type Fmt = "num" | "inr" | "pct" | "x" | "pos";
type Tone = "good" | "bad" | "warn" | "neutral";

export interface DashStat { label: string; value: number | null; format: Fmt; sub: string; tone?: Tone; delta?: number | null; invert?: boolean }
/** rate=false: the step before it counts something else, so no conversion % between them */
export interface DashFlow { label: string; value: number | null; format: Fmt; detail: string; rate?: boolean }
export interface DashSeries { name: string; color: string; points: [string, number][] }
export interface DashRow { name: string; sub: string; value: number | null; format: Fmt; bar: number; tone?: Tone; link?: string }
export interface DashList { title: string; rows: DashRow[] }
export interface DashNote { tone: "warn" | "info" | "good"; text: string }

export interface Dash {
  kind: DashKind;
  kicker: string;
  title: string;
  accent: string;
  sub: string;
  badge: string;
  asOf: string | null;
  hero: DashStat[];
  flow: DashFlow[];
  trend: { title: string; series: DashSeries[]; format: Fmt };
  cards: DashStat[];
  lists: DashList[];
  notes: DashNote[];
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const M = (...p: string[]) => path.join(VAULT_ROOT, "system", ...p);
function readJson<T = any>(p: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8")) as T;
  } catch {
    return null;
  }
}

function csv(p: string): Record<string, string>[] {
  try {
    const [head, ...rows] = fs.readFileSync(p, "utf-8").trim().split(/\r?\n/);
    const keys = head.split(",");
    return rows.map((r) => {
      // campaign names never carry commas in these files, but be safe with quotes
      const cells = r.match(/("([^"]|"")*"|[^,]*)(,|$)/g)?.map((c) => c.replace(/,$/, "").replace(/^"|"$/g, "")) ?? [];
      return Object.fromEntries(keys.map((k, i) => [k, cells[i] ?? ""]));
    });
  } catch {
    return [];
  }
}

const n = (v: string | undefined) => (v === undefined || v === "" ? 0 : Number(v) || 0);
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const day = (d: Date) => d.toISOString().slice(0, 10);
const daysAgo = (k: number) => day(new Date(Date.now() - k * 86_400_000));
const ratio = (a: number, b: number) => (b ? a / b : null);
const delta = (now: number | null, prev: number | null) => (now === null || prev === null || !prev ? null : (now - prev) / prev);

/** daily totals from history rows: { date: { field: total } } */
function byDay(rows: Record<string, string>[], fields: string[]) {
  const out: Record<string, Record<string, number>> = {};
  for (const r of rows) {
    const d = (out[r.date] ??= Object.fromEntries(fields.map((f) => [f, 0])));
    for (const f of fields) d[f] += n(r[f]);
  }
  return out;
}

function window(rows: Record<string, string>[], from: string, to: string) {
  return rows.filter((r) => r.date >= from && r.date <= to);
}

function series(daily: Record<string, Record<string, number>>, field: string, from: string): [string, number][] {
  const out: [string, number][] = [];
  for (let d = new Date(`${from}T00:00:00Z`); day(d) <= daysAgo(1); d = new Date(d.getTime() + 86_400_000)) {
    out.push([day(d), Math.round((daily[day(d)]?.[field] ?? 0) * 100) / 100]);
  }
  return out;
}

let cache: Partial<Record<DashKind, { at: number; dash: Dash }>> = {};

export function readDash(kind: DashKind, fresh = false): Dash {
  const hit = cache[kind];
  if (!fresh && hit && Date.now() - hit.at < 60_000) return hit.dash;
  const dash = kind === "seo" ? seo() : kind === "meta4m" ? meta4m() : google();
  cache = { ...cache, [kind]: { at: Date.now(), dash } };
  return dash;
}

// ---- Meta Ads · 4-Month Program (Chennai account) -----------------------------------

const META_4M = (process.env.FOUR_MONTH_META_ACCOUNTS || "381390356801519").split(",").map((s) => s.replace(/^act_/, "").trim());

function meta4m(): Dash {
  const all = csv(M("metrics", "history", "meta-daily.csv")).filter((r) => META_4M.includes(r.account_id));
  const z = readJson(M("metrics", "zoho-latest.json"));
  const mk = readJson(M("metrics", "marketing-latest.json"));
  const last = all.map((r) => r.date).sort().pop() ?? daysAgo(1);
  const end = new Date(`${last}T00:00:00Z`);
  const back = (k: number) => day(new Date(end.getTime() - k * 86_400_000));
  const w = window(all, back(6), last);
  const p = window(all, back(13), back(7));
  const tot = (rows: typeof all) => ({
    spend: sum(rows.map((r) => n(r.spend))), leads: sum(rows.map((r) => n(r.leads))),
    impressions: sum(rows.map((r) => n(r.impressions))), clicks: sum(rows.map((r) => n(r.clicks))), reach: sum(rows.map((r) => n(r.reach))),
  });
  const t = tot(w), pt = tot(p);
  const cpl = ratio(t.spend, t.leads), pcpl = ratio(pt.spend, pt.leads);
  const daily = byDay(window(all, back(29), last), ["spend", "leads"]);
  const from30 = back(29);
  const cplTarget = z?.targets?.cpl_target ?? 150, cplMax = z?.targets?.cpl_max ?? 200;

  // campaigns this week
  const camp: Record<string, { spend: number; leads: number; impressions: number }> = {};
  for (const r of w) {
    const c = (camp[r.campaign] ??= { spend: 0, leads: 0, impressions: 0 });
    c.spend += n(r.spend); c.leads += n(r.leads); c.impressions += n(r.impressions);
  }
  const camps = Object.entries(camp).filter(([, c]) => c.spend > 0).sort((a, b) => b[1].spend - a[1].spend);
  const maxSpend = Math.max(1, ...camps.map(([, c]) => c.spend));
  const withLeads = camps.filter(([, c]) => c.leads >= 3).map(([name, c]) => ({ name, cpl: c.spend / c.leads, leads: c.leads }));
  const maxCpl = Math.max(1, ...withLeads.map((c) => c.cpl));
  const toneCpl = (v: number | null): Tone => (v === null ? "neutral" : v <= cplTarget ? "good" : v <= cplMax ? "warn" : "bad");

  // ARGUS Creatives
  const campCache = readJson(M("ad-studio", "meta-campaign.json"));
  let studioAds = 0, batches = 0;
  try {
    for (const b of fs.readdirSync(M("ad-studio", "batches"))) {
      const man = readJson(M("ad-studio", "batches", b, "manifest.json"));
      if (!man) continue;
      batches++;
      studioAds += (man.ads ?? []).filter((a: any) => a.meta?.status === "in_meta").length;
    }
  } catch { /* none yet */ }

  const notes: DashNote[] = [];
  if (cpl !== null && cpl > cplMax) notes.push({ tone: "warn", text: `Meta cost per lead ₹${Math.round(cpl)} is over the ₹${cplMax} ceiling.` });
  if (z?.qualified?.rate_d7 !== undefined && z.qualified.rate_d7 < (z.targets?.qualified_rate_target ?? 20))
    notes.push({ tone: "warn", text: `${z.qualified.rate_d7}% of this week's leads are serious (goal ${z.targets?.qualified_rate_target ?? 20}%). ${z.qualified.junk_d7} were junk and ${z.qualified.not_reached_d7} not reached yet.` });
  if (z?.revenue?.week > z?.revenue?.prev_week) notes.push({ tone: "good", text: `Fees this week are up on last week: ₹${Math.round(z.revenue.week).toLocaleString("en-IN")} from ${z.revenue.week_payments} payments.` });
  const best = withLeads.slice().sort((a, b) => a.cpl - b.cpl)[0];
  if (best) notes.push({ tone: "info", text: `Cheapest leads this week: ${best.name} at ₹${Math.round(best.cpl)} per lead (${best.leads} leads).` });

  return {
    kind: "meta4m", kicker: "Report · Meta Ads · 4-Month Program", title: "Chennai lead engine.", accent: "Live.",
    sub: `Account act_${META_4M[0]} · ${back(6)} to ${last} vs the week before · leads quality from Zoho`,
    badge: "LIVE", asOf: mk?.channels?.meta?.ts ?? null,
    hero: [
      { label: "Spend this week", value: t.spend, format: "inr", sub: `₹${Math.round(t.spend / 7).toLocaleString("en-IN")} a day`, delta: delta(t.spend, pt.spend) },
      { label: "Leads this week", value: t.leads, format: "num", sub: `Zoho counted ${z?.leads?.today ?? "—"} today`, delta: delta(t.leads, pt.leads), tone: "good" },
      { label: "Cost per lead", value: cpl, format: "inr", sub: `target ₹${cplTarget} · ceiling ₹${cplMax}`, tone: toneCpl(cpl), delta: delta(cpl, pcpl), invert: true },
      { label: "Cost per serious lead", value: z?.cost?.per_qualified_d7 ?? null, format: "inr", sub: `${z?.qualified?.d7 ?? "—"} serious leads this week`, tone: "warn" },
    ],
    flow: [
      { label: "Seen", value: t.impressions, format: "num", detail: `${Math.round(t.reach).toLocaleString("en-IN")} people reached` },
      { label: "Clicked", value: t.clicks, format: "num", detail: `${t.impressions ? ((t.clicks / t.impressions) * 100).toFixed(2) : "0"}% click rate` },
      { label: "Leads", value: t.leads, format: "num", detail: `${t.clicks ? ((t.leads / t.clicks) * 100).toFixed(1) : "0"}% of clicks` },
      { label: "Serious", rate: false, value: z?.qualified?.d7 ?? null, format: "num", detail: `${z?.qualified?.rate_d7 ?? "—"}% of Zoho leads` },
      { label: "Paid", rate: false, value: z?.revenue?.week_payments ?? null, format: "num", detail: z?.revenue ? `₹${Math.round(z.revenue.week).toLocaleString("en-IN")} fees` : "—" },
    ],
    trend: {
      title: "Last 30 days",
      format: "num",
      series: [
        { name: "Leads", color: "#c8f560", points: series(daily, "leads", from30) },
        { name: "Spend (₹ thousands)", color: "#a78bfa", points: series(daily, "spend", from30).map(([d, v]) => [d, Math.round(v / 100) / 10]) },
      ],
    },
    cards: [
      { label: "New leads today (Zoho)", value: z?.leads?.today ?? null, format: "num", sub: `${z?.leads?.yesterday ?? "—"} yesterday` },
      { label: "Serious-lead rate", value: z?.qualified?.rate_d7 ?? null, format: "pct", sub: `goal ${z?.targets?.qualified_rate_target ?? 20}%`, tone: (z?.qualified?.rate_d7 ?? 0) >= 20 ? "good" : "bad" },
      { label: "Hot leads open", value: z?.qualified?.hot_open_30d ?? null, format: "num", sub: "serious, not yet closed (30 days)" },
      { label: "Fees this week", value: z?.revenue?.week ?? null, format: "inr", sub: `${z?.revenue?.week_payments ?? 0} payments`, delta: delta(z?.revenue?.week ?? null, z?.revenue?.prev_week ?? null), tone: "good" },
      { label: "Click rate", value: t.impressions ? (t.clicks / t.impressions) * 100 : null, format: "pct", sub: "of people who saw an ad", delta: delta(t.impressions ? t.clicks / t.impressions : null, pt.impressions ? pt.clicks / pt.impressions : null) },
      { label: "ARGUS Creatives", value: studioAds, format: "num", sub: campCache?.id ? `ads made by Ad Studio · ${batches} sets · paused` : "campaign not created yet" },
    ],
    lists: [
      {
        title: "Where the money went",
        rows: camps.slice(0, 8).map(([name, c]) => ({ name, sub: `${c.leads} leads${c.leads ? ` · ₹${Math.round(c.spend / c.leads)} each` : ""}`, value: c.spend, format: "inr" as Fmt, bar: c.spend / maxSpend, tone: toneCpl(c.leads ? c.spend / c.leads : null) })),
      },
      {
        title: "Cost per lead by campaign",
        rows: withLeads.sort((a, b) => a.cpl - b.cpl).slice(0, 8).map((c) => ({ name: c.name, sub: `${c.leads} leads`, value: c.cpl, format: "inr" as Fmt, bar: c.cpl / maxCpl, tone: toneCpl(c.cpl) })),
      },
    ],
    notes,
  };
}

// ---- Google Ads ---------------------------------------------------------------------

function google(): Dash {
  const all = csv(M("metrics", "history", "google-daily.csv"));
  const mk = readJson(M("metrics", "marketing-latest.json"));
  const spent = all.filter((r) => n(r.spend) > 0).map((r) => r.date).sort();
  const lastSpend = spent.pop() ?? null;
  const from90 = daysAgo(90);
  const w30 = window(all, daysAgo(30), daysAgo(1));
  const w90 = window(all, from90, daysAgo(1));
  // the numbers that matter when the account is paused: its last 30 active days
  const activeEnd = lastSpend ?? daysAgo(1);
  const aEnd = new Date(`${activeEnd}T00:00:00Z`);
  const aFrom = day(new Date(aEnd.getTime() - 29 * 86_400_000));
  const active = window(all, aFrom, activeEnd);
  const idle = lastSpend ? Math.floor((Date.now() - Date.parse(`${lastSpend}T00:00:00Z`)) / 86_400_000) : null;
  const paused = idle !== null && idle > 3;
  const tot = (rows: typeof all) => ({
    spend: sum(rows.map((r) => n(r.spend))), clicks: sum(rows.map((r) => n(r.clicks))), impressions: sum(rows.map((r) => n(r.impressions))),
    conv: sum(rows.map((r) => n(r.conversions))), value: sum(rows.map((r) => n(r.conversions_value))),
  });
  const t = tot(paused ? active : w30);
  const t90 = tot(w90);
  const daily = byDay(window(all, daysAgo(120), daysAgo(1)), ["spend", "clicks", "conversions"]);

  const camp: Record<string, { spend: number; clicks: number; conv: number; is: number[]; type: string; last: string }> = {};
  for (const r of window(all, daysAgo(120), daysAgo(1))) {
    const c = (camp[r.campaign] ??= { spend: 0, clicks: 0, conv: 0, is: [], type: r.type, last: r.date });
    c.spend += n(r.spend); c.clicks += n(r.clicks); c.conv += n(r.conversions);
    if (r.search_impression_share) c.is.push(n(r.search_impression_share));
    if (r.date > c.last) c.last = r.date;
  }
  const camps = Object.entries(camp).filter(([, c]) => c.spend > 0).sort((a, b) => b[1].spend - a[1].spend);
  const maxSpend = Math.max(1, ...camps.map(([, c]) => c.spend));
  const isAvg = (xs: number[]) => (xs.length ? (sum(xs) / xs.length) * 100 : null);
  const lostRank = (() => {
    const xs = active.map((r) => n(r.search_rank_lost_is)).filter((x) => x > 0);
    return xs.length ? (sum(xs) / xs.length) * 100 : null;
  })();
  const lostBudget = (() => {
    const xs = active.map((r) => n(r.search_budget_lost_is)).filter((x) => x > 0);
    return xs.length ? (sum(xs) / xs.length) * 100 : null;
  })();
  const windowLabel = paused ? `its last 30 active days (to ${activeEnd})` : "the last 30 days";

  const notes: DashNote[] = [];
  if (paused) notes.push({ tone: "warn", text: `No Google Ads spend for ${idle} days (last spend ${lastSpend}). Numbers below are from ${windowLabel}.` });
  if (lostRank !== null && lostRank > 50) notes.push({ tone: "warn", text: `Ads lost about ${Math.round(lostRank)}% of possible searches to low ad rank: bids or quality, not budget.` });
  if (t.conv === 0 && t.spend > 0) notes.push({ tone: "warn", text: `₹${Math.round(t.spend).toLocaleString("en-IN")} spent with no tracked conversions in ${windowLabel}. Check the conversion tag before restarting.` });
  if (mk?.channels?.google?.status === "ok") notes.push({ tone: "info", text: "The Google Ads connection is working: the daily pull runs every 6 hours." });

  return {
    kind: "google", kicker: "Report · Google Ads", title: "Search ads.", accent: paused ? "Paused." : "Live.",
    sub: `Customer 3989052201 · ${paused ? `last spend ${lastSpend}` : "last 30 days"} · 90-day history from the 6-hourly pull`,
    badge: paused ? "PAUSED" : "LIVE", asOf: mk?.channels?.google?.ts ?? null,
    hero: [
      { label: paused ? "Spend, last 30 active days" : "Spend, 30 days", value: t.spend, format: "inr", sub: `${t90.spend ? `₹${Math.round(t90.spend).toLocaleString("en-IN")} in 90 days` : "nothing in 90 days"}` },
      { label: "Clicks", value: t.clicks, format: "num", sub: `₹${t.clicks ? Math.round(t.spend / t.clicks) : 0} per click` },
      { label: "Conversions", value: t.conv, format: "num", sub: t.conv ? `₹${Math.round(t.spend / t.conv)} each` : "none tracked", tone: t.conv ? "good" : "bad" },
      { label: "Days since last spend", value: idle, format: "num", sub: lastSpend ? `last on ${lastSpend}` : "never", tone: paused ? "warn" : "good" },
    ],
    flow: [
      { label: "Shown", value: t.impressions, format: "num", detail: "times an ad appeared" },
      { label: "Clicked", value: t.clicks, format: "num", detail: `${t.impressions ? ((t.clicks / t.impressions) * 100).toFixed(1) : 0}% click rate` },
      { label: "Converted", value: t.conv, format: "num", detail: `${t.clicks ? ((t.conv / t.clicks) * 100).toFixed(1) : 0}% of clicks` },
      { label: "Value", value: t.value, format: "inr", detail: "conversion value reported" },
    ],
    trend: {
      title: "Last 120 days",
      format: "num",
      series: [
        { name: "Spend (₹ hundreds)", color: "#5ee6d0", points: series(daily, "spend", daysAgo(120)).map(([d, v]) => [d, Math.round(v) / 100]) },
        { name: "Clicks", color: "#c8f560", points: series(daily, "clicks", daysAgo(120)) },
      ],
    },
    cards: [
      { label: "Click rate", value: t.impressions ? (t.clicks / t.impressions) * 100 : null, format: "pct", sub: "of searches that saw an ad" },
      { label: "Cost per click", value: t.clicks ? t.spend / t.clicks : null, format: "inr", sub: windowLabel },
      { label: "Impression share", value: isAvg(active.map((r) => n(r.search_impression_share)).filter((x) => x > 0)), format: "pct", sub: "of searches we could have shown on" },
      { label: "Lost to ad rank", value: lostRank, format: "pct", sub: "bids or quality too low", tone: (lostRank ?? 0) > 50 ? "bad" : "neutral" },
      { label: "Lost to budget", value: lostBudget, format: "pct", sub: "budget ran out", tone: (lostBudget ?? 0) > 20 ? "warn" : "neutral" },
      { label: "Campaigns run", value: camps.length, format: "num", sub: "in the last 120 days" },
    ],
    lists: [
      {
        title: "Campaigns (last 120 days)",
        rows: camps.slice(0, 8).map(([name, c]) => ({
          name, sub: `${c.type.toLowerCase()} · ${c.clicks} clicks · ${c.conv} conv · last ${c.last}`, value: c.spend, format: "inr" as Fmt, bar: c.spend / maxSpend, tone: c.conv ? "good" : "neutral",
        })),
      },
      {
        title: "Impression share by campaign",
        rows: camps.slice(0, 8).map(([name, c]) => ({ name, sub: c.type.toLowerCase(), value: isAvg(c.is), format: "pct" as Fmt, bar: (isAvg(c.is) ?? 0) / 100 })),
      },
    ],
    notes,
  };
}

// ---- SEO + AEO ------------------------------------------------------------------------

function seo(): Dash {
  const mk = readJson(M("metrics", "marketing-latest.json"));
  const a = readJson(M("seo", "audit-latest.json"));
  const ledger: any[] = readJson(M("publish-ledger.json"))?.entries ?? [];
  const aeo = mk?.aeo ?? {};
  const gsc = mk?.channels?.seo ?? {};
  const blogs = ledger.filter((e) => e.kind === "blog" && !e.dry_run && e.url && !String(e.url).includes("wp-admin"));
  const last30 = blogs.filter((e) => Date.parse(e.ts) >= Date.now() - 30 * 86_400_000);
  // posts per week for the trend
  const weeks: Record<string, number> = {};
  for (let k = 25; k >= 0; k--) weeks[daysAgo(k * 7)] = 0;
  const wkeys = Object.keys(weeks).sort();
  for (const b of blogs) {
    const d = String(b.ts).slice(0, 10);
    const wk = wkeys.filter((x) => x <= d).pop();
    if (wk) weeks[wk]++;
  }
  const pages: any[] = a?.pages ?? [];
  const maxPage = Math.max(1, ...pages.map((p) => Math.max(p.now, p.prev)));
  const checks = [
    { name: "AI crawlers allowed", ok: aeo.ai_bots_allowed === aeo.ai_bots_total, sub: `${aeo.ai_bots_allowed ?? "—"} of ${aeo.ai_bots_total ?? "—"} (GPTBot, ClaudeBot, Perplexity…)` },
    { name: "llms.txt", ok: !!aeo.llms_txt, sub: "a map of the site for AI assistants" },
    { name: "Sitemap", ok: !!aeo.sitemap, sub: "sitemap.xml found" },
    { name: "FAQ schema", ok: !!aeo.faq_schema, sub: "question-and-answer markup AI answers quote" },
    { name: "Organisation schema", ok: !!aeo.org_schema, sub: "tells Google and AI who Digital Scholar is" },
  ];
  const ago = (k: number) => Date.now() - k * 86_400_000;

  const notes: DashNote[] = [];
  if (gsc.status !== "ok")
    notes.push({ tone: "warn", text: "Search Console isn't connected live: the login ARGUS uses can't see sc-domain:digitalscholar.in. Search numbers below are from the 26 Nov audit until access is granted." });
  if (a) for (const p of (a.problems ?? []).slice(0, 3)) notes.push({ tone: "warn", text: p });
  if (aeo.score !== undefined && aeo.score < (aeo.min_score ?? 70)) notes.push({ tone: "info", text: `AEO score ${aeo.score}/100. Adding FAQ and organisation schema is the quickest way past ${aeo.min_score ?? 70}.` });

  return {
    kind: "seo", kicker: "Report · SEO + AEO", title: "Search and AI answers.", accent: gsc.status === "ok" ? "Live." : "Audit view.",
    sub: `digitalscholar.in · AEO checked ${aeo.ts ? "today" : "—"} · search numbers ${gsc.status === "ok" ? "live from Search Console" : `from the audit of ${a?.date ?? "—"}`}`,
    badge: gsc.status === "ok" ? "LIVE" : "GSC OFF", asOf: aeo.ts ?? null,
    hero: [
      { label: "Search clicks, 3 months", value: a?.clicks_3m ?? null, format: "num", sub: `${a ? Math.round((a.youtubers_post_clicks / a.clicks_3m) * 100) : "—"}% from one YouTubers post`, delta: delta(a?.clicks_3m ?? null, a?.clicks_prev_3m ?? null) },
      { label: "Real course-search clicks", value: a?.nonbrand_real_clicks ?? null, format: "num", sub: "non-brand, on topics we sell (3 months)", tone: "bad" },
      { label: "AEO score", value: aeo.score ?? null, format: "num", sub: `ready for ChatGPT, Gemini, Perplexity · goal ${aeo.min_score ?? 70}`, tone: (aeo.score ?? 0) >= (aeo.min_score ?? 70) ? "good" : "warn" },
      { label: "Blog posts live", value: blogs.length, format: "num", sub: `${last30.length} in the last 30 days, by the SEO agent`, tone: "good" },
    ],
    flow: [
      { label: "Shown", value: a?.impressions_3m ?? null, format: "num", detail: "impressions, 3 months" },
      { label: "Clicked", value: a?.clicks_3m ?? null, format: "num", detail: `${a?.ctr_pct ?? "—"}% click rate` },
      { label: "Minus YouTubers", value: a ? a.clicks_3m - a.youtubers_post_clicks : null, format: "num", detail: "what's left for the business" },
      { label: "Brand", value: a?.brand_clicks ?? null, format: "num", detail: "people who know us" },
      { label: "New people", value: a?.nonbrand_real_clicks ?? null, format: "num", detail: "course searches we win" },
    ],
    trend: { title: "Blog posts published per week (SEO agent)", format: "num", series: [{ name: "Posts", color: "#c8f560", points: wkeys.map((k) => [k, weeks[k]] as [string, number]) }] },
    cards: [
      { label: "Brand-search clicks", value: a?.brand_clicks ?? null, format: "num", sub: "3 months", delta: delta(a?.brand_clicks ?? null, a?.brand_clicks_prev ?? null), tone: "bad" },
      { label: "Chennai-search clicks", value: a?.chennai_clicks ?? null, format: "num", sub: "3 months", delta: delta(a?.chennai_clicks ?? null, a?.chennai_clicks_prev ?? null), tone: "bad" },
      { label: "Impressions", value: a?.impressions_3m ?? null, format: "num", sub: "3 months", delta: delta(a?.impressions_3m ?? null, a?.impressions_prev_3m ?? null) },
      { label: "Average position", value: a?.position ?? null, format: "pos", sub: `was ${a?.position_prev ?? "—"}`, delta: delta(a?.position ?? null, a?.position_prev ?? null), invert: true },
      { label: "Click rate", value: a?.ctr_pct ?? null, format: "pct", sub: `was ${a?.ctr_prev_pct ?? "—"}%`, delta: delta(a?.ctr_pct ?? null, a?.ctr_prev_pct ?? null) },
      { label: "Sites linking in", value: a?.referring_sites ?? null, format: "num", sub: "72% of links from two own sites" },
    ],
    lists: [
      {
        title: "AI-answer readiness (live check)",
        rows: checks.map((c) => ({ name: `${c.ok ? "✓" : "✗"} ${c.name}`, sub: c.sub, value: null, format: "num" as Fmt, bar: c.ok ? 1 : 0.06, tone: c.ok ? ("good" as Tone) : ("bad" as Tone) })),
      },
      {
        title: "Money pages: clicks, 3 months vs before",
        rows: pages.map((p) => ({ name: p.name, sub: `was ${p.prev.toLocaleString("en-IN")} · ${Math.round(((p.now - p.prev) / p.prev) * 100)}%`, value: p.now, format: "num" as Fmt, bar: p.now / maxPage, tone: (p.now < p.prev ? "bad" : "good") as Tone })),
      },
      {
        title: "Latest posts by the SEO agent",
        rows: blogs.slice(-7).reverse().map((b) => ({
          name: b.title || b.slug, sub: new Date(b.ts).toLocaleDateString("en-IN", { day: "numeric", month: "short" }) + (Date.parse(b.ts) > ago(1) ? " · new" : ""),
          value: null, format: "num" as Fmt, bar: 0, link: b.url, tone: "good" as Tone,
        })),
      },
    ],
    notes,
  };
}
