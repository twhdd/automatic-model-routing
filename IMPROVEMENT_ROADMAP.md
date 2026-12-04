# Improvement Roadmap — Automatic Model Router

Based on `AUDIT_REPORT.md` and `BENCHMARK_REPORT.md` (2026-11-05, commit `7140de7`). **Nothing here is implemented**: each item names the files and the change for approval.

Evidence tags: FACT (verified in the audit), INFERENCE, HYPOTHESIS (needs its own test).

## Phase overview

| Phase | Items | Goal | Gate to the next phase |
|---|---|---|---|
| 0. Measurement first | P1-0 | A frozen benchmark in CI and real traffic logged | The holdout gate runs in `claude plugin test` |
| 1. Stop wrong overrides | P0-1, P0-2 | Never override a model someone deliberately chose | Integration tests for agent types and parent model |
| 2. Fix the decision | P1-1, P1-2, P1-3 | Judge-first; Haiku reachable; latency bounded | Holdout weighted error ≤ 0.20, complex under-routing 0, simple recall ≥ 80% |
| 3. Hardening and visibility | P2-* | Narrow fallback; stats; config checks | — |
| 4. Optional | P3-* | Experiments | Each needs its own evaluation |

---

## P0 — Critical

### P0-1 Respect models pinned by agent definitions; skip teammates and workflow agents

**Current problem.** The router sets `model` whenever the Agent *call* omits one. A hook's `model` outranks the agent definition's own model, so:
- a plugin or user agent defined with `model: opus` (or `haiku`) is silently re-routed;
- teammates and workflow agents are routed;
- a workflow agent may be classified on a placeholder prompt.

**Evidence.**
- FACT: `AgentSpawnInput.model` docs ("undefined lets the agent's own model, then the parent's, decide"), `isTeammate`, `workflow`, `prompt` placeholder note in `.claude-plugin/types/claude-code/index.d.ts:261-409`.
- FACT: the code never reads `subagentType` (`hooks/register.ts:221-233`).

**Proposed solution.**
- New option `routeAgentTypes: string[]`, default `["general-purpose"]`; `"*"` restores today's behaviour.
- In `agent.spawn`, pass through when the type is not listed, or when `e.isTeammate` or `e.workflow` is set.
- Use `e.fork` instead of `subagentType === 'fork'`.
- Files:
  - `hooks/register.ts`: the guard at line 223.
  - `src/config.ts`: parse and validate an array of strings.
  - `.claude-plugin/plugin.json`: new `userConfig` entry.
  - `README.md`: correct the "explicit selections" claim.

**Expected benefit.** Deliberate model choices are never overridden. Lower blast radius.

**Downside.** Custom agent types without a pinned model stop being routed unless the user lists them.

**Complexity.** Low.

**Dependencies.** None.

**Testing.**
- Integration test (the `claude plugin test` host): a spawn with `subagentType: 'my:reviewer'` keeps `model` undefined; `general-purpose` is routed; `isTeammate: true` and `workflow: {…}` pass through untouched.
- One real session with a plugin agent pinned to `opus`: confirm via `/route history` and the API-reported `message.model`.

**Success measure.** 0 non-listed agent types re-routed in history.

### P0-2 Use the parent model; never route above it without positive evidence

**Current problem.** `e.parentModel` is ignored.
- A Haiku session sends no-evidence tasks *up* to Sonnet: PRIOR measured 5–13× the cost.
- The complex-downgrade guard never sees the parent.

**Evidence.**
- FACT: `hooks/register.ts:233` passes no `currentModel`.
- PRIOR T4.

**Proposed solution.**
- Pass `currentModel: e.parentModel` into `route()`.
- In `src/router.ts`, if the target is *above* `currentModel` and the classification has no positive evidence (keyword `noEvidence` and no judge label), keep the parent.
- Keep the existing guard that a complex task is never *below* the parent.

**Expected benefit.** Removes the "router raises cost" failure mode.

