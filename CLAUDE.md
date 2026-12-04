# ARGUS (formerly ARGUS) — Claude Code instructions

## Onboarding trigger

**If `.argus-config.json` does NOT exist in the repo root**: this is a fresh
clone that has not been personalized. Before doing anything else:

1. **Install dependencies if needed.** If `node_modules/` is missing, run
   `npm install` (Node.js + the logged-in `claude` CLI are assumed present).
   This is a fresh-from-zip clone — the deps are never bundled.
2. Read `ONBOARD.md` and run the onboarding interview it describes — it walks
   the user through pointing the console at their vault, naming their metrics,
   picking voice options, and wiring the runner, then writes
   `.argus-config.json` to mark onboarding complete.

Do the install proactively without making the user ask — "set this up for me"
or simply opening Claude here should be enough. Do not skip onboarding even
for small asks; an unpersonalized clone half-works in confusing ways.

**If `.argus-config.json` exists**: onboarding is done. Treat its contents
as the user's choices and help with whatever they ask.

## Platform rule

Detect the user's OS and adapt every command, path, and launcher to it
without asking — .vbs launchers are Windows; Mac/Linux use the direct
commands (nohup/launchd/systemd). Voice on machines without an NVIDIA GPU
runs CPU mode (plain `onnxruntime`): slower, fully functional.

## "Spin up ARGUS" — the start-everything playbook

When the user asks to start/spin up/boot ARGUS (any phrasing), do this, in
order, skipping anything already running:

1. Voice server: probe `http://127.0.0.1:3108/health`. Down → launch
   `voice-server\start-voice-server.vbs` (Windows) or
   `voice-server/.venv/bin/python voice-server/server.py` detached. If the
   venv doesn't exist, say voice isn't set up yet (README has the section)
   and continue — the console runs fine silent.
2. Runner: check the heartbeat file `<vault>/system/runner-status.json`
   (stale > 2 min = down). Down → launch `runner\start-runner.vbs` or
   `node runner/runner.js` detached.
3. Console: probe `http://localhost:3107`. Down → launch `start-console.vbs`
   (Windows) or `npx next build && npx next start -p 3107` detached.
   IMPORTANT: launch DETACHED (the .vbs files, or Start-Process /nohup) —
   a plain background shell command dies when this Claude session closes.
4. Tell the user: open `http://localhost:3107`, hold Space to talk. Remind
   them the first audio needs one click/keypress in the tab (browser
   autoplay policy).

If the user asks to make any of this automatic at login: Windows → put
shortcuts to the three .vbs files in `shell:startup` (open with
`explorer shell:startup`); Mac → launchd plists; Linux → systemd user
units. Do the wiring for them when asked.

## Project facts

- Next.js 15 console on **:3107** (`npx next dev -p 3107`), Python voice-server
  on **:3108** (Kokoro TTS + faster-whisper STT), Node runner daemon in
  `runner/` that executes skills via headless `claude -p`.
- All state lives as plain files under the vault (`VAULT_ROOT`, defaults to
  `starter-vault/`). No database. The architecture one-pager is
  `docs/architecture.html`; the README has the short version.
- Quality gates: `npm test` (router sweep, no API spend) and
  `npx tsc --noEmit`. Run both after touching `lib/`.
- `.claude/` follows the canonical Claude Code layout — `settings.json`
  (shared, committed), `settings.local.json` (yours, gitignored), and
  `skills/` `agents/` `commands/` `hooks/`. `CLAUDE.md` stays at the repo
  root. See `.claude/README.md`. The 22 skills ARGUS dispatches are
  PERSONAL skills in `~/.claude/skills/`, deliberately not project skills:
  the runner spawns `claude -p` with `cwd` = other agent projects
  (`SKILL_CWD`), where a project skill in this repo would not resolve.

## "HUD" is now "console" (renamed 2026-09-03)

