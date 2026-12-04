# Ad Studio

Say **"Okay, create a new set of ads"** (or press **Meta Ads · Creatives · 4 Months**
in the Command Deck's Publish group). ARGUS opens a full-screen studio, writes copy
from the brand file, renders 4 creatives (post + story each) with KIE `nano-banana-pro`
(they fade in as they land, about 1 to 2 minutes, in parallel) and then offers **Push to Meta as paused
drafts** only for anything not already pushed. By default (`auto_push_to_meta`), every ad goes into the
standing **ARGUS Creatives** campaign the moment it renders (see CLAUDE.md). The manual push first runs a read-only plan and shows the account and the ad set it
will copy; on confirm it copies that ad set (₹1,000/day, Chennai targeting, lead form,
exclusions) into **ARGUS Creatives** in `act_381390356801519` and adds the ads there.
Every object is `PAUSED`. Each ad carries the post (1:1) for
feeds and the story (9:16) for stories/reels, using the reference creative's placement
rules, lead form and AI-enhancement opt-outs.

Creatives follow the Format2 recipe (`Ads/Meta Ads/DS 4 Months Static Ads/kie`):
`nano-banana-pro` at 2K, Rishi's headshot (`face_photo` in brand.json) uploaded to KIE as
the face reference, one question-hook angle per ad with a styled outfit, exact copy blocks
(program label, USP ticks, real tool logos, RISHI JAIN credentials badge, APPLY NOW).
About 18 KIE credits per image, so 36 per ad.

The reference ad set is ranked by `rank_adsets()`: on-form lead gen first, then the
first `reference_names` fragment that matches (`AdSet_Exp_Format`, `DS4M_FlowStatics`,
`Chennai40km`, `DS4M`), then active, then newest. `AD_STUDIO_REFERENCE_ADSET_ID` pins one.

```
voice / deck button
  -> lib/router.ts adStudioIntent()  (runs before every engine and before bulk-creatives)
  -> components/AdStudioOverlay.tsx
  -> /api/ad-studio  (lib/adStudio.ts spawns scripts/ad_studio.py detached)
  -> <vault>/system/ad-studio/batches/<id>/manifest.json + ad-N.png   (polled every 1.5 s)
```

## Keys (never in the browser, never in a prompt)

`scripts/ad_studio.py` reads, first hit wins: process env, `argus/.env`,
`~/.claude/.env`, then the Ads project `.env`
(`~/Desktop/DS Company Details/Ads/.env`, override with `AD_STUDIO_META_ENV`).

| key | used for |
|---|---|
| `KIE_API_KEY` | renders + credit balance |
| `META_ADS_SYSTEM_USER_TOKEN` (or `META_ACCESS_TOKEN`) | Meta writes |
| `META_AD_ACCOUNT_ID` / `AD_STUDIO_AD_ACCOUNT_ID` | defaults to `act_381390356801519` |
| `AD_STUDIO_REFERENCE_ADSET_ID` | optional: the ad set to clone page, lead form and targeting from |

## What the Meta push copies

It never guesses a page or a lead form. It picks a `DS4M` ad set (active first)
that has a page and, for on-ad lead campaigns, a lead form, and copies its
objective, optimisation goal, billing event, destination, promoted object,
targeting, page, Instagram account, form and CTA. Budget is the reference's
daily budget capped at ₹1,500/day, on the campaign. All PAUSED. A batch can be
pushed live once; the server refuses a second push and the client must send
an explicit confirmation.

## Before the webinar (on the Mac)

1. `python3 scripts/ad_studio.py --credits` (confirms the KIE key and balance).
2. Open `starter-vault` or your vault's `system/ad-studio/brand.json` (created
   on first run) and check every claim; set `"review": false` to hide the banner.
3. Do one full rehearsal: generate, then **Push to Meta** for real. Check the
   paused campaign in Ads Manager, then delete it.
4. If the push fails on a copied field, set `AD_STUDIO_REFERENCE_ADSET_ID` to a
   simple DS4M lead ad set and retry.
5. Mock mode for offline rehearsal: `AD_STUDIO_MOCK=1` (no network, fake ids).

Tests: `npm run test:studio` and the Ad Studio cases inside `npm test`.