**Downside.** In a Haiku session, a genuinely moderate task with no evidence stays on Haiku. That is acceptable: the user chose Haiku.

**Complexity.** Low.

**Dependencies.** None. It interacts with P1-1: once the judge decides every task, "no positive evidence" becomes "judge failed or timed out".

**Testing.**
- Unit tests in `tests/unit.test.ts` for `route()` with `currentModel` haiku/sonnet/opus × each tier × evidence on/off.
- Integration: parent `claude-haiku-5-5`, task "Reply PONG" → model unchanged.

**Success measure.** No history entry routes above the parent with `noEvidence` and no judge label.

---

## P1 — High impact

### P1-0 Freeze a holdout gate in the test suite (do first; it measures everything else)

**Current problem.** `tests/regression.test.ts:18` asserts ≥95% on the corpus the weights were tuned on. It passes while real accuracy is 63–65%.

**Evidence.** FACT: BENCHMARK §2.1.

**Proposed solution.**
- Move `audit/dataset.cjs` (or a successor) into `tests/benchmark/` and freeze it: hash it in the test.
- Add a *keyword-only* regression test that reports per-tier recall and the weighted error and fails on regression against recorded baselines.
- Store judge labels as fixtures (`audit/results-judge.jsonl`), so hybrid logic can be tested offline without model calls.
- Write a **new** holdout (≥150 items, ideally double-labelled, with some prompts sampled from real redacted history) before tuning anything in P1-1/P1-3. The current audit holdout has now been seen.

**Expected benefit.** Every later change is measured. Overfitting becomes visible.

**Downside.** Label maintenance.

**Complexity.** Low–medium.

**Dependencies.** None. It blocks the acceptance criteria of P1-1 and P1-3.

**Success measure.** CI fails on a deliberate regression (for example, removing a rule).

### P1-1 Invert the architecture: judge-first, downgrade allowed, keywords as a high-precision floor

**Current problem.** Keyword-first, raise-only. The regex keeps a veto. The judge runs only where the regex is unsure, and its *simple* verdicts are thrown away.

**Evidence (FACT, holdout).**

| | Accuracy | Notes |
|---|---|---|
| Shipped hybrid | 65% | simple recall 21%; 19/19 simple verdicts discarded |
| Shipped judge prompt alone | 85% | p = 0.0015 vs the hybrid |
| Judge on every task, still raise-only | 65% | the judge isn't the problem, the combination is |
| Alternative judge-first | 95% | p = 8×10⁻⁶ vs the hybrid |

**Proposed solution** (`hooks/register.ts` `classifyTask`; `src/classifier.ts` exports a narrowed "floor" function):
1. Always ask the judge, unless the model is already decided (override, explicit model, non-routed agent type).
2. The final tier is the judge's label. Then apply a **floor** from a *small, high-precision* subset of keyword rules: unambiguous security/concurrency/data-integrity terms → at least moderate. Do **not** floor to complex from keywords: complex precision collapses on everyday words (`audit/probe-collisions.cjs`).
3. Judge failed or timed out → today's keyword tier (fail safe), with P0-2's parent cap.
4. Remove the "no simple evidence → moderate" default from the judged path. Keep it only for the keyword fallback.

**Expected benefit (from the benchmark, to be re-verified on the new holdout):**
- simple recall from about 21% to at least 80%;
- spend from about 124% to about 90% of all-Sonnet on this mix;
- complex recall kept at 95–100%.

**Downside.**
- Every routed spawn pays judge latency: about 2 s median today, less with P1-2.
- Under-routing becomes possible: E's 4 holdout errors were moderate → simple analysis briefs. P1-3 targets those.

**Complexity.** Medium.

**Dependencies.** P1-0 (measurement) and P1-2 (latency) first.

**Testing.**
- Offline replay of stored judge labels through the new combination.
- Integration tests for: judge simple → haiku; judge timeout → keyword tier; floor raises "simple" on an auth-bypass task.
- Then a **real** run on the new holdout.