- The wall used to be called the HUD. Everything visible is now "console":
  `components/Console.tsx`, `.console-left/-right/-center/-top/-bottom`,
  `start-console.vbs`, package `argus-console`.
- Env vars are `CONSOLE_TZ` / `CONSOLE_USER_NAME` / `CONSOLE_PUBLIC_URL` /
  `CONSOLE_VAULT_ROOT` / `CONSOLE_RUN_ID`. **The `HUD_*` spellings are still
  read as a fallback** (`lib/config.ts consoleEnv()`, runner `env()` chains)
  because live `~/.claude/.env` files still say `HUD_TZ`. Do not drop the
  fallback until those are migrated.
- `runner/runner.js` passes BOTH spellings into every child env: the skills
  under `~/.claude/skills/` and the agent projects still read `HUD_TZ`
  (metrics-pull `_common.py`), `HUD_PUBLIC_URL` (report-deck `build_deck.py`)
  and `HUD_VAULT_ROOT` (`publish_instagram.mjs`). Renaming there is a
  separate job in those repos.

## ARGUS marketing layer (added 2026-08-21)

- Single source of truth for numbers: `~/.claude/skills/metrics-pull/scripts/marketing_context.py`
  → `<vault>/system/metrics/marketing-latest.json` (console) and `context/<scope>-<range>d.json`
  (perf-report, report-deck). Verdicts/pacing are computed THERE, never in TS.
- Daily history CSVs under `system/metrics/history/` (90-day upsert) feed 30/90-day decks.
- Python for skills is **`/usr/bin/python3`** (3.9 — has python-pptx/jinja2). `~/.local/bin/python3` does not.
- Publishing skills (`ds-blog-publish`, `news-carousel`) run with `cwd` = the agent project
  (`SKILL_CWD` in runner.js), opus, daily caps from `system/publish-ledger.json`. Setup + token
  checklist: `docs/marketing-setup.md`.
- `news-carousel` is the ONE carousel agent (`rrishijainxCarousel-Final` → **@rrishijain**). The DS
  carousel agent was unwired on 2026-08-21; its project still sits on disk, unused. The publisher
  refuses to post unless the token's own handle matches `IG_EXPECTED_USERNAME` — if a run exits 3,
  fix the token, never the guard.
- **Images for both publishers come from KIE** (`https://api.kie.ai`, job flow
  createTask -> recordInfo -> download). Default model is **`nano-banana-2`**
  (8 credits, ~60-90s): the cheaper `google/nano-banana` at 4 credits stutters on
  long strings — it duplicated words on 7 of 8 slides of the firefly deck and
  hallucinated a fourth header token. Its request schema differs
  (`aspect_ratio`/`image_input`/`resolution` vs `image_size`/`image_urls`), so
  both scripts build the request through one model-aware function. One key,
  canonically `KIE_API_KEY`, in argus/.env AND each agent project's own .env —
  the agents load their own, so all three must carry it. Balance:
  `node scripts/generate_slides.mjs --credits` (carousel) or
  `python3 scripts/kie_image.py --credits` (ds-seo-agent).
  Carousel renders via `scripts/generate_slides.mjs`; portrait slides route to
  `google/nano-banana-edit` with his reference frames hosted on WP (cached in
  `assets/portrait-refs/.hosted.json`). Gemini stays as fallback in both —
  set `CAROUSEL_RENDERER=gemini` so verify_slides re-rolls on the same engine.
  Never put hex codes in an image prompt; models render them as literal text.
- Never test publishing with a live intent — say "as a draft" / pass `args.dry_run: true`.

## AI Shorts on the newsdesk (added 2026-09-04)

- The AI Newsdesk panel leads with a swipeable last-24h story deck (image +
  headline + summary): `lib/newsShorts.ts` → `/api/ainews-shorts` →
  `ShortsDeck` in `components/panels/AiNews.tsx`. The free RSS headline list
  (`lib/ainews.ts`) still renders below it and IS the fallback when Tavily
  is unconfigured or down.
