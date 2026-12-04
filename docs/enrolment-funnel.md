# Enrolment Funnel: vault schema

The funnel shows money coming IN: leads, counselling, admissions, fees and cost
per enrolment. Same contract as the marketing layer: raw files go in, one
Python script computes every number and verdict, the console only renders.

```
<vault>/system/funnel/batches.json      config: batches, seat targets, funnel targets
<vault>/system/funnel/leads.csv         one row per lead (CRM / sheet export)
<vault>/system/funnel/calls.csv         one row per counsellor call
<vault>/system/funnel/payments.csv      one row per fee payment or refund
<vault>/system/metrics/history/*-daily.csv   paid spend (already written by metrics-pull)
        |
        v  python3 scripts/funnel_context.py
<vault>/system/metrics/funnel-latest.json  ->  lib/vault.ts readFunnel()  ->  EnrolmentFunnel panel
```

Whatever the real source turns out to be (Google Sheet, LeadSquared, TagMango,
Pabbly), the job of its adapter is only to write these CSVs. The math does not
change per source.

## batches.json

```json
{
  "currency": "INR",
  "source_label": "LeadSquared",
  "targets": {
    "cost_per_enrolment": 9000, "max_cost_per_enrolment": 14000,
    "lead_to_admission_pct": 3.0, "min_lead_to_admission_pct": 2.0,
    "counselled_pct": 45.0, "untouched_hours": 48, "connected_min_s": 120
  },
  "batches": [
    { "id": "AAIDM-2026-12", "program": "4-Month Agentic AI Digital Marketing Program",
      "starts": "2026-12-19", "seat_target": 60, "fee": 60000 }
  ]
}
```

`"sample": true` marks fictional data; the panel then shows a SAMPLE tag and
the seeder is allowed to overwrite it. Real data must never carry it.

## leads.csv

| column | required | meaning |
|---|---|---|
| lead_id | yes | stable id from the source; joins calls and payments |
| created_at | yes | ISO timestamp with offset |
| stage | yes | `new`, `contacted`, `counselled`, `admitted`, `lost` |
| counsellor | no | owner name, used by the later Sales Team row |
| batch_id | no | matches `batches[].id`; drives seats filled |
| admitted_at | no | ISO timestamp; set once the seat is confirmed |
| source, campaign, program, first_contact_at | no | carried for later breakdowns |

## calls.csv

`call_id, lead_id, counsellor, ts, outcome, duration_s`. Outcome is
`connected`, `no_answer`, `callback` or `not_interested`. A lead counts as
counselled when it has a `connected` call of at least `connected_min_s`.

## payments.csv

`payment_id, lead_id, ts, amount, currency, status, source, kind`. Status is
`captured`, `refunded` or `failed`. Fees collected = captured minus refunded,
in the configured currency only (other currencies are left out and flagged).

## Definitions (computed in funnel_context.py)

- Window: the last 7 complete days, ending yesterday in `CONSOLE_TZ`; the
  previous 7 days give the deltas. Today is reported separately.
- Counts are activity in the window (leads created, leads counselled,
  admissions dated in it), not a cohort followed through.
- Cost per enrolment = paid spend in the window / admissions in the window.
  It is only computed when the spend history covers every day of the window;
  otherwise it is null and the panel says so.
- Untouched: a lead still `new`, with no call at all, older than
  `untouched_hours`.
- Verdicts: cost green at or under target, amber up to max, red above.
  Rates green at or above target, amber down to the floor, red below.

## Sample data

`python3 scripts/seed_funnel_sample.py --today 2026-12-04` writes fictional
data into `starter-vault/` (it refuses a vault whose batches.json lacks the
sample flag). Tests: `npm run test:funnel`.
