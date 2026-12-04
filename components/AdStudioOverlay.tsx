"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { StudioAd, StudioBatch } from "@/lib/adStudio";
import "./ad-studio.css";

// ---------------------------------------------------------------------------
// Ad Studio: the live "create a new set of ads" surface. Asks the server for a
// batch, polls the manifest scripts/ad_studio.py writes, and fades each ad in
// the moment KIE hands it back. The Meta push is a separate, confirmed step
// and only ever creates PAUSED objects.
// ---------------------------------------------------------------------------

const POLL_MS = 1500;

function elapsed(from?: string, to?: string) {
  if (!from) return "";
  const s = Math.max(0, Math.round(((to ? Date.parse(to) : Date.now()) - Date.parse(from)) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

function Card({ ad, batchId, onZoom }: { ad: StudioAd; batchId: string; onZoom: (ad: StudioAd) => void }) {
  const ready = ad.status === "ready" && ad.image;
  return (
    <figure className={`as-card ${ad.status}`}>
      <div className="as-frame" onClick={() => ready && onZoom(ad)}>
        {ready ? (
          <img src={`/api/ad-studio/image?id=${batchId}&f=${ad.image}`} alt={ad.headline} />
        ) : ad.status === "failed" ? (
          <div className="as-fail">
            <b>Render failed</b>
            <span>{ad.error}</span>
          </div>
        ) : (
          <div className="as-shimmer">
            <span className="as-style">{ad.style_label}</span>
            <span className="as-wait">{ad.status === "rendering" ? `rendering ${elapsed(ad.started_at)}` : "queued"}</span>
          </div>
        )}
        <span className="as-chip">{ad.angle}</span>
        {ad.meta?.status === "in_meta" && <span className="as-meta-chip">In Meta ✓</span>}
        {ad.meta?.status === "pushing" && <span className="as-meta-chip pushing">Adding to Meta…</span>}
        {ad.meta?.status === "failed" && <span className="as-meta-chip failed" title={ad.meta.error}>Meta failed</span>}
      </div>
      <figcaption>
        <strong>{ad.headline}</strong>
        <p>{ad.primary_text}</p>
        {ready && ad.finished_at && (
          <small>
            {ad.style_label} · {ad.story ? "post + story" : "post only"} · rendered in {elapsed(ad.started_at, ad.finished_at)}
          </small>
        )}
      </figcaption>
    </figure>
  );
}

export default function AdStudioOverlay({ onClose, autostart = false }: { onClose: () => void; autostart?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [batch, setBatch] = useState<StudioBatch | null>(null);
  const [error, setError] = useState("");
  const [confirming, setConfirming] = useState(false);
  const [zoom, setZoom] = useState<StudioAd | null>(null);
  const [, tick] = useState(0);
  const started = useRef(false);
  const posting = useRef(false);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const load = useCallback(async (id?: string) => {
    const res = await fetch(`/api/ad-studio${id ? `?id=${id}` : ""}`, { cache: "no-store" });
    const j = await res.json();
    if (res.ok) setBatch(j.batch ?? null);
  }, []);

  const post = useCallback(async (body: Record<string, unknown>) => {
    if (posting.current) return; // double-click guard: one request in flight
    posting.current = true;
    setError("");
    try {
      const res = await fetch("/api/ad-studio", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const j = await res.json();
      if (!res.ok) setError(j.error || "Request failed");
      else setBatch(j.batch);
    } catch {
      setError("Could not reach ARGUS");
    } finally {
      posting.current = false;
    }
  }, []);

  const generate = useCallback(() => {
    setConfirming(false);
    void post({ action: "generate" });
  }, [post]);

  // first load: latest batch, or a fresh one when opened by voice
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (autostart) generate();
    else void load();
  }, [autostart, generate, load]);

  const running =
    !!batch &&
    (batch.status === "starting" || batch.status === "rendering" || batch.meta?.status === "running" ||
      batch.meta?.status === "preparing" || batch.ads.some((a) => a.meta?.status === "pushing"));

  useEffect(() => {
    if (!batch?.id || !running) return;
    const id = setInterval(() => {
      void load(batch.id);
      tick((n) => n + 1);
    }, POLL_MS);
    return () => clearInterval(id);
  }, [batch?.id, running, load]);

  const ads = batch?.ads ?? [];
  const ready = ads.filter((a) => a.status === "ready").length;
  const meta = batch?.meta ?? null;
  const inMeta = ads.filter((a) => a.meta?.status === "in_meta").length;
  const notInMeta = ads.filter((a) => a.status === "ready" && a.meta?.status !== "in_meta").length;
  const pushed = !!meta && !meta.plan_only && !!meta.adset_id && (meta.status === "done" || meta.status === "ready");
  // the manual push is only a fallback now: for anything the live lane didn't put in Meta
  const canPush = batch?.status === "ready" && notInMeta > 0 && !running;
  // step 1 of the push is a read-only plan; once it lands, ask for the real thing
  const planned = meta?.status === "planned" && meta.plan_only;
  useEffect(() => {
    if (planned) setConfirming(true);
  }, [planned]);

  return (
    <dialog ref={dialog} className="as-dialog" onClose={onClose} onCancel={onClose}>
      <div className="as-shell">
        <header className="as-head">
          <div>
            <span className="as-kicker">Publish · Meta Ads · Creatives · 4 Months</span>
            <h2>{batch?.offer || "4-Month Agentic AI Digital Marketing Program"}</h2>
          </div>
          <button className="as-x" aria-label="close" onClick={() => dialog.current?.close()}>
            ×
          </button>
        </header>

        <main className="as-grid" data-count={ads.length || 4}>
          {ads.length ? (
            ads.map((ad) => <Card key={ad.n} ad={ad} batchId={batch!.id} onZoom={setZoom} />)
          ) : (
            <div className="as-empty">
              {batch?.status === "starting" ? "Writing copy and art direction…" : "No ads yet. Create a set to begin."}
            </div>
          )}
        </main>

        <footer className="as-foot">
          {error && <span className="as-err">{error}</span>}
          {meta && (
            <span className={`as-meta ${meta.status}`}>
              <b>Meta</b> {meta.phase}
              {meta.error && ` · ${meta.error}`}
              {meta.reference && ` · cloned from ${meta.reference.adset_name ?? meta.reference.adset_id}`}
            </span>
          )}
          <span className="as-spacer" />
          {pushed && meta?.url && (
            <a className="as-btn primary" href={meta.url} target="_blank" rel="noreferrer">
              {inMeta ? `${inMeta} in ARGUS Creatives · ` : ""}Open in Ads Manager ↗
            </a>
          )}
          {confirming && planned ? (
            <span className="as-confirm">
              {meta?.phase?.replace(/^Would create/, "Create")}. Page, lead form and targeting copied from{" "}
              <b>{meta?.reference?.adset_name ?? meta?.reference?.adset_id}</b>. Nothing spends until you switch it on
              in Ads Manager.
              <button className="as-btn" onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <button
                className="as-btn primary"
                onClick={() => {
                  setConfirming(false);
                  void post({ action: "publish", id: batch!.id, confirm: "PAUSED" });
                }}
              >
                Create drafts
              </button>
            </span>
          ) : (
            <>
              <button className="as-btn" disabled={running} onClick={generate}>
                {batch ? "New set" : "Create a new set of ads"}
              </button>
              {canPush && (
                <button className="as-btn primary" onClick={() => void post({ action: "plan", id: batch!.id })}>
                  Push {notInMeta} to Meta as paused drafts
                </button>
              )}
            </>
          )}
        </footer>
      </div>

      {zoom && batch && (
        <div className="as-zoom" onClick={() => setZoom(null)}>
          <img src={`/api/ad-studio/image?id=${batch.id}&f=${zoom.image}`} alt={`${zoom.headline}, post size`} />
          {zoom.story && (
            <img className="as-zoom-story" src={`/api/ad-studio/image?id=${batch.id}&f=${zoom.story}`} alt={`${zoom.headline}, story size`} />
          )}
          <div className="as-zoom-copy">
            <strong>{zoom.headline}</strong>
            <p>{zoom.primary_text}</p>
            <span className="as-cta">{zoom.cta}</span>
          </div>
        </div>
      )}
    </dialog>
  );
}
