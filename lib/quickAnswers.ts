import fs from "fs";
import path from "path";
import { VAULT_ROOT } from "./config";
import { readSocial } from "./socialCommand";
import { readDash } from "./reportDash";
import type { RouteResult } from "./router";

type Panel = NonNullable<RouteResult["panels"]>[number];

// ---------------------------------------------------------------------------
// Pre-made answers: the questions a business owner asks most, answered from
// the latest pulled files the moment they're asked (no model call). The texts
// are rebuilt every few minutes and their audio is synthesised ahead of time
// (lib/tts.ts prewarm), so the reply starts playing almost instantly.
// ---------------------------------------------------------------------------

interface Quick { id: string; re: RegExp; text: string; panels: Panel[] }

/* eslint-disable @typescript-eslint/no-explicit-any */
function readJson<T = any>(p: string): T | null {
  try {
    return JSON.parse(fs.readFileSync(p, "utf-8")) as T;
  } catch {
    return null;
  }
}

/** ₹288432 → "2.88 lakh rupees", ₹3371 → "3,371 rupees" (spoken) */
export function rupees(v: number | null | undefined): string {
  if (v === null || v === undefined || !Number.isFinite(v)) return "an unknown amount";
  if (v >= 1e7) return `${(v / 1e7).toFixed(2).replace(/\.?0+$/, "")} crore rupees`;
  if (v >= 1e5) return `${(v / 1e5).toFixed(2).replace(/\.?0+$/, "")} lakh rupees`;
  return `${Math.round(v).toLocaleString("en-IN")} rupees`;
}
const big = (v: number) => (v >= 1e5 ? `${(v / 1e5).toFixed(2).replace(/\.?0+$/, "")} lakh` : v >= 1e4 ? `${(v / 1e3).toFixed(1).replace(/\.0$/, "")} thousand` : Math.round(v).toLocaleString("en-IN"));
const pct = (a: number, b: number) => Math.round(((a - b) / b) * 100);
function istTime(iso: string) {
  const d = new Date(iso);
  const today = new Date().toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" }) === d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata" });
  const t = d.toLocaleTimeString("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit" }).replace(":00", "").replace(/\s?(am|pm)/i, (m) => ` ${m.trim().toUpperCase()}`);
  return today ? `today at ${t}` : `${d.toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", weekday: "long" })} at ${t}`;
}

/** "Cheapest leads: DS 50 percent offer testing at 105 rupees each." */
function cheapest(m: ReturnType<typeof readDash>): string {
  const rows = m.lists.find((l) => l.title.startsWith("Cost per lead"))?.rows ?? [];
  const best = rows[0];
  if (!best || best.value === null) return "";
  const name = best.name.replace(/_/g, " ").replace(/%/g, " percent").replace(/\s+/g, " ").trim();
  return ` Cheapest leads come from ${name}, at ${rupees(best.value)} each.`;
}

let cache: { at: number; list: Quick[] } | null = null;
const TTL = 5 * 60_000;

