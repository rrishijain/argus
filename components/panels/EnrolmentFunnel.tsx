"use client";

import { memo } from "react";
import type { Funnel, FunnelStage } from "@/lib/vault";
import { deltaGood, fmtAge, fmtDelta, fmtINR, fmtINRShort } from "@/lib/format";
import { NumberRoll, PanelLoading, SectionTitle, Sparkline, verdictCls } from "./shared";

// ---------------------------------------------------------------------------
// Enrolment Funnel: the money coming IN, next to Paid Media's money going out.
// Leads -> counselled -> admissions over the last 7 complete days, then fees
// collected and cost per enrolment. Everything (counts, rates, verdicts, the
// spend behind the cost) arrives computed in funnel-latest.json, written by
// scripts/funnel_context.py. This component only renders; it judges nothing.
// ---------------------------------------------------------------------------

const VERDICT_WORD: Record<string, string> = { ok: "good", warn: "watch", bad: "bad" };

function StageRow({ s, top }: { s: FunnelStage; top: number }) {
  const width = top > 0 ? Math.max((s.count / top) * 100, 4) : 0;
  const good = deltaGood(s.delta);
  const cls = verdictCls(s.verdict);
  return (
    <div className={`funnel-row ${cls}`}>
      <span className="funnel-label">{s.label}</span>
      <span className="funnel-bar" aria-hidden="true">
        <i style={{ width: `${width}%` }} />
      </span>
      <span className="funnel-count">
        <NumberRoll text={fmtINR(s.count)} />
      </span>
      <span className="funnel-meta">
        {s.rate !== null ? (
          <>
            <b>{s.rate.toFixed(s.rate < 10 ? 1 : 0)}%</b> of {s.key === "admissions" ? "counselled" : "leads"}
            {VERDICT_WORD[cls] && <em> · {VERDICT_WORD[cls]}</em>}
          </>
        ) : (
          <>new in window</>
        )}
      </span>
      <span className={`funnel-delta ${good === null ? "zero" : good ? "" : "neg"}`}>{fmtDelta(s.delta)}</span>
    </div>
  );
}

const EnrolmentFunnel = memo(function EnrolmentFunnel({
  f,
  hot,
  loading,
}: {
  f: Funnel | null;
  hot?: boolean;
  loading?: boolean;
}) {
  const stages = f?.stages ?? [];
  const ready = !!f && f.status !== "skipped" && f.status !== "error" && stages.length > 0;
  const age = fmtAge(f?.generated_at ?? null);
  const days = f?.window?.days ?? 7;

  const tick = loading && !f
    ? { text: "LOADING", cls: "dim" }
    : !f || f.status === "skipped"
      ? { text: "NOT WIRED", cls: "dim" }
      : f.status === "error"
        ? { text: "ERROR", cls: "bad" }
        : {
            text: `${days}D${f.sample ? " · SAMPLE" : ""}${f.status === "partial" ? " · PARTIAL" : ""} · ${age.label}`,
            cls: f.sample || f.status === "partial" || age.stale ? "warn" : "",
          };

  const top = stages[0]?.count ?? 0;
  const cost = f?.cost;
  const col = f?.collected;
  const costCls = verdictCls(cost?.verdict);
  const colGood = deltaGood(col?.delta);
  const cpeGood = deltaGood(cost?.delta_per_enrolment, true);
  const batch = f?.batch;
  const untouched = f?.untouched;
  const untouchedFlag = f?.flags?.find((x) => x.code === "untouched_leads");

  return (
    <section
      className={`block funnel accent-mint boot-stagger ${hot ? "voice-hot" : ""}`}
      style={{ animationDelay: "0.18s" }}
    >
      <SectionTitle title="Enrolment Funnel" tick={tick.text} tickCls={tick.cls} />
      {loading && !f ? (
        <PanelLoading lines={3} />
      ) : !ready ? (
        <div className="prio dim">
          {f?.error || "no lead data yet. Drop leads.csv into system/funnel/ and run scripts/funnel_context.py"}
        </div>
      ) : (
        <>
          <div className="funnel-rows">
            {stages.map((s) => (
              <StageRow key={s.key} s={s} top={top} />
            ))}
          </div>
          {f.spark?.leads && f.spark.leads.length > 1 && (
            <div className="funnel-spark" title="leads per day, last 14 days">
              <span>leads · 14d</span>
              <Sparkline points={f.spark.leads} />
            </div>
          )}

          <div className="kpi-grid funnel-kpis">
            <div className="kpi">
              <span className="kpi-label">Fees collected</span>
              <span className={`kpi-delta ${colGood === null ? "zero" : colGood ? "" : "neg"}`}>{fmtDelta(col?.delta)}</span>
              <span className="kpi-value">
                <NumberRoll text={col?.amount != null ? fmtINRShort(col.amount) : "—"} />
              </span>
              <span className="kpi-target">
                {col?.refunds ? `net of ${fmtINRShort(col.refunds)} refunds` : `last ${days} days`}
                {f.today?.collected != null && ` · today ${fmtINRShort(f.today.collected)}`}
              </span>
            </div>
            <div className={`kpi ${costCls}`}>
              <span className="kpi-label">
                Per enrolment
                {VERDICT_WORD[costCls] && <span className="kpi-verdict"> · {VERDICT_WORD[costCls]}</span>}
              </span>
              <span className={`kpi-delta ${cpeGood === null ? "zero" : cpeGood ? "" : "neg"}`}>
                {fmtDelta(cost?.delta_per_enrolment)}
              </span>
              <span className="kpi-value">
                <NumberRoll text={cost?.per_enrolment != null ? `₹${fmtINR(cost.per_enrolment)}` : "—"} />
              </span>
              <span className="kpi-target">
                {cost?.per_enrolment != null
                  ? `target ₹${fmtINR(cost.target)} · CPL ₹${fmtINR(cost.per_lead)}`
                  : "spend history not pulled for this window"}
              </span>
            </div>
          </div>

          <div className="funnel-foot">
            {batch && (
              <span title={batch.program ?? undefined}>
                {new Date(`${batch.starts}T00:00:00`).toLocaleDateString("en-IN", { day: "numeric", month: "short" })} batch{" "}
                <b>
                  {batch.seats_filled}
                  {batch.seat_target ? `/${batch.seat_target}` : ""}
                </b>{" "}
                seats · <b>{batch.days_left}</b> days
              </span>
            )}
            {untouched && untouched.count > 0 && (
              <span className={untouchedFlag?.level === "red" ? "bad" : untouchedFlag ? "warn" : ""}>
                <b>{untouched.count}</b> leads untouched {untouched.hours}h+
              </span>
            )}
            {f.calls && (
              <span>
                <b>{fmtINR(f.calls.total)}</b> calls
              </span>
            )}
          </div>
        </>
      )}
    </section>
  );
});

export default EnrolmentFunnel;