- The Tavily key lives in **argus/.env as `tavily`** (lowercase, same
  convention as `eleven_labs_*`); `TAVILY_API_KEY` also works. Free tier =
  1,000 credits/month and one refresh costs 4 (one basic search per query
  bucket), so the 4h TTL + the disk cache at
  `<vault>/system/ainews-shorts.json` are load-bearing — don't shorten the
  TTL or add query buckets without redoing that budget. og:image scraping is
  free and best-effort; a card without an image renders the source monogram.

## Competitor intel + bulk creatives (added 2026-08-31)

- `competitor-intel` (Publish deck; voice "competitor report on <brand>") → cwd =
  the competitor-xray project at `~/Desktop/Ai Resources - Most Important/Ai Agents/Zip Files/competitor-xray`
  (override `COMPETITOR_XRAY_DIR`). Its /xray pipeline needs APIFY_TOKEN +
  FIRECRAWL_API_KEY (env → ./.env → ~/.competitor-xray/.env) — NOT configured yet,
  so runs take PATH B (Apify/Semrush connectors + public builtwith/similarweb pages)
  until those keys exist. No-brand runs pick from `<vault>/ops/competitors.md`
  (seeded with upGrad). Report: `<vault>/inbox/reports/competitors/`.
- `bulk-creatives` (Publish deck; voice "make 10 ads for <offer>") → cwd =
  `ads-generator-kit` (override `ADS_KIT_DIR`). Writes `briefs/ads/<slug>.yaml`,
  renders via `python3 tools/build_ads.py` (Gemini key in the kit's own .env),
  args {topic, count 1-30 (default 6), dry_run = copy only, no images}. Picks one
  render skill per batch (sophisticated / coursib / best-performing / isaac);
  Vels MBA copy is governed by the kit's VelsMBS/anti-vels.md. Top 3 PNGs are
  copied to `<vault>/inbox/reports/creatives/`.
- Both are in DEDUPE_SKILLS (they spend real API credits — no double-fires).

## Creative Intelligence (added 2026-09-05)

- Keep this inside the original console: Command Deck → Creative Intel opens
  `components/CreativeIntelligenceOverlay.tsx`. Do not replace the console with
  a separate SaaS dashboard.
- Meta reads, creative observations and marketing evidence live in
  `scripts/creative_intelligence.py`; Gemini observes media, Python computes
  comparisons and fatigue. State is in `<vault>/system/creative-intelligence/`.
- ARGUS `.env` supplies `GEMINI_API_KEY`; never expose it to the client or
  prompts. Analysis is requested in bounded batches and cached.
- Saved briefs enter Bulk Creatives through `creative_brief_id`, resolved by
  `runner/creative-brief.js`. The UI handoff is draft-only, with duplicate
  submission protection. Do not test by submitting a live workflow.
- Run `npm run test:creatives` as well as the existing gates. Workflow,
  limitations and configuration: `docs/creative-intelligence.md`.

## Ad Studio (added 2026-12-04)

- "Create a new set of ads" (and "open ad studio") opens `components/AdStudioOverlay.tsx`
  via `adStudioIntent()` in lib/router.ts, which runs BEFORE every engine and before the
  bulk-creatives regex ("make 10 ads for X" still dispatches bulk-creatives). It is a UI
  action (`deliverable: "app:ad-studio"`, `reveal: "open"`), not a queued skill, so it is
  NOT in ALLOWED_SKILLS / buildPrompt / DECK_GROUPS / SKILL_ALIASES.
- `scripts/ad_studio.py` renders with KIE nano-banana-2 and pushes to Meta. Every Meta object
  is PAUSED; page, lead form and targeting are cloned from a DS4M ad set, never guessed.
  Ad copy comes only from `<vault>/system/ad-studio/brand.json`. Keys stay in Python.
- Never test the push live from a dev copy. Use `AD_STUDIO_MOCK=1` or `--plan`.
  Docs: `docs/ad-studio.md`. Tests: `npm run test:studio`.

- The Publish deck button is **"Meta Ads · Creatives · 4 Months"** (same studio). Its target account,
  reference-ad-set name fragments and campaign prefix live in brand.json (`meta_account`
  act_381390356801519 = the Chennai DS4M account, R10 "Chennai only"; `reference_names`; `campaign_prefix`).
  `rank_adsets()` picks the ad set to clone; the push adds a ₹1,000/day PAUSED ad set inside its ABO
  campaign (never a CBO, per the loop's R14). Renders: nano-banana-pro + Rishi's headshot, post + story. "Push to Meta" runs the read-only plan first and shows the reference
  before the confirm.

## Edited Videos (added 2026-12-04)

- Publish deck → **Edited Videos** (voice: "show me the edited videos", "open the video library", "edit this video")
  opens `components/VideoLibraryOverlay.tsx`: every finished edit in the video-editing folder (`VIDEO_EDIT_DIR`, default
  `~/Desktop/DS Company Details/Video Editing - Digital Scholar`), grouped by workstream, playable, ←/→ to step, F for full screen.
  A UI action (`deliverable: "app:video-library"`, `videoLibraryIntent()` in lib/router.ts runs right after the Ad Studio intent),
  NOT a queued skill: it is not in ALLOWED_SKILLS / buildPrompt / DECK_GROUPS / SKILL_ALIASES.
- `lib/videoLibrary.ts` lists the curated folders in `COLLECTIONS` (review drafts, older versions, carousel clips and raw footage
  stay out). Videos stream from the folder by id (range requests); only ids the listing produced resolve to a file. Thumbnails and
  Auto Edit job status live in `<vault>/system/video-library/`.
- "Edit a new video" streams the upload into `Auto_Edit/inbox/` and runs that folder's Auto Edit pipeline
  (`pipeline/tools/autoedit/autoedit.py --status <job.json> --no-open`; its HANDOFF section 50). The result plays on the screen
  when it lands. Local only: nothing on this screen uploads or posts anywhere. One edit at a time.

- **ARGUS Creatives** (Rishi, 4 Dec 2026): one standing PAUSED campaign in act_381390356801519
  (id cached in `<vault>/system/ad-studio/meta-campaign.json`; `--task prepare-campaign` recreates it).
  On generate, `MetaLane` copies the reference Chennai ad set into it (`/copies`, PAUSED) WHILE the images
  render, and pushes each ad the moment its post + story exist, so cards flip to "In Meta ✓" in seconds.
  `auto_push_to_meta: false` in brand.json turns this off; the Push button is only a fallback for leftovers.

## Social Command (added 2026-12-04)

- Publish deck → **Social Command** (voice: "open social command", "show me the social media dashboard",
  "how is social doing") opens `components/SocialCommandOverlay.tsx`. UI action (`deliverable: "app:social"`,
  `socialIntent()` in lib/router.ts, after the video-library intent), NOT a queued skill.
- READ-ONLY. `lib/socialCommand.ts` reads files the video-editing folder's own pipeline writes (`VE_DIR`):
  `social_publishing/dashboard/latest.json` + `history.json` (its `pipeline/tools/dashboard/collect.py`),
  `Social_Media_Content/_publishing/yt/status.json` + `names.py` (posting plan), plus the vault's
  `ig-latest.json` (@rrishijain) and `publish-ledger.json`. A scheduled slot whose time has passed counts as
  live. Fix numbers in those sources, never in TS. LinkedIn numbers need a LinkedIn API token (collect.py's
  `DS_LI_` keys); until then the card shows posting counts only. The LinkedIn AI-news agent is
  `~/Desktop/SocialMediaAgent_Batch80` (`LINKEDIN_AGENT_DIR`); no `data/state.json` = not connected.

## Report deck = live dashboards (added 2026-12-04)

- The Report group holds four dashboard buttons, not skills: **Social Command, SEO + AEO, Meta Ads · 4 Months,
  Google Ads** (`REPORT_DASHES` in CommandDeck.tsx). Perf Report, Weekly Deck, AI Intel and Creative Intel were
  taken off the deck at Rishi's request; their skills stay in ALLOWED_SKILLS for voice and schedules. Don't put them back.
- SEO / Meta 4M / Google: `components/ReportDashOverlay.tsx` ← `/api/dash?kind=` ← `lib/reportDash.ts`, read-only over
  the history CSVs, marketing-latest, zoho-latest, publish-ledger and `<vault>/system/seo/audit-latest.json` (the key
  numbers of the last SEO audit, used while Search Console is not connected; update it after each audit). Voice:
  "open the google ads / seo / meta ads 4 month dashboard" (`dashIntent()`, "dashboard"/"screen" phrasing only, so
  "seo audit" and "perf report" still reach their skills).

## Voice speaks once, only when asked (2026-12-04)

- Single speaker = a Web Lock (`argus-voice-lead`, lib/voiceClient.ts). Touching a tab steals it; other tabs wait in
  line and take over when it closes. The localStorage heartbeat is only the fallback for browsers without
  `navigator.locks` (it failed when the lead tab was in the background: throttled timers made it look dead).
- `kind: "ambient"` speech is dropped: run completions, celebrations and "while you were out" show on screen only.
  Answers to voice asks (incl. finished voice-ask runs) are the only speech. The same line within 20 s is said
  once across tabs (`argus.voice.said`).
- Pre-made answers: `lib/quickAnswers.ts` answers owner questions (leads, serious leads, cost per serious lead, fees,
  "how are we doing", next post, social, 4-month ads, Google Ads) from the latest files, in `route()` before the
  engines. `lib/tts.ts` caches rendered audio by text and `prewarm()`s those answers (triggered by the /api/speak
  probe, at most every 10 min), so they start playing almost at once. Commands ("make/run/open …") never match.

## NOCTURNE theme (added 2026-12-04)

- `app/theme-nocturne.css`, imported after globals.css in app/layout.tsx, re-themes the console
  dark (lime/aqua/violet, glass panels, aurora + sparks). Remove that import to get DAYBREAK back.
- The rotating panel edge is `--nx-ang`, animated on the COLUMN containers and inherited — never
  animate a `.boot-stagger` panel itself. Panel edges are layered backgrounds, not pseudo-elements
  (`::before`/`::after` belong to voice-hot/quest-flash).
- When driving the console in a browser for checks, click by element ref only: a screen-position
  click once landed on News Carousel and queued a real Instagram publish.

## Owner's view + Zoho (added 2026-12-04)

- The bottom strip (`components/panels/Pacing.tsx`) is "Your business this week": a plain verdict
  line + six tiles (leads today, leads this week, serious leads, cost per serious lead, fees this
  week, fees this month) + the ad budget in words. Rishi found ROAS/contribution/pace jargon hard to
  act on; keep it plain.
- Data: `scripts/zoho_context.py` → `<vault>/system/metrics/zoho-latest.json` (counts and totals
  ONLY, never names/phones), via the Sales Team's Zoho API client (`ZOHO_DSAPI_DIR`). It runs at the
  end of metrics-pull's `run_all.sh`. "Serious" = the sales team's interested statuses. Spend for the
  cost tiles = the 4-Month Meta account (`ZOHO_SPEND_META_ACCOUNTS`, default 381390356801519) +
  Google Ads; the 30-Day course account is excluded (its buyers are not Zoho leads).
- The clock/date and the Pull/Day deck groups were removed at Rishi's request. Don't reintroduce them.
- Voice: ONE spoken reply per question. Only the lead tab dispatches wake transcripts,
  `voiceDispatch.ts` drops the same sentence within 10 s, and a queued ask's "working on it" ack is
  logged, not spoken (the finished result is announced).

## Enrolment Funnel (added 2026-12-04)

- `scripts/funnel_context.py` reads `<vault>/system/funnel/*.csv` + spend history and writes
  `system/metrics/funnel-latest.json`; the EnrolmentFunnel panel only renders it. Schema:
  `docs/enrolment-funnel.md`. Tests: `npm run test:funnel`.

## Voice tone + stop (added 2026-08-31)

- Persona is "sharp friend", not butler. It lives in THREE places that must stay
  in the same register: `AUTONOMOUS_PREFIX` (runner.js), the Voice line in
  `routerSystem()` and the `smalltalk()` replies (lib/router.ts).
- Stop speech: the ■ Stop Voice button (bottom-left, next to Transcript) and Esc
  both call `voice.stopAll()` — stop() locally plus a localStorage broadcast
  (`argus.voice.stop`) that silences EVERY tab, covering overlap from a tab that
  lost the speech lead mid-utterance.

## Engagement layer (added 2026-08-31)

- `lib/engagement.ts` computes streaks/quests/momentum/records from files the
  vault already writes (runs, publish-ledger, daily-note frontmatter + Daily
  Drivers, meta-daily.csv) — console-domain math in TS. Marketing verdicts STAY in
  `marketing_context.py`; engagement never judges a marketing number against a
  target. Bests persist in `system/engagement-records.json` (written only by
  the Next server, on improvement; first sight of a measure seeds silently —
  delete the file to re-seed without celebrations).
- Celebrations: `lib/celebrate.ts` is a PURE diff of consecutive same-day
  engagement snapshots; console primes the first snapshot and re-primes across
  midnight (runsPrimedRef pattern) so reloads/rollovers never fire. Tier
  minor = panel shimmer + chime; major/record also flare the WireCore bundle
  via the `celebrate` prop (seq+tier impulse) and speak ONE ambient line.
- Rishi rejected "momentum" and "quests" as UI concepts (2026-08-31): the
  engine still computes them (celebration diffs use quests), but NOTHING on
  the wall may display an invented composite score or the word "quests".
  Visible gamification stays concrete: streak dots + 🔥 count (TopBar),
  publish caps on Shipped, records/near-miss line.
- The Directives panel (Top-3 + Daily Drivers checkboxes) was REMOVED from
  the wall on 2026-09-04 at Rishi's request — do not reintroduce it. The
  daily note, `/api/daily`, and the engagement math behind it all still
  exist; only the panel is gone. The left column now runs AI Newsdesk
  (with the AI Shorts deck) → Signals → Paid Media → Search → Schedule.
- Chimes (`lib/sound.ts`) are oscillator-only, drop (never queue) before the
  first user gesture, respect the voice lead lock, mute via `M` / ♪ button
  (`argus.sound.muted`). Demo keys: `6` major, `7` record celebration.

## Centerpiece: Horizon city (updated 2026-09-05)

Rishi requested a dreamy, modern 3D opening into a city, replacing the orb.
Keep the existing main console and its workflows. The pasted music/video hero
was a visual reference only; do not turn ARGUS into a SaaS layout or add its
scroll locking, audio autoplay or unrelated player controls.

- `components/ui/CityCore.tsx` is the active centre. `cityScene.ts` creates a
  procedural Three.js city, sky, canal reflections, terraces and glass towers.
  `city-core.css` supplies the ivory arch, opening shutters and responsive fit.
- The centre shares grid row 2 with the panels. Its footer stays above the
  pacing card even when the card grows. On mobile it follows the top bar.
- Golden/Blue Hour change scene lighting. Pause freezes motion, and Replay
  repeats the opening. Respect reduced motion and pause rendering offscreen
  or in background tabs. Keep the inline still visible without WebGL.
- The centre still accepts `CoreProps`: existing channel values and the
  contribution readout come from `lib/strands.ts`; voice/runner state and
  celebrations affect lighting. Do not calculate marketing verdicts here.
- A calm scene is not a claim that data is fresh. Stale labels, source errors
  and the negative contribution remain visible in the existing data panels.
- `WireCore.tsx` and `ui/3d-orb.tsx` are retained legacy implementations; neither
  is mounted on the main console. Their old reactor styling is no longer the
  design direction for this centre.

## Load-bearing couplings (break one and voice quietly misroutes)

- `ALLOWED_SKILLS` in `lib/skills.ts` ⟷ `buildPrompt()` cases in
  `runner/runner.js` ⟷ `DECK_GROUPS` in `components/panels/CommandDeck.tsx`
  ⟷ `SKILL_ALIASES` in `lib/router.ts` — all four must agree (deck buttons
  grey out automatically for skills the API doesn't accept).
- Offer wording in `briefingOffer()` (lib/router.ts) ⟷ `OFFER_SKILLS` keys
  ⟷ the regex in `pendingOffer()` — the spoken offer is parsed back out of
  conversation memory verbatim when the user answers "yes".
- `CONSOLE_TZ` (lib/config.ts) ⟷ the runner's `CONSOLE_TZ` — both default
  America/Chicago; change them TOGETHER or "today" splits across two dates.
- `.boot-stagger` CSS sections must never receive a second `animation` —
  it cancels `boot-in ... forwards` and blanks the panel. Overlays animate on
  pseudo-elements instead: `.voice-hot` owns `::before`, `.quest-flash` owns
  `::after` — keep new overlays off both.
- Any absolutely-centered element (`translate(-50%,-50%)`, e.g. `.sun-core`)
  needs keyframes that RESTATE the translate in every frame — a keyframe
  ending on `transform: none` with `forwards` fill wipes the centering.
- Marketing panels read keys that only `marketing_context.py` writes:
  `blended.economics` (contribution, gross_margin_pct — derived from
  `breakeven_roas`, NEVER recomputed in TS), the `pacing.contribution_mtd` /
  `projected_contribution_eom` / `days_left` block, and the top-level `flags`
  list the Signals panel renders. Adding a field means Python first, then the
  interface in `lib/vault.ts`, then the panel — and the new fields are
  optional in TS so an older context file still renders.
- Publish caps: `DAILY_CAP` in runner/runner.js ⟷ `publishes` goals in
  `lib/engagement.ts` — the Shipped chips must show the caps the runner
  actually enforces.
- `lib/strands.ts` ⟷ the verdict/delta keys `marketing_context.py` writes ⟷
  `MAX_WIRES` in components/WireCore.tsx — a channel that stops shipping its
  verdict silently turns its plate inlay neutral rather than erroring.
- `plateAngle()` / `LABEL_R` / `RIM_R1` (WireCore.tsx) ⟷ the ring-radius
  constants inside the shader — the plates and the labels that name them are
  laid out twice from one recipe; change one and the labels slide onto the
  metal or off the plate they belong to.

## Editing gotchas

- After editing `runner/runner.js`, ALWAYS `node --check runner/runner.js`
  — the runner fails silently on syntax errors (stale heartbeat, no log).
- Testing `/api/voice` with a command phrase queues a REAL intent the
  runner will execute. Use tier-2 questions ("what's in the queue") for
  pipeline tests.
- Speech is cross-tab locked (`argus.voice.lead` in localStorage, lib/voiceClient.ts):
  only the tab you last touched talks, so extra tabs no longer double the
  audio. Browser autoplay still needs one click/keypress per tab.
- Run completions are coalesced: several runs landing together speak ONE
  line (`batchAnnouncement` in Console.tsx); voice-ask answers stay individual
  and rank as replies, so asking something cuts off background chatter.
- Voice/accent live in voice-server: `KOKORO_VOICE` + `KOKORO_SPEED`
  (+ optional `KOKORO_LANG`; accent otherwise follows the voice prefix —
  b=en-gb, a=en-us). `python voice-server/make_samples.py` re-auditions.
- Next dev can hang after webpack cache corruption: kill node on 3107,
  delete `.next/`, restart.
