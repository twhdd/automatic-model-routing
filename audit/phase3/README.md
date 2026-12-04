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

## 9c: fresh chat-style set after the two fixes (2026-11-30) — NO-GO

Re-run of 9b on a **fresh** set, after same-tier retry on pushback (f0ba011) and the judge seeing
the previous message (e7d8402), plus the review fixes (uncommitted when run: breakage + pushback
escalates; a continuation turn keeps the retry streak; tag stripping repeats until stable).

- Items: 61 new developer messages with the previous turn (`9c/items.json`; `raw-9c/writer-a.json`
  Opus 31, `writer-b.json` Sonnet 30; blind writers, no repo/prompt/labels). Overlap with 9b: only
  the bare message "perfect" (twice).
- Labels: two blind reviewers (`9c/labels-a.json` Opus, `labels-b.json` Sonnet), same guide and
  addendum. Agreement: tier 50/61 (82.0%), followUp 55/61, pushback 61/61. 17 items adjudicated
  with reasons **before any judge call** (`9c/labels-final.json`): 11 tier, 6 followUp
  (acknowledgements are followUp, as `ca-06` in 9b).
- Run: same method as 9b (`evaluate-chat.cjs` plan → `run-judge.cjs` variant `main-low`, one at a
  time → score). The bench `main-low` variant and `run-judge.cjs` now send the previous message to
  the judge, as the router does (the 9b invocation is unchanged). Build: working tree, uncommitted.

| Gate | Bar | 9b | 9c |
|---|---|---|---|
| Tier accuracy | ≥ 80% | 63.9% ✗ | **75.4%** ✗ |
| Complex → simple | 0 | 0 ✓ | **0** ✓ |
| Follow-up precision | ≥ 90% | 100% ✓ | **100%** ✓ (recall 26.7%: only the word match sets it) |
| Pushback precision | ≥ 90% | 91.7% ✓ | **80.0%** ✗ (8 tp, 2 fp; recall 80%) |

Judge skipped on 18% (50 calls). **7 of 50 judge calls hit the 5 s timeout** (keyword fallback);
latency median 1.8 s, p90 5.0 s. Without the 7 fallbacks, accuracy is 41/54 = 75.9%.
Different sets, so 9b → 9c is not a like-for-like comparison.

The 15 tier misses are now balanced: **8 too high, 7 too low** (9b: 19 high, 3 low).
- **Too high (8):** judge on small approve-and-tweak or short questions (7: `db-12`, `db-13`,
  `db-14`, `da-15`, `db-29`, and two "is it safe / is it correct" questions `db-24`, `db-26`);
  one inherited follow-up tier (`db-05`).
- **Too low (7):**
  - Same-tier retry reran on a model that was already too small (3: `da-19`, `db-16`, `db-20`,
    previous turn simple/moderate, label one tier up).
  - Word-matched pushback on messages that are not pushback (2: `db-21` "no tests cover…",
    `db-22` "fails on windows… different error though"); both skip the judge and also account for
    the 2 pushback false positives.
  - Judge timeouts falling back to keywords (2: `da-20`, `da-25`).

`routeMainLoop` stays off. Candidate fixes, none applied (they need the owner's call and a
fresh set, since this one is now spent): pushback word match too loose; retry has no way to
learn the previous tier was too low; judge over-spends on small tweaks; 5 s timeout rate.
Files: `9c/results/chat-judge.jsonl`, `chat-judge.log`, `chat-eval.txt`.

## 9d: fresh chat-style set after pushback-match, judge-prompt and timeout fixes (2026-12-01) — GO (narrow)

Re-run on a **fresh** set after three changes (uncommitted when run): a leading "no/nope" is
pushback only when it stands alone or turns on the previous answer (`signals.ts`); the
main-session judge prompt says small tweaks and short is-it-safe questions are usually simple or
moderate and that a new issue is not pushback (`llm.ts`, subagent prompts byte-identical); the
main-session judge timeout is 8 s (`MAIN_JUDGE_TIMEOUT_MS`). The bench `main-low` variant now sends
`main: true`, so it uses the router's timeout.

- Items: 61 (`9d/items.json`; `raw-9d/writer-a.json` Opus 31, `writer-b.json` Sonnet 30; blind
  writers, no repo/prompt/labels). No message overlaps 9b or 9c.
- Labels: two blind reviewers (`9d/labels-a.json` Opus, `labels-b.json` Sonnet), same guide and
  addendum. Agreement: tier 50/61 (82.0%), followUp 51/61, pushback 60/61. 20 items adjudicated
  with reasons **before any judge call** (`9d/labels-final.json`): questions about the previous
  answer are not followUp; approval plus a substantial new task is not followUp; tier by the work
  asked.
- Run: same method as 9b/9c; 56 judge calls, one at a time.

| Gate | Bar | 9b | 9c | 9d |
|---|---|---|---|---|
| Tier accuracy | ≥ 80% | 63.9% ✗ | 75.4% ✗ | **80.3%** ✓ (49/61, one item above the bar) |
| Complex → simple | 0 | 0 ✓ | 0 ✓ | **0** ✓ |
| Follow-up precision | ≥ 90% | 100% ✓ | 100% ✓ | **100%** ✓ (recall 6.7%) |
| Pushback precision | ≥ 90% | 91.7% ✓ | 80.0% ✗ | **94.1%** ✓ (16 tp, 1 fp; recall 94.1%) |

Judge skipped on 8% (56 calls), **0 fallbacks**, latency median 1.7 s, p90 2.7 s, max 3.5 s.
Misses (12 tier): 8 too high, 4 too low; none complex → simple.

Caveats: the tier margin is one item (48/61 would be 78.7%); different sets, so not like-for-like with
9b/9c; the judge's own tier on approve-with-tweak messages ("go with the hook but make it 250ms")
is where most followUp labels are missed (the word match only fires on bare approvals), which costs a
judge call, not accuracy. The set is now spent. `routeMainLoop` stays off: turning it on is the
owner's call. Files: `9d/results/chat-judge.jsonl`, `chat-judge.log`, `chat-eval.txt`.
