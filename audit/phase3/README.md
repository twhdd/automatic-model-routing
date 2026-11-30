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
