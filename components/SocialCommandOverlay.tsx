"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import type { PlatformKey, SocialPlatform, SocialPost, SocialSnapshot } from "@/lib/socialCommand";
import "./social-command.css";

// ---------------------------------------------------------------------------
// Social Command (Publish deck): the whole organic pipeline on one screen —
// edited → written → scheduled → live → measured — with every platform's
// numbers and the agents that run it. Read-only: nothing here posts.
// ---------------------------------------------------------------------------

const REFRESH_MS = 60_000;
const MARK: Record<PlatformKey, string> = { youtube: "YT", instagram: "IG", facebook: "FB", linkedin: "in", threads: "@", rishi: "RJ" };

function fmt(n: number | null | undefined) {
  if (n === null || n === undefined) return "—";
  if (Math.abs(n) >= 1e7) return `${(n / 1e7).toFixed(2)} Cr`;
  if (Math.abs(n) >= 1e5) return `${(n / 1e5).toFixed(n >= 1e6 ? 1 : 2)} L`;
  if (Math.abs(n) >= 1e3) return `${(n / 1e3).toFixed(1)}K`;
  return String(Math.round(n));
}

function ago(iso: string | null) {
  if (!iso) return "never";
  const m = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 36) return `${h}h ago`;
  return `${Math.round(h / 24)} days ago`;
}

function clockIST(iso: string) {
  return new Date(iso).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });
}

function countdown(ms: number) {
  if (ms <= 0) return "00:00:00";
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const hh = String(Math.floor((s % 86400) / 3600)).padStart(2, "0");
  const mm = String(Math.floor((s % 3600) / 60)).padStart(2, "0");
  const ss = String(s % 60).padStart(2, "0");
  return d ? `${d}d ${hh}:${mm}:${ss}` : `${hh}:${mm}:${ss}`;
}

