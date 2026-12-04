# Phase 2 — Judge-first classifier: report

Date: 2026-11-05. Base: commit `7140de7` plus the uncommitted Phase 1 changes. Nothing committed.
Claims are labeled **FACT** (measured here), **ESTIMATE** (computed from stated assumptions) or **LIMIT** (what this does not show).

## 1. What changed

| | Before (Phase 1 hybrid) | After (Phase 2 judge-first) |
|---|---|---|
| When the judge runs | Only when the keyword score is ambiguous or has no evidence (about 30–50% of tasks) | Every routed task, unless an override or an explicit Agent model already decides |
| What the judge can do | Raise only: `max(keyword base tier, label)` | Decide, up or down; raised only to a **safety floor** |
| Keyword rules | Decide most tasks; "no simple keyword → moderate" | Fallback classifier, plus 4 high-precision floor rules |
| Judge prompt | One-word answer; "when unsure, answer the higher one" | Cheapest model that gets it right first time; judge the work, not the wording; JSON with a reason |
| Judge request | `maxTokens 5`, 15 s timeout, no effort | `effort: 'low'`, `maxTokens 80`, 5 s timeout |
| Judge failure | Silent: the keyword tier was used; logged only as an error | Same keyword fallback, logged as `FALLBACK to keywords: <timed out / failed / malformed reply>` |

Unchanged: the router (parent cap, no complex downgrade, cost policy, overrides, explicit models), the agent-type allowlist, teammate/workflow/fork handling, the retry path, main-session routing (still off by default).

**Parent policy interpretation.** "No evidence" now means *the judge gave no verdict and no keyword matched*. In that case Haiku parents stay on Haiku, and Sonnet and Opus parents get Sonnet, as before. A judge verdict of "simple" is evidence, so it sends the task to Haiku under any parent. That is the intended cost saving.

**Safety floors** (`src/classifier.ts` `FLOORS`, each sets a complex floor, off inside cosmetic edits): security flaws (injection, XSS/CSRF/SSRF, auth bypass, privilege escalation, path traversal, vulnerabilities, security review/audit); races and deadlocks; data loss, corruption and double charges; exactly-once, split-brain, distributed locks and leader election.

## 2. Benchmark method

**Data.**
- **Frozen audit set:** 120 prompts. It is unchanged, with sha256 `c4dda55a…1d`. dev = index % 3 = 0.
- **New Phase 2 set:** 232 tasks, written by **two separate Sonnet subagents**.
  - Set A covers web and product apps; set B covers infrastructure, data, ML and native code.
  - Neither writer saw the repo, the judge prompt or any labels.
  - Each was asked for a wide difficulty spread plus about 25 tricky cases: long briefs for mechanical work, one-line hard requests, read-only work of every depth, alarming words in mechanical edits, explicit model requests and vague requests.
  - 141 are orchestrator-style Agent briefs and 91 are user-style requests.
  - Near-duplicates (word Jaccard ≥ 0.6) against the frozen set and within the set were checked: none.
- **Split:** fixed before labeling. dev when sha256(text) starts with 0–3, which gives **64 dev / 168 holdout**.
- **Real data: LIMIT.** Your local transcripts hold only 7 unique Agent calls, most of them this project's own test probes, and about 15 usable typed requests. Copying transcript text into the repo was blocked by the permission classifier, so the new set is **entirely synthetic**.

**Labels.**
- A guide was fixed first: `audit/phase2/LABELING_GUIDE.md`, "the cheapest model that gets it right first time".
- **Two blind reviewers** labeled all 232 items: an Opus subagent and a Sonnet subagent. Neither saw the other's labels or any judge output.
- They agreed on **216/232 (93.1%), Cohen's κ = 0.894**.
- I adjudicated the 16 disagreements, with a written reason each and before seeing any judge output (`labels-final.json`).
- Holdout labels: 71 simple / 59 moderate / 38 complex.
- Hashes: `items.json` `4f6a6f4a…b758`, `labels-final.json` `8df3b503…1724`.

**Process.**
1. All judge variants ran on dev only.
2. The prompt, floors and settings were frozen. No prompt change was made after the dev run: 4 dev misses were too few to tune on.
3. The holdout and the frozen set were run once.
4. The request-building code the benchmark copied (`bench/hooks/llm.ts`) is byte-for-byte what `src/llm.ts` now sends. The only later addition is the `judgeError` helper.

