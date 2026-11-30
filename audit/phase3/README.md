# Phase 3: main-session routing benchmarks

Real model calls. Plan: docs/superpowers/plans/2026-11-30-main-session-routing.md, Task 9.

## 9a: judge re-check after the `pushback` field (2026-11-30)

The judge prompt gained one line and a `pushback` field (commit ddd2578), so the frozen
Phase 2 holdout was re-run to check tier accuracy held.

- Items and labels: `audit/phase2/results/holdout-items.json` (168) and `audit/phase2/labels-final.json`, unchanged.
- Run: `node audit/phase2/run-judge.cjs audit/phase2/results/holdout-items.json new-low audit/phase3/results/holdout-v2.jsonl 4`
  (the runner copies `src/llm.ts` and `src/config.ts` into the Phase 2 bench mod; those copies were restored afterwards).
- Score: `node audit/phase3/evaluate.cjs <src compiled to CommonJS> audit/phase2/results/holdout-items.json audit/phase2/labels-final.json all audit/phase3/results/holdout-v2.jsonl`
  (`evaluate.cjs` is an unmodified copy of the Phase 2 evaluator). Full table: `results/holdout-v2-eval.txt`.

| | Phase 2 (new-low) | 9a re-check |
|---|---|---|
| Accuracy | 83.9% | **83.9%** |
| Weighted error | 0.185 | 0.167 |
| Complex → simple | 0 | **0** |
| Judge timeouts (5 s) | 0 / 168 | **15 / 168** (keyword fallback used) |
| Judge latency median / p90 | — / 2.5 s | 1.1 s / 3.2 s |
| `pushback: true` on these helper-style tasks | — | 0 / 153 answered |

**Pass** (bar: accuracy ≥ 81.9%, complex → simple = 0).

Caveat: the 15 timeouts all came early in the run (4 parallel headless sessions, account near
its usage limit), and the score includes their keyword fallbacks. A 9% timeout rate in real use
would mean slower, less accurate routing; watch judge latency in the 9b run.

## 9b: chat-style main-session messages (2026-11-30) — NO-GO

- Items: 61 developer messages with the previous turn (`items.json`; `raw/writer-a.json` Opus,
  `raw/writer-b.json` Sonnet; writers saw no repo, prompt or labels).
- Labels: two blind reviewers (Opus `labels-a.json`, Sonnet `labels-b.json`) using
  `audit/phase2/LABELING_GUIDE.md` + `LABELING_ADDENDUM.md`. Tier agreement 55/61 (90.2%);
  followUp and pushback 61/61. Six tier disagreements adjudicated with reasons before any judge
  output was read (`labels-final.json`).
- Run: the full decision (`evaluate-chat.cjs`: planMain → judge only where asked → afterJudge),
  previous turn on its writer-given tier, no usage yet (cost check routes by tier), no caution.
  Judge calls: `run-judge.cjs` here is a copy of Phase 2's using `bench/` with a `main-low`
  variant (the main-session request, no agent type); 47 calls, one at a time.

| Gate | Bar | Result |
|---|---|---|
| Tier accuracy | ≥ 80% | **63.9%** ✗ |
| Complex → simple | 0 | **0** ✓ |
| Follow-up precision | ≥ 90% | **100%** (recall 59%) ✓ |
| Pushback precision | ≥ 90% | **91.7%** (recall 91.7%) ✓ |

Judge skipped on 23% of messages; 0 timeouts; latency median 1.6 s, p90 2.3 s.

Errors are mostly **upward** (19 of 22 tier misses route too high; 3 too low). By source:
- **Pushback escalation (10):** one tier above the previous model, where the labels say the
  previous tier was enough (9) or the "pushback" was a false match ("no tests are failing now…", 1).
- **Judge (8):** 5 too high (CI/Docker setup labelled simple), 3 too low, including the only
  complex miss: "yes do that but keep ordering per topic" after a complex design → moderate,
  because the judge sees no previous turn.
- **Follow-up inheritance (4):** the inherited tier was higher than the follow-up needed
  ("perfect", "lgtm. commit it", "ok").

Full table and per-item misses: `results/chat-eval.txt`. `routeMainLoop` stays off.
Per the plan, nothing is tuned on this set; any change needs a fresh set.
