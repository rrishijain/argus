# Ad Studio

Say **"Okay, create a new set of ads"** (or press **Ad Studio** in the Command
Deck's Publish group). ARGUS opens a full-screen studio, writes copy from the
brand file, renders 4 creatives with KIE `nano-banana-2` (they fade in one by
one, ~60 to 90 s each, in parallel) and then offers **Push to Meta as paused
drafts**. That creates one campaign, one ad set and one ad per creative in
`act_381390356801519`, every object `PAUSED`, and links straight to Ads Manager.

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