**Calls.**
- The `/jb` audit mod calls `$.model.complete` exactly as the router does. `new-low` is the router's own `judgeRequest()`.
- The headless sessions used `--setting-sources project,local`, so no installed plugins ran and no global settings were touched.
- **FACT:** 1,168 real Haiku calls, 660,920 input and 83,450 output tokens, **$0.108**.

**Variants.**
| Name | What it is |
|---|---|
| keyword | Keyword classifier only |
| hybrid | Phase 1 as shipped |
| cur-alone | The shipped one-word prompt on every task |
| alt-alone | The audit's alternative prompt on every task |
| **new-low** | Phase 2 as implemented |
| new-def | Same prompt, no effort setting, 15 s timeout |
| new-low-nofloor | new-low without the floors |

**Metrics.** Accuracy, per-class P/R/F1, confusion matrix, complex→simple count, and weighted error with the frozen audit's cost-of-error weights (complex→simple = 6, complex→moderate = 3, moderate→simple = 3, simple→moderate = 1, …).

## 3. Results — new holdout (n = 168, never used for design)

| Classifier | Acc | Weighted err | Simple P/R | Moderate P/R | Complex P/R | C→S | Predicted S/M/C | Spend vs all-Sonnet (ESTIMATE) | with retries |
|---|---|---|---|---|---|---|---|---|---|
| keyword | 53.6% | 0.583 | 82/31% | 42/64% | 60/79% | 0 | 27/91/50 | 114.5% | 120.7% |
| **hybrid (before)** | **53.0%** | **0.539** | 82/**31%** | 40/58% | 59/87% | 0 | 27/85/56 | **118.1%** | 122.5% |
| cur-alone | 64.3% | 0.292 | 100/55% | 50/54% | 57/97% | 0 | 39/64/65 | 116.7% | 117.2% |
| alt-alone | 84.5% | 0.238 | 91/87% | 79/76% | 81/92% | 0 | 68/57/43 | 87.2% | 90.7% |
| **new-low (after)** | **83.9%** | **0.185** | 98/**79%** | 74/85% | 81/**92%** | **0** | 57/68/43 | **93.4%** | 95.5% |
| new-def | 82.7% | 0.182 | 100/76% | 71/85% | 80/92% | 0 | 54/70/44 | 95.7% | 97.5% |
| new-low-nofloor | 85.1% | 0.179 | 98/79% | 74/88% | 85/92% | 0 | 57/70/41 | 92.2% | 94.3% |

F1 (new-low): simple 87.5%, moderate 78.7%, complex 86.4%.

Confusion matrices, rows = expected, columns = predicted:

| Expected | hybrid S | M | C | new-low S | M | C |
|---|---|---|---|---|---|---|
| simple | 22 | 46 | 3 | **56** | 15 | 0 |
| moderate | 5 | 34 | 20 | 1 | **50** | 8 |
| complex | 0 | 5 | 33 | **0** | 3 | **35** |

- **FACT:** new-low beats the hybrid by 30.9 points; exact McNemar p = 2.7×10⁻¹⁰. On the 156 holdout items where both reviewers agreed: **85.9%** against 50.6%.
- **FACT:** no complex task went to simple. All 3 complex→moderate misses (p2-091 an XSS fix, p2-192 a CI-only flaky test, p2-202 Swift concurrency warnings) and the only moderate→simple miss (p2-170) are items the reviewers **disagreed** on. That doesn't excuse them, but they are the borderline cases.
- **FACT:** most remaining errors are over-routing simple→moderate (15). That costs money, not reliability.
- **Floors (FACT):** on the holdout they fired 9 times; 7 hits were correct. They caught no judge error, because the judge already said complex every time. They raised 2 moderate tasks ("Audit SQL injection", "Port Rails view to React") to complex. Net cost on this data: −1.2 points and +1.2% spend. They stay as insurance, as required, against a judge miss that this benchmark didn't happen to contain.
- **alt-alone vs new-low:** about equal accuracy, but alt sends 6 moderate tasks to Haiku (new-low: 1), hence its higher weighted error. It is cheaper on paper. The new prompt was preferred for reliability.

## 4. Results — frozen audit set (120; its holdout part n = 80)

| Classifier | Holdout acc | Weighted err | Simple R | Complex R | C→S | Spend vs all-Sonnet | Timeouts (all 120) |
|---|---|---|---|---|---|---|---|
| hybrid | 65.0% | 0.356 | 21% | 95% | 0 | 124.1% | 2 @ 15 s |
| cur-alone | 87.5% | 0.125 | 83% | 100% | 0 | 101.6% | 8 @ 15 s |
| alt-alone | 95.0% | 0.150 | 100% | 100% | 0 | 87.1% | 8 @ 15 s |
| **new-low** | **96.3%** | **0.087** | **97%** | 95% | **0** | **90.6%** | **1 @ 5 s** |
| new-def | 97.5% | 0.075 | 100% | 95% | 0 | 89.4% | 0 @ 15 s |

**LIMIT:** I wrote the frozen set during the audit with the same rubric ideas that the new prompt encodes, and its holdout errors were seen then. Treat this table as a consistency check, not independent validation; the new holdout above is the main evidence.

## 5. Judge latency and reliability (FACT, real calls)

| | new-low (shipped: effort low, 5 s) | new-def (no effort, 15 s) | hybrid's judge (old prompt, 15 s) |
|---|---|---|---|
| Calls | 352 (dev + holdout + frozen) | 352 | 50 on holdout + audit runs |
| Median / p90 / p99 / max | **1,564 / 2,434 / 3,496 / 5,001 ms** | holdout 1,908 / 3,381 / – / 8,995 ms | 1,400 / 2,017 / – / 15,001 ms (audit: 6.7% timeouts) |
| Timeouts | **1 / 352 (0.28%)** | holdout: 2 calls over 5 s | 8 / 120 at 15 s in the audit |
| Malformed replies | **0 / 352** | 0 | – |
| Mean tokens in / out | 658 / 63 | – | ~300 / ~5 (billed up to 408) |

- **`effort: 'low'` is kept.** On the holdout it was as accurate as the default or slightly better (83.9% vs 82.7%) and had a shorter tail (p90 2.5 s vs 3.4 s; max 3.7 s vs 9.0 s). The 5 s timeout cut 1 call in 352.
- **FACT: `maxTokens` does not cap billed output.** The cap was 80, yet billed output reached 529 tokens on new-def and 376 on new-low, from adaptive thinking. The low effort setting reduces this but doesn't remove it.
- Every spawn now waits about 1.6 s for the judge (median), and at most 5 s. Before, only ambiguous tasks waited, but some waited up to 15 s.

## 6. Cost

**Prices (ASSUMPTION):** list prices per MTok from the claude-api skill reference in this environment:

| Model | Input | Output |
|---|---|---|
| Haiku 5.5 | $0.10 | $0.50 |
| Sonnet 5.5 | $2 | $10 |
| Opus 5.5 | $4 | $20 |

Cache writes cost 1.25× input and cache reads 0.1× input. No prices are in the routing code.

**Judge cost (FACT):**
- About **$0.0001 per routed task** with new-low: mean 658 input and 63 output tokens per call.
- That's about 0.04% of one estimated Sonnet subagent.
- The judge's cost is negligible; its real cost is latency.

**Subagent cost (ESTIMATE):**
- The token profile is your only real working subagent on record: 14 turns, 46k cache-write, 377k cache-read and 9k output tokens.
- Priced at each model, that's about **$0.014 Haiku / $0.28 Sonnet / $0.56 Opus per task**.
- The same token profile is assumed for every model.

**Retry ESTIMATE:**
- A task routed one tier too low fails and is re-run at the right tier with probability 0.5; two tiers too low, 0.8.
- Both probabilities are assumptions, not measurements.

Holdout (168 tasks), USD:

| | Judge (FACT) | Subagents (EST.) | Total | Per task | vs all-Sonnet | vs all-Opus | with retries |
|---|---|---|---|---|---|---|---|
| all-Sonnet | – | 47.12 | 47.12 | 0.280 | 100% | 50% | – |
| all-Opus | – | 94.24 | 94.24 | 0.561 | 200% | 100% | – |
| hybrid (before) | 0.0022 | 55.63 | 55.63 | 0.331 | **118.1%** | 59.0% | 122.5% |
| **new-low (after)** | 0.0170 | 43.99 | 44.01 | 0.262 | **93.4%** | 46.7% | 95.5% |
| ideal (labels) | – | 38.86 | 38.86 | 0.231 | 82.5% | 41.2% | – |

Tasks per model on the holdout:

| | Haiku | Sonnet | Opus |
|---|---|---|---|
| Before (hybrid) | 27 | 85 | 56 |
| After (new-low) | 57 | 68 | 43 |

**LIMIT:**
- Subagent dollars are estimates; this benchmark didn't run the 168 tasks. They are synthetic and refer to repositories that don't exist.
- Whether Haiku *actually* completes the tasks labeled simple wasn't measured. The labels claim it would, and the retry figure is an assumption.
- Real savings must be confirmed from `/route history` token counts in real use.

**Live run (FACT).**
- **Setup:** one headless Claude Code session with a Haiku parent and this repo's plugin via `--plugin-dir`. It ran with `--setting-sources project,local` and `--no-session-persistence`. `~/.claude/settings.json` was byte-compared before and after: unchanged.

| Spawn (general-purpose) | Judge verdict (real) | Judge latency | Ran on |
|---|---|---|---|
| "Reply with only the word PING." | simple: "Trivial fixed reply…" | 1,169 ms | claude-haiku-5-5 |
| ISO 8601 date regex | moderate: "contained regex with some format judgement" | 1,193 ms | claude-sonnet-5-5 |
| Multi-region ledger, no double-spend | complex: "replication design with double-spend safety" | 1,290 ms | claude-opus-5-5 |

- **Session total, including the parent and all three subagents: $0.236** (`total_cost_usd`). Each subagent's fixed context was about 29k cache-write tokens.
- History was cleared afterwards.

## 7. Tests and verification

See the final summary in the session for the exact command output. In short:
- **Automated tests:** 169 pass, 0 fail.
  - New file `tests/judge-first.test.ts` with 25 tests. They exercise the real hooks under the test host for every case in the brief: three tiers; lowering; raising; floors; cosmetic exception; explicit model and override bypass; timeout, failure, malformed and unknown-tier fallback; request settings; parent policy (Opus routes down, no complex downgrade, no-evidence by parent, Haiku parent up); parallel spawns with out-of-order verdicts; concurrent spawns with different parents and overrides.
  - Existing tests that encoded the old raise-only or gated judge were rewritten to the new behaviour. Mocks now answer in JSON.
- **Mutation checks** on a scratch copy; each change makes tests fail:

| Mutation | Tests failing |
|---|---|
| raise-only restored | 8 |
| floors removed | 1 |
| judge gated as before | 11 |
| bare-word reply trusted | 2 |
| override/explicit no longer skip the judge | 6 |
| fallback not marked | 4 |

- **Cancellation (LIMIT):** the test host can't abort a dispatch. The hook's cancellation checks are unchanged from Phase 1, and the timeout-vs-cancel distinction is unit-tested.

## 8. Remaining limitations and risks
- **Synthetic data.** No real-traffic accuracy figure exists. Both writers and both reviewers are Claude models, and the labeling guide and the judge prompt express the same policy. Accuracy here measures *agreement with that policy*, not task success.
- **Task success not measured.** Cheaper routing is only a saving if Haiku and Sonnet complete the tasks. Recommended next step: route real work for a week with `logLevel: info` and compare `/route history` outcomes and tokens.
- **Every spawn pays judge latency:** about 1.6 s median, 5 s worst case.
- **Floors have false positives.** 2 on the holdout: a SQL-injection *audit* labeled moderate, and a view port that mentions XSS.
- **Over-routing is the main remaining error:** 15 of 71 simple tasks go to Sonnet. That costs money, not reliability.
- **Main-session routing** (off by default) would also judge every turn if enabled.

## 9. Recommendation

**Accept**, with real-use monitoring.
- On a genuinely unseen, independently written and double-labeled holdout, judge-first beats the shipped hybrid on every target:

| Target | Before | After |
|---|---|---|
| Accuracy | 53% | 84% |
| Simple recall | 31% | 79% |
| Complex recall | 87% | 92% |
| complex→simple | 0 | 0 |
| Estimated spend vs all-Sonnet | 118% | 93% |

- Its judge has a 0.3% timeout rate and a p90 of 2.4 s, and the judge costs about $0.0001 per task.
- If real use shows complex tasks under-routed, adjust the judge prompt's complex examples or add a floor, re-run `audit/phase2` on the frozen holdout, and don't loosen the floors.
