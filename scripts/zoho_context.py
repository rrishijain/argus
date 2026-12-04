#!/usr/bin/env python3
"""Zoho CRM numbers for the owner's view: leads, qualified leads, cost per qualified
lead and fees collected. Writes <vault>/system/metrics/zoho-latest.json.

COUNTS AND TOTALS ONLY: no lead names, phones or emails ever leave Zoho through here.

Zoho access reuses the Sales Team's API client (OAuth refresh token in the Ads .env):
    ~/Desktop/DS Company Details/Ads/Sales Team/lead-quality-system/scripts/dsapi.py
    (override the folder with ZOHO_DSAPI_DIR)

Ad spend for the cost lines comes from ads-latest.json (written by metrics-pull):
only the 4-Month program's Meta account(s) plus Google Ads, because the 30-Day course
account sells a ₹1,499 product whose buyers are not Zoho leads.

    python3 scripts/zoho_context.py [--vault <vault>]
"""
from __future__ import annotations

import argparse
import datetime as dt
import json
import os
import pathlib
import sys
import tempfile

ROOT = pathlib.Path(__file__).resolve().parents[1]
DSAPI_DIR = pathlib.Path(os.path.expanduser(os.environ.get(
    "ZOHO_DSAPI_DIR", "~/Desktop/DS Company Details/Ads/Sales Team/lead-quality-system/scripts")))
FOUR_MONTH_META_ACCOUNTS = [a.strip().replace("act_", "") for a in os.environ.get(
    "ZOHO_SPEND_META_ACCOUNTS", "381390356801519").split(",") if a.strip()]
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))

# The sales team's own "interested" set (Sales Team/live/zoho_daily_metrics.js)
QUALIFIED = {"Qualified - Whatsapp Sent", "Interested", "Interested in Next Batch", "Interested in Offline",
             "Interested in Online", "Partially Interested", "Potential", "Qualified"}
JUNK = {"Junk Lead", "Language Barrier", "Not Interested", "Miscellaneous", "Non responsive & low - Intent"}
NOT_REACHED = {None, "", "New", "RNR", "Attempted To Contact"}
SOURCES = {"Facebook": "meta", "Google Ads": "google", "Google Direct Calls": "google", "Webinars": "webinar",
           "Website": "website", "WebSite Visit": "website"}


def vault_root(arg: str | None) -> pathlib.Path:
    if arg:
        return pathlib.Path(arg).expanduser()
    v = os.environ.get("VAULT_ROOT") or os.environ.get("AGENTIC_OS_VAULT")
    return pathlib.Path(v).expanduser() if v else pathlib.Path.home() / "the-vault"


def write_atomic(p: pathlib.Path, data: dict) -> None:
    p.parent.mkdir(parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=p.parent, prefix=p.name + ".", suffix=".tmp")
    with os.fdopen(fd, "w", encoding="utf-8") as fh:
        json.dump(data, fh, indent=2, ensure_ascii=False)
    os.replace(tmp, p)


def ad_spend_7d(vault: pathlib.Path) -> dict:
    """4-Month Meta account(s) + Google Ads, last 7 days, from the metrics pull."""
    try:
        snap = json.loads((vault / "system/metrics/ads-latest.json").read_text())
    except (OSError, ValueError):
        return {"total": None, "meta": None, "google": None, "ts": None}
    meta = snap.get("meta") or {}
    m = sum(float(a.get("spend") or 0) for a in meta.get("accounts") or []
            if str(a.get("account_id")) in FOUR_MONTH_META_ACCOUNTS) if meta.get("accounts") else None
    g = ((snap.get("google_ads") or {}).get("totals") or {}).get("spend")
    g = float(g) if g is not None else None
    tot = (m or 0) + (g or 0) if (m is not None or g is not None) else None
    return {"total": round(tot, 2) if tot is not None else None, "meta": m, "google": g, "ts": meta.get("ts")}