**Acceptance (new holdout):**
- weighted error ≤ 0.20;
- complex under-routing = 0;
- moderate → simple ≤ 5%;
- simple recall ≥ 80%;
- spend below all-Sonnet.

### P1-2 Bound judge latency and cost: `effort: 'low'`, shorter timeout, abort-safe fallback

**Current problem.**
- 6.7% of judge calls timed out at 15 s.
- p90 was 4.7 s.
- Billed output reached 290 tokens with `maxTokens: 5`, from adaptive thinking.

**Evidence.** FACT: BENCHMARK §3.1.

**Proposed solution.**
- In `hooks/register.ts:63-66`, add `effort: 'low'` (supported by `ModelCompleteRequest`).
- Lower `timeoutMs` to about 5,000. On timeout, use the fallback tier (already handled).
- Record `timedOut` in history.

**Expected benefit.** HYPOTHESIS: most of the tail and the timeouts disappear; median closer to 1 s.

**Downside.** Low effort *might* lower label quality.

**Complexity.** Very low.

**Dependencies.** None.

**Testing.** A real 120-call re-run of `audit/run-judge.cjs` with `effort: 'low'`.

**Acceptance.** p90 < 2.5 s; timeouts < 1%; accuracy on the same set within 2 points of the run without `effort`.

### P1-3 Revise the judge prompt (`src/llm.ts`)

**Current problem.**
- "When unsure … answer the higher one" biases upward.
- No guidance for read-only work: search, list, summarise, run and report.
- Explicit in-text model requests are ignored.
- Analysis briefs ("audit dependencies", "explain hotspots") get mistaken for lookups when downgrades are allowed.

**Evidence.**
- FACT: 6 simple → moderate with the shipped prompt alone.
- The alternative prompt removed them but produced 4 moderate → simple on analysis briefs.

**Proposed solution.**
- Start from the audit's alternative prompt (`audit/judgebench/hooks/register.ts`, `ALT_SYSTEM`), drop the confidence word (it measured no help), and add:
  - "analysis, audits, reviews and explanations that require judgement are at least moderate";
  - "a task that names a model or says 'cheapest' or 'strongest' follows that request".
- Map model names in replies (`haiku`/`sonnet`/`opus` → tier) in `parseJudge`.
- Pass `subagentType` to the judge as context.

**Expected benefit.** Closes E's remaining error class.

**Downside.** Prompt tuning risks overfitting. Validate only on the new holdout.

**Complexity.** Low.

**Dependencies.** P1-0's new holdout.

**Success measure.** Moderate → simple ≤ 5% with no loss of simple recall.

---

## P2 — Medium impact

