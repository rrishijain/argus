"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { EditJob, LibraryCollection, LibraryVideo } from "@/lib/videoLibrary";
import "./video-library.css";

// ---------------------------------------------------------------------------
// Edited Videos (Publish deck): every finished edit from the video-editing
// folder on one screen, to play and show people. "Edit a new video" uploads a
// raw clip into Auto_Edit/inbox/, runs the Auto Edit pipeline, and plays the
// result here the moment it lands. Nothing on this screen uploads or posts
// anywhere outside this Mac.
// ---------------------------------------------------------------------------

type Job = EditJob & { video_ids?: Record<string, string | null> };
const PAGE = 120;
const THEMES = ["auto", "lemon", "sun", "mint", "pink", "ember", "red", "cyan", "brunson"];

function ago(ms: number) {
  const d = Math.floor((Date.now() - ms) / 86_400_000);
  return d <= 0 ? "today" : d === 1 ? "yesterday" : d < 30 ? `${d} days ago` : new Date(ms).toLocaleDateString(undefined, { day: "numeric", month: "short" });
}

function pretty(name: string) {
  return name.replace(/_/g, " ").replace(/\s+/g, " ").trim();
}

function mb(n: number) {
  return n > 1e9 ? `${(n / 1e9).toFixed(1)} GB` : `${Math.round(n / 1e6)} MB`;
}

