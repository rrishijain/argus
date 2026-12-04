import datetime as dt
import json
import pathlib
import tempfile
import unittest

import funnel_context as fc

UTC = dt.timezone.utc


class FunnelTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.vault = pathlib.Path(self.tmp.name)
        self.fdir = self.vault / "system" / "funnel"
        self.fdir.mkdir(parents=True)
        self.today = dt.date(2026, 12, 4)
        self.now = dt.datetime(2026, 12, 4, 12, 0, tzinfo=UTC)

    def tearDown(self):
        self.tmp.cleanup()

    def write(self, name, header, rows):
        lines = [",".join(header)] + [",".join(str(c) for c in r) for r in rows]
        (self.fdir / name).write_text("\n".join(lines) + "\n")

    def build(self):
        return fc.build(self.vault, self.today, 7, now=self.now)

    def test_no_leads_is_skipped_not_zero(self):
        out = self.build()
        self.assertEqual(out["status"], "skipped")
        self.assertNotIn("stages", out)

    def test_counts_rates_and_window(self):
        # window = 2026-11-27..2026-12-03; today and older days stay out
        self.write("leads.csv", ["lead_id", "created_at", "stage", "admitted_at", "batch_id"], [
            ["L1", "2026-11-28T10:00:00+00:00", "admitted", "2026-11-30T10:00:00+00:00", "B"],
            ["L2", "2026-11-29T10:00:00+00:00", "counselled", "", "B"],
            ["L3", "2026-12-03T10:00:00+00:00", "new", "", "B"],
            ["L4", "2026-12-04T09:00:00+00:00", "new", "", "B"],
            ["L5", "2026-11-10T10:00:00+00:00", "new", "", "B"],
        ])
        self.write("calls.csv", ["lead_id", "ts", "outcome", "duration_s"], [
            ["L1", "2026-11-28T12:00:00+00:00", "connected", 600],
            ["L2", "2026-11-29T12:00:00+00:00", "connected", 60],  # too short to count
            ["L2", "2026-11-30T12:00:00+00:00", "no_answer", 0],
        ])
        self.write("payments.csv", ["lead_id", "ts", "amount", "currency", "status"], [
            ["L1", "2026-11-30T10:00:00+00:00", 10000, "INR", "captured"],
            ["L1", "2026-12-01T10:00:00+00:00", 2000, "INR", "refunded"],
            ["L9", "2026-12-01T10:00:00+00:00", 500, "USD", "captured"],
        ])
        out = self.build()
        counts = {s["key"]: s["count"] for s in out["stages"]}
        self.assertEqual(counts, {"leads": 3, "counselled": 1, "admissions": 1})
        self.assertEqual(out["calls"]["total"], 3)
        self.assertEqual(out["collected"]["amount"], 8000)
        self.assertEqual(out["today"]["leads"], 1)
        self.assertEqual(out["rates"]["lead_to_admission_pct"], 33.3)
        # L5 is new, never called and older than 48h; L3 is too young
        self.assertEqual(out["untouched"]["count"], 1)
        self.assertTrue(any(f["code"] == "mixed_currency" for f in out["flags"]))
        # no spend history -> cost is unknown, never zero
        self.assertIsNone(out["cost"]["per_enrolment"])
        self.assertEqual(out["cost"]["verdict"], "na")
        self.assertEqual(out["status"], "partial")

    def test_cost_per_enrolment_needs_full_spend_coverage(self):
        self.write("leads.csv", ["lead_id", "created_at", "stage", "admitted_at"], [
            ["L1", "2026-11-28T10:00:00+00:00", "admitted", "2026-11-30T10:00:00+00:00"],
            ["L2", "2026-11-29T10:00:00+00:00", "admitted", "2026-12-01T10:00:00+00:00"],
        ])
        hist = self.vault / "system" / "metrics" / "history"
        hist.mkdir(parents=True)
        days = [dt.date(2026, 11, 27) + dt.timedelta(days=i) for i in range(7)]
        (hist / "google-daily.csv").write_text(
            "date,campaign,spend\n" + "".join(f"{d},x,5000\n" for d in days)
        )
        out = self.build()
        self.assertEqual(out["cost"]["spend"], 35000)
        self.assertEqual(out["cost"]["per_enrolment"], 17500)
        self.assertEqual(out["cost"]["verdict"], "red")
        self.assertTrue(any(f["code"] == "cpe_over_max" for f in out["flags"]))
        # drop one day: partial coverage must not produce a cost
        (hist / "google-daily.csv").write_text(
            "date,campaign,spend\n" + "".join(f"{d},x,5000\n" for d in days[1:])
        )
        self.assertIsNone(self.build()["cost"]["per_enrolment"])

    def test_batch_countdown_picks_next_unstarted(self):
        (self.fdir / "batches.json").write_text(json.dumps({"batches": [
            {"id": "OLD", "starts": "2026-09-19", "seat_target": 60},
            {"id": "DEC", "starts": "2026-12-19", "seat_target": 60},
        ]}))
        self.write("leads.csv", ["lead_id", "created_at", "stage", "admitted_at", "batch_id"], [
            ["L1", "2026-11-28T10:00:00+00:00", "admitted", "2026-11-30T10:00:00+00:00", "DEC"],
            ["L2", "2026-08-28T10:00:00+00:00", "admitted", "2026-08-30T10:00:00+00:00", "OLD"],
        ])
        b = self.build()["batch"]
        self.assertEqual((b["id"], b["days_left"], b["seats_filled"]), ("DEC", 15, 1))


if __name__ == "__main__":
    unittest.main()