| ID | Problem (evidence) | Change (files) | Benefit / downside | Complexity | Test / success measure |
|---|---|---|---|---|---|
| P2-1 | The no-response fallback fires on any null response, and a subagent stays on the fallback model for life (FACT, `register.ts:347-369`) | Re-run only when the request named a model the router assigned **and** the debug signal or engine chunk indicates model unavailability where available; otherwise re-run on the same model once. Re-run complex tasks on `models.complex`'s fallback, not the session model | Fewer silent downgrades / slightly more code | Medium | Simulated: overload-shaped failure on a routed Opus agent → not moved to Sonnet |
| P2-2 | Guard wraps any subagent on any once-routed model (FACT, `register.ts:317`) | Track routed **agentIds** (from the spawn result), not model names | Precise scope | Low | Integration: an explicit-sonnet subagent is not wrapped |
| P2-3 | No aggregate view; the router cannot show whether it saves money | `/route stats`: counts by tier and model, judge agreement, timeouts, and an estimated cost vs a "parent model" counterfactual from logged tokens and a price table in config (`src/logger.ts`, `src/override.ts`) | Makes P1 measurable in real use / price table can go stale (make it config, not code) | Medium | Unit tests on formatting; manual check against `total_cost_usd` |
| P2-4 | Inverted tier configs accepted; the judge silently becomes `simpleModel` (FACT, `config.ts`) | Warn when `modelRank(simple) > rank(moderate) > rank(complex)` is violated; add `judgeModel` (default `haiku`) | Fewer foot-guns | Low | Unit tests |
| P2-5 | `.catch` calls `next(e)` without `next.called`; dead spawn retry (FACT, `register.ts:240-251,270`) | `.catch(($, e, next) => next.called ? undefined : next(e))`; remove the unreachable retry or document it | Removes a theoretical double-spawn path | Very low | Existing tests plus one throwing-hook test |
| P2-6 | Module-global `runtime` state (unresolved R2) | Move `historyKey`, `allowlist` and `lastMainModel` into the per-session atom | Correct under multi-session hosts / none | Low | Integration test with two `session.start`s |
| P2-7 | Keyword collisions (FACT, 19/21 probes) | Only if keywords remain decisive anywhere: drop `parallel`, `atomic`, `at the same time`, `scalable`, `trade-offs`, bare `leak`, bare `rollback`, `transactions`, `permissions`, `password` from weight ≥3 rules; stop "typo" from halving data-integrity/security weights; cap the file-count signal at moderate | Fewer false Opus routes / each regex change risks new misses; **after P1-1 most of this becomes moot** | Low | `audit/probe-collisions.cjs` plus the holdout gate |
| P2-8 | Header and README drift (2.1.317, "explicit selections") | Doc update | Accuracy | Trivial | — |

---

## P3 — Optional / experimental

| ID | Idea | Why it might help | Status |
|---|---|---|---|
| P3-1 | **Effort routing instead of (or alongside) model routing.** `turn.step` exposes a rewritable `effort` | Same model keeps its cache; the skill guidance suggests lower effort on a strong model often rivals a weaker model | HYPOTHESIS: needs a task-success eval |
| P3-2 | Outcome feedback: log a cheap success signal (a re-spawn of the same task, a user override after a routed answer) and report the misroute rate | Closes the loop; needs nothing more than history | HYPOTHESIS |
| P3-3 | Cache the judge result per normalized task text within a session | Parallel or duplicate spawns skip a call | Low value: judge cost is negligible |
| P3-4 | Task-success benchmark: actually run a sample of holdout tasks on Haiku vs Sonnet in a fixture repo | The only way to validate the labels' "cheapest reliable tier" assumption | Recommended before any claim about savings; est. a few dollars |

---

## Do NOT implement

| Idea | Why not |
|---|---|
| More regex rules or weight tuning | 63% after extensive tuning; each fix creates new collisions; the judge already outperforms it |
| A trained local ML classifier (embeddings + logistic regression) | Needs thousands of labelled real tasks you don't have; a $0.00003 LLM call already reaches 85–95% |
| Multi-judge ensembles or a Sonnet judge | Adds latency and cost for at most a few points; judge accuracy is not the bottleneck, the combination rule is |
| Confidence-gated escalation using the judge's self-reported confidence | Measured: no help (G vs E, p = 0.004) |
| Re-enabling main-loop routing by default | Per-switch cache rewrites plus PRIOR quality regression; the benefit is unproven |
| Hard-coding dollar prices in source | They go stale (Opus 5.5 is already priced differently from Opus 5); keep them in config if P2-3 is built |

---

## Testing requirements (all phases)

1. `claude plugin test .`, `tsc -p .` and `claude plugin validate .` stay green.
2. The frozen holdout gate (P1-0) passes, with metrics compared against stored baselines.
3. Each P0/P1 item adds its integration tests in the `claude plugin test` host (the engine stubbed, as today).
4. Any judge or prompt change gets a real re-run of `audit/run-judge.cjs` (about $0.01 per 240 calls) before merge, with results committed.
5. One real Claude Code session per release: a simple, a moderate, a complex and a pinned-agent-type spawn, verified by the API-reported `message.model`.