/** counts up to the value once, then follows it */
function useCountUp(target: number, ms = 1400) {
  const [v, setV] = useState(0);
  const from = useRef(0);
  useEffect(() => {
    const reduce = typeof window !== "undefined" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (reduce) return setV(target);
    const start = performance.now();
    const a = from.current;
    let raf = 0;
    const step = (t: number) => {
      const k = Math.min(1, (t - start) / ms);
      const e = 1 - Math.pow(1 - k, 3);
      setV(a + (target - a) * e);
      if (k < 1) raf = requestAnimationFrame(step);
      else from.current = target;
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [target, ms]);
  return v;
}

function Count({ value, format = fmt }: { value: number; format?: (n: number) => string }) {
  const v = useCountUp(value);
  return <>{format(v)}</>;
}

function Spark({ data, id, empty = "no daily series yet" }: { data: number[]; id: string; empty?: string }) {
  if (data.length < 2) return <div className="sc-spark empty">{empty}</div>;
  const w = 220, h = 46;
  const max = Math.max(...data, 1), min = Math.min(...data, 0);
  const pts = data.map((d, i) => [(i / (data.length - 1)) * w, h - 4 - ((d - min) / (max - min || 1)) * (h - 8)]);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
  return (
    <svg className="sc-spark" viewBox={`0 0 ${w} ${h}`} preserveAspectRatio="none" aria-hidden>
      <defs>
        <linearGradient id={`g-${id}`} x1="0" x2="0" y1="0" y2="1">
          <stop offset="0" stopColor="var(--pc)" stopOpacity=".45" />
          <stop offset="1" stopColor="var(--pc)" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d={`${line} L${w},${h} L0,${h} Z`} fill={`url(#g-${id})`} className="sc-area" />
      <path d={line} className="sc-line" pathLength={1} />
      <circle cx={pts[pts.length - 1][0]} cy={pts[pts.length - 1][1]} r="3" className="sc-tip" />
    </svg>
  );
}

function Delta({ now, prev }: { now: number | null; prev: number | null }) {
  if (now === null || prev === null || !prev) return null;
  const pct = Math.round(((now - prev) / prev) * 100);
  return <span className={`sc-delta ${pct >= 0 ? "up" : "down"}`}>{pct >= 0 ? "▲" : "▼"} {Math.abs(pct)}%</span>;
}

function PlatformCard({ p, i }: { p: SocialPlatform; i: number }) {
  const total = p.live + p.scheduled;
  return (
    <article className={`sc-plat ${p.key} ${p.state}`} style={{ animationDelay: `${120 + i * 70}ms` }}>
      <header>
        <span className="sc-mark">{MARK[p.key]}</span>
        <div>
          <b>{p.label}</b>
          <small>{p.handle}</small>
        </div>
        {p.state === "partial" && <span className="sc-flag">numbers off</span>}
        {p.state === "off" && <span className="sc-flag off">not connected</span>}
      </header>
      <div className="sc-big">
        {p.followers !== null ? <Count value={p.followers} /> : p.followersLabel ?? "—"}
        <span>{p.key === "youtube" ? "subscribers" : "followers"}</span>
      </div>
      {typeof p.gained === "number" && p.gained !== 0 && (
        <div className={`sc-gained ${p.gained > 0 ? "up" : "down"}`}>
          {p.gained > 0 ? "+" : ""}
          {p.gained.toLocaleString("en-IN")} {p.key === "instagram" ? "in 30 days" : "since tracking"}
        </div>
      )}
      <Spark data={p.spark} id={p.key} empty={p.key === "linkedin" ? "posting live · numbers need the API token" : undefined} />
      <div className="sc-row">
        <span>
          <b>{p.views !== null ? fmt(p.views) : p.engagement !== null && p.key === "rishi" ? fmt(p.engagement) : "—"}</b> {p.viewsLabel}
        </span>
        <Delta now={p.views} prev={p.prevViews} />
      </div>
      {total > 0 && (
        <div className="sc-slots" title={`${p.live} live, ${p.scheduled} scheduled`}>
          <i style={{ width: `${(p.live / total) * 100}%` }} />
          <span>
            {p.live} live · {p.scheduled} queued
          </span>
        </div>
      )}
      <p className="sc-note">{p.note}</p>
    </article>
  );
}

function Pipeline({ s }: { s: SocialSnapshot }) {
  const n = s.pipeline.length;
  const x = (i: number) => 70 + (i * 860) / (n - 1);
  const path = `M${x(0)},70 ${s.pipeline.map((_, i) => `L${x(i)},70`).join(" ")}`;
  return (
    <section className="sc-pipe" aria-label="The pipeline">
      <div className="sc-pipe-inner">
      <svg viewBox="0 0 1000 150" preserveAspectRatio="xMidYMid meet">
        <defs>
          <linearGradient id="sc-river" x1="0" x2="1">
            <stop offset="0" stopColor="#a78bfa" />
            <stop offset=".5" stopColor="#5ee6d0" />
            <stop offset="1" stopColor="#c8f560" />
          </linearGradient>
          <filter id="sc-glow"><feGaussianBlur stdDeviation="3" /></filter>
        </defs>
        <path id="sc-path" d={path} className="sc-river-base" />
        <path d={path} className="sc-river-flow" />
        {Array.from({ length: 9 }).map((_, k) => (
          <circle key={k} r={k % 3 ? 2.2 : 3.4} className="sc-particle" opacity="0">
            {/* hidden until its motion starts, or it sits at the SVG origin */}
            <set attributeName="opacity" to="1" begin={`${k * 0.55}s`} />
            <animateMotion dur={`${4.5 + (k % 3)}s`} begin={`${k * 0.55}s`} repeatCount="indefinite" rotate="auto">
              <mpath href="#sc-path" />
            </animateMotion>
          </circle>
        ))}
        {s.pipeline.map((st, i) => {
          const r = 30, c = 2 * Math.PI * r;
          const frac = st.total ? Math.min(1, st.count / st.total) : 0;
          return (
            <g key={st.key} transform={`translate(${x(i)},70)`} className="sc-node" style={{ animationDelay: `${i * 160}ms` }}>
              <circle r={r + 10} className="sc-node-halo" />
              <circle r={r} className="sc-node-bg" />
              <circle r={r} className="sc-node-ring" strokeDasharray={c} style={{ ["--off" as string]: `${c * (1 - frac)}`, ["--full" as string]: `${c}` }} transform="rotate(-90)" />
              <text y="6" className="sc-node-n">{st.count}</text>
            </g>
          );
        })}
      </svg>
      <div className="sc-pipe-labels">
        {s.pipeline.map((st, i) => (
          <div key={st.key} style={{ left: `${(x(i) / 1000) * 100}%` }}>
            <b>{st.label}</b>
            <small>{st.detail}</small>
          </div>
        ))}
      </div>
      </div>
    </section>
  );
}

function PostRow({ p, future }: { p: SocialPost; future?: boolean }) {
  const ms = Date.parse(p.when) - Date.now();
  const body = (
    <>
      <span className="sc-post-n">#{String(p.n).padStart(2, "0")}</span>
      <span className="sc-post-main">
        <b>{p.title}</b>
        <small>
          {future ? `in ${countdown(ms)} · ${clockIST(p.when)}` : `${ago(p.when)} · ${clockIST(p.when)}`}
        </small>
      </span>
      <span className="sc-dots">
        {p.platforms.map((k) => (
          <i key={k} className={k} title={k} />
        ))}
      </span>
      {!future && <span className="sc-post-v">{p.views !== null ? fmt(p.views) : "…"}</span>}
    </>
  );
  return (
    <li className={future ? "next" : "live"}>
      {p.link && !future ? (
        <a href={p.link} target="_blank" rel="noreferrer">{body}</a>
      ) : (
        <div>{body}</div>
      )}
    </li>
  );
}

export default function SocialCommandOverlay({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [s, setS] = useState<SocialSnapshot | null>(null);
  const [error, setError] = useState("");
  const [, tick] = useState(0);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await fetch("/api/social", { cache: "no-store" });
        const j = await res.json();
        if (!alive) return;
        if (!res.ok) setError(j.error || "Could not load social numbers");
        else setS(j);
      } catch {
        if (alive) setError("Could not reach ARGUS");
      }
    };
    void load();
    const poll = setInterval(load, REFRESH_MS);
    const clock = setInterval(() => tick((n) => n + 1), 1000);
    return () => {
      alive = false;
      clearInterval(poll);
      clearInterval(clock);
    };
  }, []);

  const next = s?.next[0] ?? null;
  const maxTop = useMemo(() => Math.max(1, ...(s?.top ?? []).map((t) => t.views)), [s]);

  return (
    <dialog ref={dialog} className="sc-dialog" onClose={onClose} onCancel={onClose}>
      <div className="sc-shell">
        <div className="sc-aurora" aria-hidden />
        <header className="sc-head">
          <div>
            <span className="sc-kicker">Publish · Social Command</span>
            <h2>
              Every post. Every platform. <em>On autopilot.</em>
            </h2>
            <span className="sc-sub">
              {s ? `Numbers pulled ${ago(s.pulledAt)}${s.stale ? " (stale)" : ""} · edits, captions, scheduling and tracking run by agents` : "Loading the pipeline…"}
            </span>
          </div>
          <div className="sc-head-r">
            <span className="sc-auto"><i />AUTOPILOT ON</span>
            <button className="sc-x" aria-label="close" onClick={() => dialog.current?.close()}>×</button>
          </div>
        </header>

        {error && <div className="sc-err">{error}</div>}

        {s && (
          <main className="sc-body">
            <section className="sc-hero">
              <div className="sc-stat">
                <small>Audience across platforms</small>
                <b><Count value={s.totals.audience} /></b>
                <span>{s.platforms.length} accounts</span>
              </div>
              <div className="sc-stat">
                <small>Views this week</small>
                <b><Count value={s.totals.weekViews} /></b>
                <span>YouTube + Instagram + Facebook + Threads</span>
              </div>
              <div className="sc-stat">
                <small>Posts gone live</small>
                <b><Count value={s.totals.live} format={(n) => String(Math.round(n))} /><em>/{s.totals.planned}</em></b>
                <span>{s.totals.slotsLive} of {s.totals.slotsTotal} platform slots out</span>
              </div>
              <div className="sc-stat hot">
                <small>Next drop</small>
                <b className="sc-mono">{next ? countdown(Date.parse(next.when) - Date.now()) : "—"}</b>
                <span>{next ? `#${String(next.n).padStart(2, "0")} ${next.title}` : "nothing queued"}</span>
              </div>
            </section>

            <Pipeline s={s} />

            <section className="sc-plats">
              {s.platforms.map((p, i) => (
                <PlatformCard key={p.key} p={p} i={i} />
              ))}
            </section>

            <section className="sc-cols">
              <div className="sc-col">
                <h3><i className="sc-live-dot" />Gone live</h3>
                <ul className="sc-feed">{s.live.map((p) => <PostRow key={p.n} p={p} />)}</ul>
              </div>
              <div className="sc-col">
                <h3>Up next</h3>
                <ul className="sc-feed">{s.next.map((p) => <PostRow key={p.n} p={p} future />)}</ul>
              </div>
              <div className="sc-col">
                <h3>Best this week</h3>
                <ol className="sc-top">
                  {s.top.map((t, i) => (
                    <li key={t.link} style={{ animationDelay: `${300 + i * 90}ms` }}>
                      <a href={t.link} target="_blank" rel="noreferrer">
                        <span className={`sc-mark sm ${t.platform}`}>{MARK[t.platform]}</span>
                        <span className="sc-top-main">
                          <b>{t.title}</b>
                          <span className="sc-bar"><i className={t.platform} style={{ width: `${(t.views / maxTop) * 100}%` }} /></span>
                        </span>
                        <span className="sc-post-v">{fmt(t.views)}</span>
                      </a>
                    </li>
                  ))}
                </ol>
              </div>
            </section>

            <section className="sc-agents">
              <h3>The agents running it</h3>
              <div className="sc-agent-grid">
                {s.agents.map((a, i) => (
                  <div key={a.name} className={`sc-agent ${a.state}`} style={{ animationDelay: `${i * 60}ms` }}>
                    <i />
                    <div>
                      <b>{a.name}</b>
                      <small>{a.does}</small>
                      <span>{a.state === "attention" ? a.detail : `${ago(a.last)} · ${a.detail}`}</span>
                    </div>
                  </div>
                ))}
              </div>
            </section>
          </main>
        )}
      </div>
    </dialog>
  );
}
