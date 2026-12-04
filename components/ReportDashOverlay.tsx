"use client";

import { useEffect, useRef, useState } from "react";
import type { Dash, DashKind, DashSeries, DashStat } from "@/lib/reportDash";
import "./social-command.css";
import "./report-dash.css";

// ---------------------------------------------------------------------------
// Live report dashboards (Report deck): SEO, Meta Ads · 4 Months, Google Ads.
// Same mission-control look as Social Command; data from /api/dash?kind=.
// Read-only: nothing here changes an ad, a budget or the site.
// ---------------------------------------------------------------------------

const REFRESH_MS = 60_000;
type Fmt = DashStat["format"];

function inr(v: number) {
  if (Math.abs(v) >= 1e7) return `₹${(v / 1e7).toFixed(2)} Cr`;
  if (Math.abs(v) >= 1e5) return `₹${(v / 1e5).toFixed(2)} L`;
  return `₹${Math.round(v).toLocaleString("en-IN")}`;
}
function num(v: number) {
  if (Math.abs(v) >= 1e7) return `${(v / 1e7).toFixed(2)} Cr`;
  if (Math.abs(v) >= 1e5) return `${(v / 1e5).toFixed(2)} L`;
  if (Math.abs(v) >= 1e4) return `${(v / 1e3).toFixed(1)}K`;
  return Math.round(v).toLocaleString("en-IN");
}
function fmt(v: number | null | undefined, f: Fmt) {
  if (v === null || v === undefined || !Number.isFinite(v)) return "—";
  if (f === "inr") return inr(v);
  if (f === "pct") return `${v.toFixed(v < 10 ? 1 : 0)}%`;
  if (f === "x") return `${v.toFixed(2)}x`;
  if (f === "pos") return v.toFixed(1);
  return num(v);
}

function useCountUp(target: number, ms = 1300) {
  const [v, setV] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return setV(target);
    const start = performance.now(), a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      setV(a + (target - a) * (1 - Math.pow(1 - k, 3)));
      if (k < 1) raf = requestAnimationFrame(step);
      else from.current = target;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

function Val({ v, f }: { v: number | null; f: Fmt }) {
  const c = useCountUp(v ?? 0);
  if (v === null || !Number.isFinite(v)) return <>—</>;
  return <>{fmt(f === "pos" || f === "pct" || f === "x" ? c : Math.round(c), f)}</>;
}

function Delta({ d, invert }: { d?: number | null; invert?: boolean }) {
  if (d === null || d === undefined || !Number.isFinite(d)) return null;
  const good = invert ? d < 0 : d >= 0;
  return <span className={`sc-delta ${good ? "up" : "down"}`}>{d >= 0 ? "▲" : "▼"} {Math.abs(Math.round(d * 100))}%</span>;
}

function Trend({ title, series }: { title: string; series: DashSeries[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const w = 1000, h = 220, pad = 8;
  const len = Math.max(...series.map((s) => s.points.length), 2);
  const x = (i: number) => pad + (i / (len - 1)) * (w - pad * 2);
  return (
    <section className="rd-trend">
      <header>
        <h3>{title}</h3>
        <div className="rd-legend">
          {series.map((s) => {
            const total = s.points.reduce((a, p) => a + p[1], 0);
            return (
              <span key={s.name}>
                <i style={{ background: s.color }} />
                {s.name}
                <b>{hover !== null ? num(s.points[hover]?.[1] ?? 0) : `${num(total)} total`}</b>
              </span>
            );
          })}
          {hover !== null && <span className="rd-when">{series[0].points[hover]?.[0]}</span>}
        </div>
      </header>
      <svg viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGSVGElement).getBoundingClientRect();
          setHover(Math.max(0, Math.min(len - 1, Math.round(((e.clientX - r.left) / r.width) * (len - 1)))));
        }}>
        {[0.25, 0.5, 0.75].map((g) => <line key={g} x1="0" x2={w} y1={h * g} y2={h * g} className="rd-grid" />)}
        {series.map((s, si) => {
          const max = Math.max(...s.points.map((p) => p[1]), 1);
          const y = (v: number) => h - 6 - (v / max) * (h - 24);
          const line = s.points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[1]).toFixed(1)}`).join(" ");
          return (
            <g key={s.name} style={{ ["--c" as string]: s.color, animationDelay: `${si * 0.3}s` }} className="rd-series">
              <defs>
                <linearGradient id={`rd-g${si}`} x1="0" x2="0" y1="0" y2="1">
                  <stop offset="0" stopColor={s.color} stopOpacity={si ? 0.12 : 0.35} />
                  <stop offset="1" stopColor={s.color} stopOpacity="0" />
                </linearGradient>
              </defs>
              <path d={`${line} L${x(s.points.length - 1)},${h} L${x(0)},${h} Z`} fill={`url(#rd-g${si})`} className="sc-area" />
              <path d={line} className="rd-line" pathLength={1} vectorEffect="non-scaling-stroke" />
            </g>
          );
        })}
        {hover !== null && <line x1={x(hover)} x2={x(hover)} y1="0" y2={h} className="rd-cursor" />}
      </svg>
    </section>
  );
}