export function quickList(fresh = false): Quick[] {
  if (!fresh && cache && Date.now() - cache.at < TTL) return cache.list;
  const list: Quick[] = [];
  const z = readJson(path.join(VAULT_ROOT, "system", "metrics", "zoho-latest.json"));
  const add = (id: string, re: RegExp, text: string | null, panels: Panel[] = ["pacing"]) => {
    if (text) list.push({ id, re, text, panels });
  };

  if (z?.status === "ok") {
    const L = z.leads, Q = z.qualified, C = z.cost, R = z.revenue;
    add("leads", /\b(how many|any|new|number of)\b.*\bleads?\b|\bleads? (today|so far|this week)\b|^leads?$/,
      `${L.today} new leads today and ${L.d7} this week. ${Q.d7} of this week's are serious, that's ${Q.rate_d7} percent against a ${z.targets?.qualified_rate_target ?? 20} percent goal.`);
    add("cpq", /cost per (serious|qualified|good) lead|cost of (serious|qualified) leads?/,
      `Each serious lead cost ${rupees(C.per_qualified_d7)} this week. A lead of any kind cost ${rupees(C.per_lead_d7)}, against a ${z.targets?.cpl_target ?? 150} rupee target.`);
    add("serious", /\b(serious|qualified|good|quality|hot)\b.*\bleads?\b|\blead quality\b/,
      `${Q.d7} serious leads this week, ${Q.rate_d7} percent of the total. ${Q.junk_d7} were junk and ${Q.not_reached_d7} haven't been reached yet. ${Q.hot_open_30d} hot leads are still open.`);
    if (R) {
      const vs = R.prev_week ? (R.week >= R.prev_week ? `, up ${pct(R.week, R.prev_week)} percent on last week` : `, down ${-pct(R.week, R.prev_week)} percent on last week`) : "";
      add("fees", /\b(fees|revenue|sales|collections?|collected|payments?|money (came|come) in|how much did we (make|earn|collect))\b/,
        `${rupees(R.week)} in fees this week from ${R.week_payments} payments${vs}. This month so far it's ${rupees(R.mtd)}, heading for about ${rupees(R.projected_month)}.`);
      add("business", /how(?:'s| is| are) (the )?(business|we doing|things)( this week)?|business (update|summary)|give me (a|the) (quick )?(update|summary)/,
        `This week: ${L.d7} leads, ${Q.d7} serious, ${rupees(R.week)} in fees from ${R.week_payments} payments. Ads cost ${rupees(C.per_lead_d7)} a lead and ${rupees(C.per_qualified_d7)} a serious lead. The weak spot is lead quality at ${Q.rate_d7} percent.`);
    }
  }

  try {
    const m = readDash("meta4m");
    const spend = m.hero.find((h) => h.label.startsWith("Spend"))?.value ?? null;
    const leads = m.hero.find((h) => h.label.startsWith("Leads"))?.value ?? null;
    const cpl = m.hero.find((h) => h.label === "Cost per lead")?.value ?? null;
    if (spend !== null && leads !== null)
      add("meta4m", /(4|four) ?months?.*\b(ads?|meta|campaigns?)\b|\bmeta\b.*(4|four) ?months?|chennai (ads|account|campaigns?)/,
        `The 4-month Chennai account spent ${rupees(spend)} this week for ${Math.round(leads)} leads, ${rupees(cpl)} each.${cheapest(m)}`, ["paid"]);
  } catch { /* no history yet */ }

  try {
    const g = readDash("google");
    const idle = g.hero.find((h) => h.label === "Days since last spend")?.value ?? null;
    add("google", /\bgoogle ads?\b|search ads/,
      g.badge === "PAUSED" && idle !== null
        ? `Google Ads hasn't spent in ${idle} days. In its last 30 active days it spent ${rupees(g.hero[0].value)} for ${Math.round(g.hero[2].value ?? 0)} conversions, and lost about ${Math.round(g.cards.find((c) => c.label === "Lost to ad rank")?.value ?? 0)} percent of searches to low ad rank.`
        : `Google Ads spent ${rupees(g.hero[0].value)} in the last 30 days for ${Math.round(g.hero[2].value ?? 0)} conversions.`, ["paid"]);
  } catch { /* no history yet */ }

  try {
    const s = readSocial();
    const next = s.next[0];
    add("nextpost", /next (post|reel|video)|what'?s (going|posting) (live|out)|when'?s the next post|social (schedule|queue)/,
      next ? `Next post goes out ${istTime(next.when)}: ${next.title.replace(/^Rishi: /, "")}, on ${next.platforms.length} platforms. ${s.totals.live} of ${s.totals.planned} are live, ${s.totals.scheduled} more are queued.` : "Nothing is queued on social right now.", ["deck"]);
    const ig = s.platforms.find((p) => p.key === "instagram");
    add("social", /how(?:'s| is) (our )?social|social media (numbers|update|doing)|followers|how many (people )?follow/,
      `Across all accounts you have ${big(s.totals.audience)} followers. Digital Scholar's Instagram has ${big(ig?.followers ?? 0)}, up ${ig?.gained ?? 0} in 30 days. Views this week are ${big(s.totals.weekViews)}, and ${s.totals.live} of the ${s.totals.planned} planned posts are live.`, ["deck"]);
  } catch { /* social folder missing */ }

  cache = { at: Date.now(), list };
  return list;
}

/** instant tier-2 answer when the ask is one of the pre-made questions */
export function quickAnswer(transcript: string): RouteResult | null {
  const t = transcript.toLowerCase().replace(/[.!?,;:]+/g, " ").replace(/\s+/g, " ").trim();
  if (t.split(" ").length > 16) return null; // long asks are real questions for the model
  // commands are never questions: "make ads for the 4 month program" must still dispatch
  if (/^(make|create|run|publish|post|build|render|generate|write|open|show|pull up|bring up|launch)\b/.test(t)) return null;
  const hit = quickList().find((q) => q.re.test(t));
  return hit ? { tier: 2, engine: "rules", reply: hit.text, panels: hit.panels } : null;
}

/** every pre-made answer's current text, for audio prewarming */
export function quickTexts(): string[] {
  return quickList().map((q) => q.text);
}
