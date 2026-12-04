#!/usr/bin/env python3
"""Enrolment funnel context for the ARGUS console.

Reads the raw funnel files under <vault>/system/funnel/ (whatever CRM, sheet or
billing export fills them) plus the paid spend the metrics pull already keeps
in <vault>/system/metrics/history/*-daily.csv, and writes ONE computed file:

    <vault>/system/metrics/funnel-latest.json

Same rule as marketing_context.py: every count, rate, cost and verdict is
computed HERE. The console (lib/vault.ts -> EnrolmentFunnel panel) only renders.

Input schema: docs/enrolment-funnel.md. Missing inputs are reported as
"skipped" with a null number, never as zero.

    python3 scripts/funnel_context.py                 # vault from env / default
    python3 scripts/funnel_context.py --vault starter-vault --today 2026-12-04
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import os
import pathlib
import sys

try:
    from zoneinfo import ZoneInfo
except ImportError:  # pragma: no cover - py<3.9
    ZoneInfo = None  # type: ignore

ROOT = pathlib.Path(__file__).resolve().parents[1]
SCHEMA_VERSION = 1

DEFAULT_TARGETS = {
    "cost_per_enrolment": 9000,      # green at or under
    "max_cost_per_enrolment": 14000,  # red above
    "lead_to_admission_pct": 3.0,    # green at or above
    "min_lead_to_admission_pct": 2.0,  # red below
    "counselled_pct": 45.0,          # leads reached by a counsellor, green at or above
    "untouched_hours": 48,           # a new lead with no call after this is "untouched"
    "connected_min_s": 120,          # a call this long counts as a counselling call
}


# --- small helpers -----------------------------------------------------------

def env(name: str, default: str | None = None) -> str | None:
    """CONSOLE_* first, HUD_* fallback (CLAUDE.md: keep both until migrated)."""
    return os.environ.get(f"CONSOLE_{name}") or os.environ.get(f"HUD_{name}") or default


def tzinfo():
    name = env("TZ", "America/Chicago")
    if ZoneInfo is None:
        return dt.timezone.utc
    try:
        return ZoneInfo(name)
    except Exception:
        return dt.timezone.utc


def parse_ts(value: str | None, tz) -> dt.datetime | None:
    if not value:
        return None
    s = str(value).strip()
    if not s:
        return None
    try:
        t = dt.datetime.fromisoformat(s.replace("Z", "+00:00"))
    except ValueError:
        try:
            t = dt.datetime.strptime(s[:10], "%Y-%m-%d")
        except ValueError:
            return None
    if t.tzinfo is None:
        t = t.replace(tzinfo=tz)
    return t.astimezone(tz)


def num(value) -> float:
    try:
        return float(str(value).replace(",", "").strip() or 0)
    except ValueError:
        return 0.0


def read_csv(path: pathlib.Path) -> list[dict] | None:
    if not path.exists():
        return None
    with path.open(newline="", encoding="utf-8-sig") as fh:
        return [{(k or "").strip(): (v or "").strip() for k, v in row.items()} for row in csv.DictReader(fh)]


def read_json(path: pathlib.Path):
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None


def delta(cur: float | None, prev: float | None) -> float | None:
    if cur is None or prev is None or prev == 0:
        return None
    return round((cur - prev) / prev, 4)


def pct(a: float | None, b: float | None) -> float | None:
    if a is None or not b:
        return None
    return round(a / b * 100, 1)


def rnd(x: float | None, digits: int = 0):
    if x is None:
        return None
    return round(x, digits) if digits else int(round(x))


def mtime_iso(path: pathlib.Path) -> str | None:
    try:
        return dt.datetime.fromtimestamp(path.stat().st_mtime, dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    except OSError:
        return None


# --- verdicts (the ONLY place funnel numbers are judged) ----------------------

def verdict_cost(value: float | None, target: float, ceiling: float) -> str:
    if value is None:
        return "na"
    if value <= target:
        return "green"
    return "amber" if value <= ceiling else "red"


def verdict_rate(value: float | None, target: float, floor: float) -> str:
    if value is None:
        return "na"
    if value >= target:
        return "green"
    return "amber" if value >= floor else "red"


# --- core --------------------------------------------------------------------

def in_window(t: dt.datetime | None, start: dt.date, end: dt.date) -> bool:
    return t is not None and start <= t.date() <= end


def spend_by_day(vault: pathlib.Path) -> tuple[dict[str, float], list[str]]:
    """Daily paid spend from the history CSVs the metrics pull upserts."""
    out: dict[str, float] = {}
    used: list[str] = []
    hist = vault / "system" / "metrics" / "history"
    for name in ("meta-daily.csv", "google-daily.csv"):
        rows = read_csv(hist / name)
        if not rows or "spend" not in rows[0] or "date" not in rows[0]:
            continue
        used.append(name.split("-")[0])
        for r in rows:
            d = r.get("date", "")
            if len(d) == 10:
                out[d] = out.get(d, 0.0) + num(r.get("spend"))
    return out, used


def build(vault: pathlib.Path, today: dt.date, days: int = 7, now: dt.datetime | None = None) -> dict:
    tz = tzinfo()
    now = now or dt.datetime.now(tz)
    fdir = vault / "system" / "funnel"

    cfg = read_json(fdir / "batches.json") or {}
    targets = {**DEFAULT_TARGETS, **(cfg.get("targets") or {})}
    currency = cfg.get("currency") or "INR"

    leads_rows = read_csv(fdir / "leads.csv")
    calls_rows = read_csv(fdir / "calls.csv")
    pay_rows = read_csv(fdir / "payments.csv")

    sources = {
        "leads": {"status": "ok" if leads_rows is not None else "skipped", "rows": len(leads_rows or []), "ts": mtime_iso(fdir / "leads.csv")},
        "calls": {"status": "ok" if calls_rows is not None else "skipped", "rows": len(calls_rows or []), "ts": mtime_iso(fdir / "calls.csv")},
        "payments": {"status": "ok" if pay_rows is not None else "skipped", "rows": len(pay_rows or []), "ts": mtime_iso(fdir / "payments.csv")},
    }

    base = {
        "schema": SCHEMA_VERSION,
        "generated_at": now.astimezone(dt.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "currency": currency,
        "source_label": cfg.get("source_label"),
        "sample": bool(cfg.get("sample")),
        "sources": sources,
        "targets": targets,
    }
    if leads_rows is None:
        return {**base, "status": "skipped", "error": "no system/funnel/leads.csv yet", "flags": []}

    # complete days only: the window ends yesterday, today is reported apart
    end = today - dt.timedelta(days=1)
    start = end - dt.timedelta(days=days - 1)
    p_end = start - dt.timedelta(days=1)
    p_start = p_end - dt.timedelta(days=days - 1)

    leads = []
    for r in leads_rows:
        leads.append({
            "id": r.get("lead_id", ""),
            "created": parse_ts(r.get("created_at"), tz),
            "stage": (r.get("stage") or "new").lower(),
            "counsellor": r.get("counsellor") or "",
            "batch": r.get("batch_id") or "",
            "admitted": parse_ts(r.get("admitted_at"), tz),
        })
    calls = [
        {
            "lead": r.get("lead_id", ""),
            "ts": parse_ts(r.get("ts"), tz),
            "outcome": (r.get("outcome") or "").lower(),
            "dur": num(r.get("duration_s")),
        }
        for r in (calls_rows or [])
    ]
    pays = [
        {
            "lead": r.get("lead_id", ""),
            "ts": parse_ts(r.get("ts"), tz),
            "amount": num(r.get("amount")),
            "status": (r.get("status") or "captured").lower(),
            "currency": (r.get("currency") or currency).upper(),
        }
        for r in (pay_rows or [])
    ]
    foreign = sum(1 for p in pays if p["currency"] != currency.upper())
    pays = [p for p in pays if p["currency"] == currency.upper()]

    min_s = targets["connected_min_s"]

    def window_counts(a: dt.date, b: dt.date) -> dict:
        n_leads = sum(1 for l in leads if in_window(l["created"], a, b))
        wcalls = [c for c in calls if in_window(c["ts"], a, b)]
        counselled = {c["lead"] for c in wcalls if c["outcome"] == "connected" and c["dur"] >= min_s}
        admissions = sum(1 for l in leads if in_window(l["admitted"], a, b))
        captured = sum(p["amount"] for p in pays if in_window(p["ts"], a, b) and p["status"] == "captured")
        refunds = sum(p["amount"] for p in pays if in_window(p["ts"], a, b) and p["status"] == "refunded")
        return {
            "leads": n_leads,
            "calls": len(wcalls),
            "connected": sum(1 for c in wcalls if c["outcome"] == "connected"),
            "counselled": len(counselled),
            "admissions": admissions,
            "collected": captured - refunds,
            "refunds": refunds,
        }

    cur = window_counts(start, end)
    prev = window_counts(p_start, p_end)
    tod = window_counts(today, today)

    # spend -> cost per lead / enrolment (only over days the history covers)
    spend_days, spend_src = spend_by_day(vault)
    cover = [(start + dt.timedelta(days=i)).isoformat() for i in range(days)]
    p_cover = [(p_start + dt.timedelta(days=i)).isoformat() for i in range(days)]
    covered = sum(1 for d in cover if d in spend_days)
    p_covered = sum(1 for d in p_cover if d in spend_days)
    spend = sum(spend_days.get(d, 0.0) for d in cover) if covered == days else None
    p_spend = sum(spend_days.get(d, 0.0) for d in p_cover) if p_covered == days else None
    sources["spend"] = {
        "status": "ok" if spend is not None else ("partial" if covered else "skipped"),
        "rows": covered,
        "ts": mtime_iso(vault / "system" / "metrics" / "history"),
        "channels": spend_src,
    }

    cpe = spend / cur["admissions"] if spend is not None and cur["admissions"] else None
    p_cpe = p_spend / prev["admissions"] if p_spend is not None and prev["admissions"] else None
    cpl = spend / cur["leads"] if spend is not None and cur["leads"] else None
    p_cpl = p_spend / prev["leads"] if p_spend is not None and prev["leads"] else None

    l2a = pct(cur["admissions"], cur["leads"])
    l2c = pct(cur["counselled"], cur["leads"])

    stages = [
        {"key": "leads", "label": "Leads", "count": cur["leads"], "prev": prev["leads"],
         "delta": delta(cur["leads"], prev["leads"]), "rate": None, "verdict": "na"},
        {"key": "counselled", "label": "Counselled", "count": cur["counselled"], "prev": prev["counselled"],
         "delta": delta(cur["counselled"], prev["counselled"]), "rate": l2c,
         "verdict": verdict_rate(l2c, targets["counselled_pct"], targets["counselled_pct"] * 0.75)},
        {"key": "admissions", "label": "Admissions", "count": cur["admissions"], "prev": prev["admissions"],
         "delta": delta(cur["admissions"], prev["admissions"]),
         "rate": pct(cur["admissions"], cur["counselled"]),
         "verdict": verdict_rate(l2a, targets["lead_to_admission_pct"], targets["min_lead_to_admission_pct"])},
    ]

    # leads nobody has called: still "new", older than the threshold, no call ever
    called = {c["lead"] for c in calls}
    cutoff = now - dt.timedelta(hours=targets["untouched_hours"])
    untouched = [
        l for l in leads
        if l["stage"] == "new" and l["id"] not in called and l["created"] is not None and l["created"] <= cutoff
    ]

    # batch: the next one that has not started yet
    batch = None
    upcoming = sorted(
        (b for b in (cfg.get("batches") or []) if b.get("starts") and b["starts"] >= today.isoformat()),
        key=lambda b: b["starts"],
    )
    if upcoming:
        b = upcoming[0]
        filled = sum(1 for l in leads if l["batch"] == b.get("id") and l["admitted"] is not None)
        target = int(b.get("seat_target") or 0) or None
        batch = {
            "id": b.get("id"),
            "program": b.get("program"),
            "starts": b["starts"],
            "days_left": (dt.date.fromisoformat(b["starts"]) - today).days,
            "seats_filled": filled,
            "seat_target": target,
            "fill_pct": pct(filled, target),
        }

    spark_days = [(end - dt.timedelta(days=13 - i)) for i in range(14)]
    spark = {
        "leads": [sum(1 for l in leads if l["created"] and l["created"].date() == d) for d in spark_days],
        "admissions": [sum(1 for l in leads if l["admitted"] and l["admitted"].date() == d) for d in spark_days],
    }

    cost = {
        "spend": rnd(spend),
        "prev_spend": rnd(p_spend),
        "per_lead": rnd(cpl),
        "prev_per_lead": rnd(p_cpl),
        "per_enrolment": rnd(cpe),
        "prev_per_enrolment": rnd(p_cpe),
        "delta_per_enrolment": delta(cpe, p_cpe),
        "verdict": verdict_cost(cpe, targets["cost_per_enrolment"], targets["max_cost_per_enrolment"]),
        "target": targets["cost_per_enrolment"],
        "max": targets["max_cost_per_enrolment"],
    }

    flags = []
    if cost["verdict"] == "red":
        flags.append({"level": "red", "code": "cpe_over_max", "channel": "funnel",
                      "text": f"Cost per enrolment {cost['per_enrolment']:,} is over the {cost['max']:,} ceiling"})
    if len(untouched) >= 10:
        flags.append({"level": "red" if len(untouched) >= 25 else "amber", "code": "untouched_leads", "channel": "funnel",
                      "text": f"{len(untouched)} leads untouched for {targets['untouched_hours']}h+"})
    if stages[2]["verdict"] == "red":
        flags.append({"level": "amber", "code": "l2a_low", "channel": "funnel",
                      "text": f"Lead to admission {l2a}% is under the {targets['min_lead_to_admission_pct']}% floor"})
    if foreign:
        flags.append({"level": "info", "code": "mixed_currency", "channel": "funnel",
                      "text": f"{foreign} payments in another currency left out of collections"})

    partial = sources["calls"]["status"] != "ok" or sources["payments"]["status"] != "ok" or spend is None
    return {
        **base,
        "status": "partial" if partial else "ok",
        "error": "",
        "window": {"days": days, "from": start.isoformat(), "to": end.isoformat(),
                   "prev_from": p_start.isoformat(), "prev_to": p_end.isoformat()},
        "stages": stages,
        "calls": {"total": cur["calls"], "connected": cur["connected"], "prev_total": prev["calls"],
                  "delta": delta(cur["calls"], prev["calls"])},
        "collected": {
            "amount": rnd(cur["collected"]) if sources["payments"]["status"] == "ok" else None,
            "prev": rnd(prev["collected"]) if sources["payments"]["status"] == "ok" else None,
            "delta": delta(cur["collected"], prev["collected"]) if sources["payments"]["status"] == "ok" else None,
            "refunds": rnd(cur["refunds"]),
        },
        "today": {"leads": tod["leads"], "admissions": tod["admissions"],
                  "collected": rnd(tod["collected"]) if sources["payments"]["status"] == "ok" else None},
        "rates": {"lead_to_admission_pct": l2a, "lead_to_counselled_pct": l2c},
        "cost": cost,
        "untouched": {"count": len(untouched), "hours": targets["untouched_hours"]},
        "batch": batch,
        "spark": spark,
        "flags": flags,
    }


def resolve_vault(arg: str | None) -> pathlib.Path:
    if arg:
        return pathlib.Path(arg).expanduser().resolve()
    v = env("VAULT_ROOT") or os.environ.get("VAULT_ROOT")
    if v:
        return pathlib.Path(v).expanduser().resolve()
    cfg = read_json(ROOT / ".argus-config.json") or {}
    if cfg.get("vault"):
        return pathlib.Path(cfg["vault"]).expanduser().resolve()
    return ROOT / "starter-vault"


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument("--vault")
    ap.add_argument("--today", help="YYYY-MM-DD, defaults to today in CONSOLE_TZ")
    ap.add_argument("--days", type=int, default=7)
    ap.add_argument("--stdout", action="store_true", help="print instead of writing")
    a = ap.parse_args(argv)

    vault = resolve_vault(a.vault)
    tz = tzinfo()
    today = dt.date.fromisoformat(a.today) if a.today else dt.datetime.now(tz).date()
    # a pinned --today also pins the clock (midday) so "untouched for 48h" is repeatable
    now = None if not a.today else dt.datetime.combine(today, dt.time(13, 0), tz)
    out = build(vault, today, a.days, now=now)
    text = json.dumps(out, ensure_ascii=False, indent=2)
    if a.stdout:
        print(text)
        return 0
    dest = vault / "system" / "metrics" / "funnel-latest.json"
    dest.parent.mkdir(parents=True, exist_ok=True)
    tmp = dest.with_suffix(".tmp")
    tmp.write_text(text, encoding="utf-8")
    tmp.replace(dest)
    print(f"wrote {dest} ({out['status']})")
    return 0


if __name__ == "__main__":
    sys.exit(main())