function Stat({ s, i, big }: { s: DashStat; i: number; big?: boolean }) {
  return (
    <div className={`${big ? "sc-stat" : "rd-card"} ${s.tone ?? ""}`} style={{ animationDelay: `${i * 70}ms` }}>
      <small>{s.label}</small>
      <b><Val v={s.value} f={s.format} /></b>
      <span>
        <Delta d={s.delta} invert={s.invert} /> {s.sub}
      </span>
    </div>
  );
}

export default function ReportDashOverlay({ kind, onClose }: { kind: DashKind; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [d, setD] = useState<Dash | null>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch(`/api/dash?kind=${kind}`, { cache: "no-store" });
        const j = await res.json();
        if (!alive) return;
        if (!res.ok) setError(j.error || "Could not load this dashboard");
        else setD(j);
      } catch {
        if (alive) setError("Could not reach ARGUS");
      }
    };
    void load();
    const poll = setInterval(load, REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(poll);
    };
  }, [kind]);

  const ago = d?.asOf ? Math.round((Date.now() - Date.parse(d.asOf)) / 3_600_000) : null;

  return (
    <dialog ref={dialog} className={`sc-dialog rd-${kind}`} onClose={onClose} onCancel={onClose}>
      <div className="sc-shell">
        <div className="sc-aurora" aria-hidden />
        <header className="sc-head">
          <div>
            <span className="sc-kicker">{d?.kicker ?? "Report"}</span>
            <h2>
              {d?.title ?? "Loading…"} {d && <em>{d.accent}</em>}
            </h2>
            <span className="sc-sub">
              {d ? `${d.sub}${ago !== null ? ` · pulled ${ago < 1 ? "under an hour" : `${ago}h`} ago` : ""}` : ""}
            </span>
          </div>
          <div className="sc-head-r">
            {d && <span className={`sc-auto ${d.badge === "LIVE" ? "" : "warn"}`}><i />{d.badge}</span>}
            <button className="sc-x" aria-label="close" onClick={() => dialog.current?.close()}>×</button>
          </div>
        </header>

        {error && <div className="sc-err">{error}</div>}

        {d && (
          <main className="sc-body">
            <section className="sc-hero">
              {d.hero.map((s, i) => <Stat key={s.label} s={s} i={i} big />)}
            </section>

            {d.notes.length > 0 && (
              <section className="rd-notes">
                <h3>What ARGUS sees</h3>
                <ul>
                  {d.notes.map((n, i) => (
                    <li key={i} className={n.tone} style={{ animationDelay: `${200 + i * 90}ms` }}>{n.text}</li>
                  ))}
                </ul>
              </section>
            )}

            <section className="rd-flow">
              {d.flow.map((f, i) => {
                const prev = i ? d.flow[i - 1].value : null;
                const rate = f.rate !== false && prev && f.value !== null && f.format === d.flow[i - 1].format ? (f.value / prev) * 100 : null;
                return (
                  <div key={f.label} className="rd-step" style={{ animationDelay: `${i * 120}ms` }}>
                    {i > 0 && (
                      <span className="rd-arrow">
                        <i />
                        {rate !== null && rate <= 100 && <em>{rate < 1 ? rate.toFixed(2) : rate.toFixed(rate < 10 ? 1 : 0)}%</em>}
                      </span>
                    )}
                    <div className="rd-step-box">
                      <small>{f.label}</small>
                      <b><Val v={f.value} f={f.format} /></b>
                      <span>{f.detail}</span>
                    </div>
                  </div>
                );
              })}
            </section>

            <Trend title={d.trend.title} series={d.trend.series} />

            <section className="rd-cards">
              {d.cards.map((s, i) => <Stat key={s.label} s={s} i={i} />)}
            </section>

            <section className={`sc-cols rd-lists n${d.lists.length}`}>
              {d.lists.map((l) => (
                <div key={l.title} className="sc-col">
                  <h3>{l.title}</h3>
                  <ol className="rd-rows">
                    {l.rows.map((r, i) => {
                      const body = (
                        <>
                          <span className="rd-row-main">
                            <b>{r.name}</b>
                            <small>{r.sub}</small>
                            {r.bar > 0 && <span className="sc-bar"><i className={`rd-bar ${r.tone ?? ""}`} style={{ width: `${Math.max(3, r.bar * 100)}%` }} /></span>}
                          </span>
                          {r.value !== null && <span className="sc-post-v">{fmt(r.value, r.format)}</span>}
                        </>
                      );
                      return (
                        <li key={`${r.name}-${i}`} style={{ animationDelay: `${300 + i * 60}ms` }}>
                          {r.link ? <a href={r.link} target="_blank" rel="noreferrer">{body}</a> : <div>{body}</div>}
                        </li>
                      );
                    })}
                    {!l.rows.length && <li className="rd-empty">Nothing yet.</li>}
                  </ol>
                </div>
              ))}
            </section>
          </main>
        )}
      </div>
    </dialog>
  );
}