export default function VideoLibraryOverlay({ onClose }: { onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const player = useRef<HTMLVideoElement>(null);
  const [videos, setVideos] = useState<LibraryVideo[]>([]);
  const [collections, setCollections] = useState<LibraryCollection[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [filter, setFilter] = useState("all");
  const [query, setQuery] = useState("");
  const [limit, setLimit] = useState(PAGE);
  const [playing, setPlaying] = useState<LibraryVideo | null>(null);
  const [editing, setEditing] = useState(false);
  const [inbox, setInbox] = useState<{ name: string; size: number }[]>([]);
  const [job, setJob] = useState<Job | null>(null);
  const [error, setError] = useState("");
  const [upload, setUpload] = useState<{ name: string; pct: number } | null>(null);
  const [opts, setOpts] = useState({ post: true, title: "", theme: "auto", fit: false, music: true });
  const seenDone = useRef<string | null>(null);

  useEffect(() => {
    dialog.current?.showModal();
  }, []);

  const load = useCallback(async (fresh = false) => {
    try {
      const res = await fetch(`/api/video-library${fresh ? "?fresh=1" : ""}`, { cache: "no-store" });
      const j = await res.json();
      if (!res.ok) return setError(j.error || "Could not load the library");
      setVideos(j.videos);
      setCollections(j.collections);
      setInbox(j.inbox ?? []);
      setJob(j.job ?? null);
      if (j.job?.status === "done") seenDone.current = j.job.id; // an old finished job never auto-plays
    } catch {
      setError("Could not reach ARGUS");
    } finally {
      setLoaded(true);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // poll a running edit; when it lands, refresh the grid and play the 9:16 at once
  useEffect(() => {
    if (job?.status !== "running") return;
    const t = setInterval(async () => {
      try {
        const res = await fetch(`/api/video-library?job=${job.id}`, { cache: "no-store" });
        const j = await res.json();
        if (!res.ok || !j.job) return;
        setJob(j.job);
        setInbox(j.inbox ?? []);
        if (j.job.status === "done" && seenDone.current !== j.job.id) {
          seenDone.current = j.job.id;
          const res2 = await fetch("/api/video-library?fresh=1", { cache: "no-store" });
          const lib = await res2.json();
          setVideos(lib.videos);
          setCollections(lib.collections);
          const id = j.job.video_ids?.["9x16"];
          const v = (lib.videos as LibraryVideo[]).find((x) => x.id === id);
          if (v) {
            setEditing(false);
            setFilter("auto");
            setPlaying(v);
          }
        }
      } catch {
        /* next tick retries */
      }
    }, 1500);
    return () => clearInterval(t);
  }, [job?.status, job?.id]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return videos.filter(
      (v) => (filter === "all" || v.collection === filter) && (!q || `${v.name} ${v.folder}`.toLowerCase().includes(q))
    );
  }, [videos, filter, query]);

  const label = useMemo(() => Object.fromEntries(collections.map((c) => [c.key, c.label])), [collections]);
  const idx = playing ? shown.findIndex((v) => v.id === playing.id) : -1;
  const step = useCallback(
    (d: number) => {
      if (idx < 0 || !shown.length) return;
      setPlaying(shown[(idx + d + shown.length) % shown.length]);
    },
    [idx, shown]
  );

  useEffect(() => {
    if (!playing) return;
    const k = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === "INPUT") return;
      if (e.key === "ArrowRight") step(1);
      if (e.key === "ArrowLeft") step(-1);
      if (e.key === "f") void player.current?.requestFullscreen?.();
    };
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [playing, step]);

  const sendFile = useCallback(
    (file: File) => {
      setError("");
      setUpload({ name: file.name, pct: 0 });
      const xhr = new XMLHttpRequest(); // XHR for upload progress on multi-GB raw takes
      xhr.open("POST", `/api/video-library/upload?name=${encodeURIComponent(file.name)}`);
      xhr.upload.onprogress = (e) => e.lengthComputable && setUpload({ name: file.name, pct: Math.round((e.loaded / e.total) * 100) });
      xhr.onload = () => {
        setUpload(null);
        try {
          const j = JSON.parse(xhr.responseText);
          if (xhr.status >= 300) return setError(j.error || "Upload failed");
          setInbox(j.inbox ?? []);
          void startEdit(j.saved);
        } catch {
          setError("Upload failed");
        }
      };
      xhr.onerror = () => {
        setUpload(null);
        setError("Upload failed");
      };
      xhr.send(file);
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [opts]
  );

  const starting = useRef(false);
  const startEdit = async (name: string) => {
    if (starting.current) return; // one click, one edit
    starting.current = true;
    setError("");
    try {
      const res = await fetch("/api/video-library", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "edit", inbox: name, post: opts.post, title: opts.title || undefined,
          theme: opts.theme === "auto" ? undefined : opts.theme, frame: opts.fit ? "fit" : undefined, music: opts.music ? undefined : "none",
        }),
      });
      const j = await res.json();
      if (!res.ok) setError(j.error || "Could not start the edit");
      else setJob(j.job);
    } catch {
      setError("Could not reach ARGUS");
    } finally {
      starting.current = false;
    }
  };

  const running = job?.status === "running";

  return (
    <dialog
      ref={dialog}
      className="vl-dialog"
      onClose={onClose}
      onCancel={(e) => {
        if (playing || editing) {
          e.preventDefault(); // Esc steps back to the grid first
          setPlaying(null);
          setEditing(false);
        } else onClose();
      }}
    >
      <div className="vl-shell">
        <header className="vl-head">
          <div>
            <span className="vl-kicker">Publish · Edited Videos</span>
            <h2>Digital Scholar video library</h2>
            <span className="vl-sub">
              {loaded ? `${videos.length} finished edits · ${collections.length} collections` : "Gathering the edits…"}
              {running && <b className="vl-live"> · editing {job!.source}: {job!.phase}</b>}
            </span>
          </div>
          <div className="vl-tools">
            <input className="vl-search" placeholder="Search videos" value={query} onChange={(e) => { setQuery(e.target.value); setLimit(PAGE); }} />
            <button
              className="vl-btn primary"
              onClick={() => {
                if (!editing) void load(); // pick up clips dropped into Auto_Edit/inbox since the screen opened
                setEditing((v) => !v);
              }}
            >
              {running ? "Editing…" : "Edit a new video"}
            </button>
            <button className="vl-x" aria-label="close" onClick={() => dialog.current?.close()}>×</button>
          </div>
        </header>

        <nav className="vl-chips">
          <button className={filter === "all" ? "on" : ""} onClick={() => { setFilter("all"); setLimit(PAGE); }}>
            All <span>{videos.length}</span>
          </button>
          {collections.map((c) => (
            <button key={c.key} className={filter === c.key ? "on" : ""} onClick={() => { setFilter(c.key); setLimit(PAGE); }}>
              {c.label} <span>{c.count}</span>
            </button>
          ))}
        </nav>

        {error && <div className="vl-err">{error}</div>}

        {editing && (
          <section
            className="vl-edit"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const f = e.dataTransfer.files?.[0];
              if (f && !running) sendFile(f);
            }}
          >
            <div className="vl-drop">
              <strong>{upload ? `Uploading ${upload.name} · ${upload.pct}%` : running ? `Editing ${job!.source}` : "Drop a raw video here"}</strong>
              <span>
                {running
                  ? job!.phase
                  : "Talking head, class clip or screen recording. Silences cut, captions, title card, music bed at -14 LUFS, 9:16 (+ 4:5). It plays here when done."}
              </span>
              {!running && !upload && (
                <label className="vl-btn">
                  Choose a file
                  <input type="file" accept="video/*" hidden onChange={(e) => e.target.files?.[0] && sendFile(e.target.files[0])} />
                </label>
              )}
              {job?.status === "failed" && <em className="vl-fail">Last edit failed: {job.error?.split("\n")[0]}</em>}
            </div>
            <div className="vl-opts">
              <label><input type="checkbox" checked={opts.post} onChange={(e) => setOpts({ ...opts, post: e.target.checked })} /> also 4:5 post size</label>
              <label><input type="checkbox" checked={opts.fit} onChange={(e) => setOpts({ ...opts, fit: e.target.checked })} /> screen recording (show whole frame)</label>
              <label><input type="checkbox" checked={opts.music} onChange={(e) => setOpts({ ...opts, music: e.target.checked })} /> music bed</label>
              <label>
                colour
                <select value={opts.theme} onChange={(e) => setOpts({ ...opts, theme: e.target.value })}>
                  {THEMES.map((t) => <option key={t}>{t}</option>)}
                </select>
              </label>
              <input className="vl-search" placeholder="Title card (optional, Claude suggests one)" value={opts.title} onChange={(e) => setOpts({ ...opts, title: e.target.value })} />
              {inbox.length > 0 && !running && (
                <div className="vl-inbox">
                  <span>Waiting in Auto_Edit/inbox:</span>
                  {inbox.map((f) => (
                    <button key={f.name} className="vl-btn" onClick={() => void startEdit(f.name)}>
                      Edit {f.name} <small>{mb(f.size)}</small>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </section>
        )}

        <main className="vl-grid">
          {shown.slice(0, limit).map((v) => (
            <button key={v.id} className={`vl-tile ${v.shape}`} onClick={() => setPlaying(v)} title={v.folder ? `${v.folder}/${v.name}` : v.name}>
              <span className="vl-thumb">
                <img loading="lazy" src={`/api/video-library/thumb?id=${v.id}`} alt="" onError={(e) => ((e.target as HTMLImageElement).style.visibility = "hidden")} />
                <span className="vl-play">▶</span>
              </span>
              <span className="vl-name">{pretty(v.name)}</span>
              <span className="vl-meta">{label[v.collection]} · {ago(v.mtime)}</span>
            </button>
          ))}
          {loaded && !shown.length && <div className="vl-empty">No videos match.</div>}
          {shown.length > limit && (
            <button className="vl-btn vl-more" onClick={() => setLimit((n) => n + PAGE)}>
              Show more ({shown.length - limit} left)
            </button>
          )}
        </main>
      </div>

      {playing && (
        <div className="vl-stage" onClick={(e) => e.target === e.currentTarget && setPlaying(null)}>
          <button className="vl-nav prev" aria-label="previous" onClick={() => step(-1)}>‹</button>
          <figure>
            <video ref={player} key={playing.id} className={playing.shape} src={`/api/video-library/stream?id=${playing.id}`} controls autoPlay playsInline />
            <figcaption>
              <strong>{pretty(playing.name)}</strong>
              <span>
                {label[playing.collection]} · {ago(playing.mtime)} · {mb(playing.size)}
                {idx >= 0 && ` · ${idx + 1} of ${shown.length}`}
              </span>
              <span className="vl-stage-tools">
                <button className="vl-btn" onClick={() => void player.current?.requestFullscreen?.()}>Full screen (F)</button>
                <button className="vl-btn" onClick={() => setPlaying(null)}>Back to all (Esc)</button>
              </span>
            </figcaption>
          </figure>
          <button className="vl-nav next" aria-label="next" onClick={() => step(1)}>›</button>
        </div>
      )}
    </dialog>
  );
}
