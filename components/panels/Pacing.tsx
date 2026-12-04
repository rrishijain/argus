"use client";

import { memo } from "react";
import type { Marketing, ZohoSnapshot } from "@/lib/vault";
import { fmtINR, fmtINRShort } from "@/lib/format";
import { CountUp } from "./shared";

// ---------------------------------------------------------------------------
// Your business this week — the owner's strip (replaced "Primary Directive ·
// Budget Pacing" on 4 Dec 2026: Rishi found ROAS/contribution/pace jargon hard
// to act on). Six plain numbers from Zoho (scripts/zoho_context.py) and the ad
// pull, one sentence that says what to do, and the month's budget in words.
// Verdict colours are simple thresholds against the targets IN the Zoho file
// (CPL ₹150 target / ₹200 max, 20% qualified); marketing verdicts stay in Python.
// ---------------------------------------------------------------------------

type Tone = "good" | "warn" | "bad" | "";

function pct(a?: number | null, b?: number | null) {
  if (a == null || !b) return null;
  return Math.round(((a - b) / b) * 100);
}

function Trend({ now, before, label = "vs last week", inverse = false }: { now?: number | null; before?: number | null; label?: string; inverse?: boolean }) {
  const d = pct(now, before);
  if (d === null) return null;
  const up = d > 0;
  const good = inverse ? !up : up;
  return (
    <span className={`ow-trend ${d === 0 ? "" : good ? "good" : "bad"}`}>
      {d === 0 ? "same" : `${up ? "▲" : "▼"} ${Math.abs(d)}%`} {label}
    </span>
  );
}

function Tile({ label, value, note, tone = "", delay, children }: { label: string; value: React.ReactNode; note?: React.ReactNode; tone?: Tone; delay: number; children?: React.ReactNode }) {
  return (
    <div className={`ow-tile ${tone}`} style={{ ["--d" as string]: `${delay}ms` }}>
      <span className="ow-label">{label}</span>
      <b className="ow-value">{value}</b>
      {note && <span className="ow-note">{note}</span>}
      {children}
    </div>
  );
}

function verdict(z: ZohoSnapshot): { text: string; tone: Tone } {
  const rate = z.qualified?.rate_d7 ?? null;
  const target = z.targets?.qualified_rate_target ?? 20;
  const cpq = z.cost?.per_qualified_d7 ?? null;
  const cpl = z.cost?.per_lead_d7 ?? null;
  const cplMax = z.targets?.cpl_max ?? 200;
  const rev = z.revenue?.week ?? 0;
  const revPrev = z.revenue?.prev_week ?? 0;
  const revWord = rev >= revPrev ? "Fees are up on last week" : "Fees are down on last week";
  if (rate !== null && rate < target / 2) {
    return {
      tone: "bad",
      text: `Only ${Math.round(rate)} in 100 leads are serious (goal ${target}). Fix lead quality before adding budget. ${revWord}.`,
    };
  }
  if (cpl !== null && cpl > cplMax) {
    return { tone: "warn", text: `Leads cost ₹${Math.round(cpl)} each, above the ₹${cplMax} limit. Pause the costliest ads. ${revWord}.` };
  }
  if (rate !== null && rate < target) {
    return { tone: "warn", text: `${Math.round(rate)}% of leads are serious, close to the ${target}% goal${cpq ? `; each serious lead costs ${fmtINRShort(cpq)}` : ""}. ${revWord}.` };
  }
  return { tone: "good", text: `Healthy week: good lead quality at a fair cost. ${revWord}. Safe to test more budget.` };
}

