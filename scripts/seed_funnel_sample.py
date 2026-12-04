#!/usr/bin/env python3
"""Write FICTIONAL enrolment-funnel sample data into a vault (default starter-vault).

Deterministic (fixed seed) so screenshots and tests are repeatable. Every file
is marked as sample: batches.json carries "sample": true and the panel shows a
SAMPLE tag. Never point this at a real vault.

    python3 scripts/seed_funnel_sample.py --today 2026-12-04
"""
from __future__ import annotations

import argparse
import csv
import datetime as dt
import json
import pathlib
import random

ROOT = pathlib.Path(__file__).resolve().parents[1]
COUNSELLORS = ["Priya", "Arjun", "Meera", "Rahul", "Sneha"]
SOURCES = [("meta", 0.62), ("google", 0.18), ("webinar", 0.12), ("organic", 0.08)]
IST = dt.timezone(dt.timedelta(hours=5, minutes=30))


def pick(rng: random.Random, weighted):
    r = rng.random()
    acc = 0.0
    for v, w in weighted:
        acc += w
        if r <= acc:
            return v
    return weighted[-1][0]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--vault", default=str(ROOT / "starter-vault"))
    ap.add_argument("--today", default=dt.date.today().isoformat())
    ap.add_argument("--days", type=int, default=45)
    a = ap.parse_args()

    vault = pathlib.Path(a.vault)
    if (vault / "system" / "funnel" / "batches.json").exists():
        cur = json.loads((vault / "system" / "funnel" / "batches.json").read_text())
        if not cur.get("sample"):
            raise SystemExit("refusing: this vault has real funnel data (batches.json has no sample flag)")

    today = dt.date.fromisoformat(a.today)
    rng = random.Random(19)
    fdir = vault / "system" / "funnel"
    fdir.mkdir(parents=True, exist_ok=True)

    batches = {
        "sample": True,
        "source_label": "sample data",
        "currency": "INR",
        "targets": {
            "cost_per_enrolment": 9000,
            "max_cost_per_enrolment": 14000,
            "lead_to_admission_pct": 3.0,
            "min_lead_to_admission_pct": 2.0,
            "counselled_pct": 45.0,
            "untouched_hours": 48,
            "connected_min_s": 120,
        },
        "batches": [
            {"id": "AAIDM-2026-09", "program": "4-Month Agentic AI Digital Marketing Program",
             "starts": "2026-09-19", "seat_target": 60, "fee": 60000},
            {"id": "AAIDM-2026-12", "program": "4-Month Agentic AI Digital Marketing Program",
             "starts": "2026-12-19", "seat_target": 60, "fee": 60000},
        ],
    }
    (fdir / "batches.json").write_text(json.dumps(batches, indent=2) + "\n")

    leads, calls, pays = [], [], []
    n = 0
    start = today - dt.timedelta(days=a.days)
    for i in range(a.days + 1):
        day = start + dt.timedelta(days=i)
        ramp = 1.0 + 0.5 * (i / a.days)  # batch close drives volume up
        for _ in range(int(rng.gauss(34 * ramp, 6))):
            n += 1
            lid = f"L{n:05d}"
            created = dt.datetime.combine(day, dt.time(rng.randint(8, 22), rng.randint(0, 59)), IST)
            if day == today and created.hour > 13:
                continue
            owner = rng.choice(COUNSELLORS)
            age_h = (dt.datetime.combine(today, dt.time(13, 0), IST) - created).total_seconds() / 3600
            stage, first, admitted = "new", None, None
            # most leads get a call within a day; a slice falls through the cracks
            if rng.random() < 0.82 and age_h > 2:
                first = created + dt.timedelta(hours=rng.uniform(0.3, min(30, max(age_h - 0.1, 0.4))))
                stage = "contacted"
                tries = rng.randint(1, 3)
                t = first
                for k in range(tries):
                    if t.date() > today:
                        break
                    connected = rng.random() < 0.55
                    calls.append({
                        "call_id": f"C{len(calls) + 1:06d}", "lead_id": lid, "counsellor": owner,
                        "ts": t.isoformat(), "outcome": "connected" if connected else rng.choice(["no_answer", "callback"]),
                        "duration_s": rng.randint(180, 1500) if connected else rng.randint(0, 40),
                    })
                    if connected:
                        stage = "counselled"
                        if rng.random() < 0.05 * ramp:
                            adm = t + dt.timedelta(days=rng.uniform(0.2, 5))
                            if adm.date() < today or (adm.date() == today and adm.hour < 13):
                                admitted, stage = adm, "admitted"
                        break
                    t = t + dt.timedelta(hours=rng.uniform(5, 30))
            elif age_h > 72 and rng.random() < 0.9:
                stage = "lost"
            batch = "AAIDM-2026-12" if created.date() >= dt.date(2026, 10, 28) else "AAIDM-2026-09"
            leads.append({
                "lead_id": lid, "created_at": created.isoformat(), "source": pick(rng, SOURCES),
                "campaign": "", "program": "AAIDM", "batch_id": batch, "counsellor": owner, "stage": stage,
                "first_contact_at": first.isoformat() if first else "",
                "admitted_at": admitted.isoformat() if admitted else "",
            })
            if admitted:
                # booking amount on admission, part of the balance a few days later
                pays.append({"payment_id": f"P{len(pays) + 1:05d}", "lead_id": lid, "ts": admitted.isoformat(),
                             "amount": 10000, "currency": "INR", "status": "captured", "source": "sample", "kind": "booking"})
                bal = admitted + dt.timedelta(days=rng.uniform(1, 9))
                if bal.date() < today and rng.random() < 0.7:
                    pays.append({"payment_id": f"P{len(pays) + 1:05d}", "lead_id": lid, "ts": bal.isoformat(),
                                 "amount": rng.choice([25000, 50000]), "currency": "INR", "status": "captured",
                                 "source": "sample", "kind": "instalment"})
    # one refund so the netting path is visible
    if pays:
        r = dict(pays[-3]); r["payment_id"] = f"P{len(pays) + 1:05d}"; r["status"] = "refunded"; r["kind"] = "refund"
        pays.append(r)

    def write(name, rows, cols):
        with (fdir / name).open("w", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=cols)
            w.writeheader()
            w.writerows(rows)

    write("leads.csv", leads, ["lead_id", "created_at", "source", "campaign", "program", "batch_id", "counsellor",
                               "stage", "first_contact_at", "admitted_at"])
    write("calls.csv", calls, ["call_id", "lead_id", "counsellor", "ts", "outcome", "duration_s"])
    write("payments.csv", pays, ["payment_id", "lead_id", "ts", "amount", "currency", "status", "source", "kind"])

    # paid spend history (Google-shaped file so the engagement layer, which
    # reads meta-daily.csv by fixed column order, is left untouched)
    hist = vault / "system" / "metrics" / "history"
    hist.mkdir(parents=True, exist_ok=True)
    gfile = hist / "google-daily.csv"
    if not gfile.exists() or "sample" in gfile.read_text()[:200]:
        rows = []
        for i in range(a.days + 1):
            d = start + dt.timedelta(days=i)
            if d >= today:
                break
            rows.append({"date": d.isoformat(), "campaign_id": "sample", "campaign": "sample_all_paid",
                         "spend": round(rng.gauss(11000 + 110 * i, 1400)), "impressions": 0, "clicks": 0,
                         "conversions": 0, "conversions_value": 0})
        with gfile.open("w", newline="") as fh:
            w = csv.DictWriter(fh, fieldnames=list(rows[0].keys()))
            w.writeheader()
            w.writerows(rows)

    print(f"sample funnel: {len(leads)} leads, {len(calls)} calls, {len(pays)} payments -> {fdir}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