def build(z, vault: pathlib.Path) -> dict:
    now = dt.datetime.now(IST)
    today = now.date()
    d7, d14, d30 = (today - dt.timedelta(days=n) for n in (6, 13, 29))
    month1 = today.replace(day=1)
    iso = lambda d: f"{d}T00:00:00+05:30"

    leads = z.coql_all(f"select Created_Time, Status_of_Lead, Lead_Source from Leads "
                       f"where Created_Time >= '{iso(d30)}'")
    day = lambda l: (l.get("Created_Time") or "")[:10]
    wk = [l for l in leads if day(l) >= str(d7)]
    prev = [l for l in leads if str(d14) <= day(l) < str(d7)]

    def split(rows):
        q = sum(1 for l in rows if l.get("Status_of_Lead") in QUALIFIED)
        j = sum(1 for l in rows if l.get("Status_of_Lead") in JUNK)
        nr = sum(1 for l in rows if l.get("Status_of_Lead") in NOT_REACHED)
        return q, j, nr

    q7, j7, nr7 = split(wk)
    qp, _, _ = split(prev)
    by_src: dict = {}
    for l in wk:
        k = SOURCES.get(l.get("Lead_Source") or "", "other")
        by_src[k] = by_src.get(k, 0) + 1

    # fees: program payments (Closed Won deals named "...Program...")
    deals = z.coql_all(f"select Amount, Closing_Date, Contact_Name from Deals where "
                       f"(Closing_Date >= '{min(d14, month1)}' and Stage = 'Closed Won') and Deal_Name like '%Program%'")
    amt = lambda rows: round(sum(float(d.get("Amount") or 0) for d in rows), 2)
    wk_deals = [d for d in deals if (d.get("Closing_Date") or "") >= str(d7)]
    prev_deals = [d for d in deals if str(d14) <= (d.get("Closing_Date") or "") < str(d7)]
    mtd_deals = [d for d in deals if (d.get("Closing_Date") or "") >= str(month1)]
    days_in_month = ((month1 + dt.timedelta(days=32)).replace(day=1) - month1).days
    mtd = amt(mtd_deals)
    projected = round(mtd / today.day * days_in_month, 2) if today.day >= 3 and mtd else None

    spend = ad_spend_7d(vault)
    cost = lambda n: round(spend["total"] / n, 2) if spend["total"] and n else None
    hot_30d = sum(1 for l in leads if l.get("Status_of_Lead") in QUALIFIED)

    return {
        "generated_at": now.isoformat(timespec="seconds"),
        "as_of": str(today),
        "status": "ok",
        "leads": {
            "today": sum(1 for l in leads if day(l) == str(today)),
            "yesterday": sum(1 for l in leads if day(l) == str(today - dt.timedelta(days=1))),
            "d7": len(wk), "prev_d7": len(prev), "by_source_d7": by_src,
        },
        "qualified": {
            "d7": q7, "prev_d7": qp,
            "rate_d7": round(q7 / len(wk) * 100, 1) if wk else None,
            "junk_d7": j7, "not_reached_d7": nr7,
            "hot_open_30d": hot_30d,
        },
        "cost": {
            "ad_spend_d7": spend["total"], "meta_d7": spend["meta"], "google_d7": spend["google"],
            "per_lead_d7": cost(len(wk)), "per_qualified_d7": cost(q7),
            "spend_scope": f"4-Month Meta account(s) {', '.join(FOUR_MONTH_META_ACCOUNTS)} + Google Ads",
        },
        "revenue": {
            "week": amt(wk_deals), "week_payments": len(wk_deals),
            "prev_week": amt(prev_deals), "prev_week_payments": len(prev_deals),
            "mtd": mtd, "mtd_payments": len(mtd_deals),
            "projected_month": projected,
            "basis": "Closed Won program deals by closing date (instalments included)",
        },
        "targets": {"cpl_target": 150, "cpl_max": 200, "qualified_rate_target": 20.0},
    }


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description="Zoho numbers for the ARGUS owner's view")
    ap.add_argument("--vault")
    a = ap.parse_args(argv)
    vault = vault_root(a.vault)
    out = vault / "system/metrics/zoho-latest.json"
    try:
        sys.path.insert(0, str(DSAPI_DIR))
        from dsapi import Zoho  # noqa: E402
        data = build(Zoho(), vault)
    except Exception as e:  # keep the last good numbers, mark them stale
        prev = {}
        try:
            prev = json.loads(out.read_text())
        except (OSError, ValueError):
            pass
        prev.update(status="error", error=str(e)[:200], error_at=dt.datetime.now(IST).isoformat(timespec="seconds"))
        write_atomic(out, prev)
        print(json.dumps({"source": "zoho", "status": "error", "error": str(e)[:200]}))
        return 1
    write_atomic(out, data)
    print(json.dumps({"source": "zoho", "status": "ok", "leads_today": data["leads"]["today"],
                      "qualified_d7": data["qualified"]["d7"], "revenue_week": data["revenue"]["week"]}))
    return 0


if __name__ == "__main__":
    sys.exit(main())