const Pacing = memo(function Pacing({ m, z, hot }: { m: Marketing | null; z?: ZohoSnapshot | null; hot?: boolean }) {
  const p = m?.pacing;
  const t = z?.targets ?? {};
  const rate = z?.qualified?.rate_d7 ?? null;
  const cpl = z?.cost?.per_lead_d7 ?? null;
  const v = z && z.status === "ok" ? verdict(z) : null;
  const spendPct = p?.budget ? Math.min((p.spend_mtd / p.budget) * 100, 100) : 0;
  const markPct = p?.budget ? Math.min((p.expected_mtd / p.budget) * 100, 100) : 0;
  const stale = z?.status === "error";

  return (
    <section className={`objective owner boot-stagger ${hot ? "voice-hot" : ""}`} style={{ animationDelay: "0.58s" }}>
      <div className="obj-label">
        Your business this week
        {z?.as_of && <span className="ow-asof">{stale ? "Zoho not updated: showing last good numbers" : `updated ${z.generated_at?.slice(11, 16) ?? ""}`}</span>}
      </div>

      {v && <p className={`ow-verdict ${v.tone}`}><i aria-hidden="true" />{v.text}</p>}
      {!z && <p className="ow-verdict">Waiting for the first Zoho pull (scripts/zoho_context.py).</p>}

      {z && (
        <div className="ow-grid">
          <Tile label="New leads today" delay={0} value={<CountUp value={z.leads?.today ?? 0} format={(n) => fmtINR(n)} />}
            note={`yesterday ${z.leads?.yesterday ?? "—"}`} />
          <Tile label="Leads this week" delay={70} value={<CountUp value={z.leads?.d7 ?? 0} format={(n) => fmtINR(n)} />}
            note={<Trend now={z.leads?.d7} before={z.leads?.prev_d7} />} />
          <Tile label="Serious leads" delay={140}
            tone={rate === null ? "" : rate >= (t.qualified_rate_target ?? 20) ? "good" : rate >= (t.qualified_rate_target ?? 20) / 2 ? "warn" : "bad"}
            value={<CountUp value={z.qualified?.d7 ?? 0} format={(n) => fmtINR(n)} />}
            note={rate === null ? "—" : `${Math.round(rate)} in 100 · goal ${t.qualified_rate_target ?? 20}`}>
            <span className="ow-meter" aria-hidden="true">
              <i style={{ width: `${Math.min(100, ((rate ?? 0) / (t.qualified_rate_target ?? 20)) * 100)}%` }} />
            </span>
          </Tile>
          <Tile label="Cost per serious lead" delay={210}
            tone={z.cost?.per_qualified_d7 == null ? "" : (z.cost.per_qualified_d7 <= (t.cpl_max ?? 200) * 5 ? "good" : "bad")}
            value={z.cost?.per_qualified_d7 != null ? <><span className="ow-cur">₹</span><CountUp value={z.cost.per_qualified_d7} /></> : "—"}
            note={<>₹{cpl != null ? Math.round(cpl) : "—"} per lead · <span className={cpl != null && cpl > (t.cpl_max ?? 200) ? "bad" : ""}>limit ₹{t.cpl_max ?? 200}</span></>} />
          <Tile label="Fees collected this week" delay={280}
            tone={(z.revenue?.week ?? 0) >= (z.revenue?.prev_week ?? 0) ? "good" : "warn"}
            value={<><span className="ow-cur">₹</span><CountUp value={z.revenue?.week ?? 0} /></>}
            note={<>{z.revenue?.week_payments ?? 0} payments · <Trend now={z.revenue?.week} before={z.revenue?.prev_week} /></>} />
          <Tile label="Fees this month" delay={350}
            value={<><span className="ow-cur">₹</span><CountUp value={z.revenue?.mtd ?? 0} /></>}
            note={z.revenue?.projected_month ? <>on pace for <b>{fmtINRShort(z.revenue.projected_month)}</b> · {z.qualified?.hot_open_30d ?? 0} hot leads to close</> : `${z.qualified?.hot_open_30d ?? 0} hot leads to close`} />
        </div>
      )}

      {p && (
        <div className="ow-budget">
          <span>
            Ad budget used <b>{fmtINRShort(p.spend_mtd)}</b> of {fmtINRShort(p.budget)} · day {p.day} of {p.days_in_month}
          </span>
          <div className="progress" role="progressbar" aria-label="ad budget used this month"
            aria-valuemin={0} aria-valuemax={Math.max(p.budget, 1)} aria-valuenow={Math.round(p.spend_mtd)}>
            <i style={{ width: `${spendPct}%` }} />
            <b className="pace-mark" style={{ left: `${markPct}%` }} title="where spend would be if the budget were spread evenly" />
          </div>
          <span className="ow-hint">{p.status === "under" ? "spending slower than plan" : p.status === "over" ? "spending faster than plan" : "on plan"}</span>
        </div>
      )}
    </section>
  );
});

export default Pacing;
