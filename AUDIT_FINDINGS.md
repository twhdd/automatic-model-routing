# Audit Findings — concise list

Commit `7140de7`, 2026-11-05.
- **FACT**: verified in this audit.
- **INFERENCE**: supported by the evidence.
- **HYPOTHESIS**: needs a test.
- **PRIOR**: from `TESTING_REPORT.md`, not re-run here.

Details and evidence are in `AUDIT_REPORT.md`; the numbers are in `BENCHMARK_REPORT.md`.

## Confirmed bugs

| # | Severity | Finding | Where | Tag |
|---|---|---|---|---|
| B1 | **P0** | A model pinned in an **agent definition** (plugin or user agent with `model:`, built-in types with their own model) is overwritten. The router sets `model` whenever the Agent *call* named none, and a hook's `model` outranks the definition | `hooks/register.ts:227-233`, `src/router.ts:57` | FACT (API contract + code) |
| B2 | **P0** | Simple tasks without a listed keyword can never be routed to Haiku ("no simple evidence → moderate"). The judge cannot correct this because it can only raise | `src/classifier.ts:145`, `hooks/register.ts:71` | FACT (code, benchmark, live history: judge "simple" → ran on Sonnet) |
| B3 | P1 | Confident keyword errors bypass the judge. The judge is gated on the classifier's own uncertainty, so collisions and masked risk ("Fix the typo in the isolation level that lets two transfers overdraw …" → simple → Haiku) never get a second opinion | `hooks/register.ts:58` | FACT (probes) |
| B4 | P1 | `parentModel` is ignored. Subagents are routed above the parent (Haiku session → Sonnet subagents), and the complex-downgrade guard never compares against the parent | `hooks/register.ts:233` | FACT (code); PRIOR (5–13× cost in a Haiku session) |
| B5 | P1 | Teammates and workflow agents are routed. A workflow agent's prompt can be a placeholder, so it is classified on placeholder text | `hooks/register.ts:223` | FACT (API contract + code) |
| B6 | P2 | Any no-response end of a routed request (not only an unknown model) re-runs on the session model, and a subagent then stays on it for life. Can silently move a complex task from Opus to Sonnet | `hooks/register.ts:347-369` | FACT (code) |
| B7 | P2 | The fallback guard wraps every subagent whose model equals *any* model the plugin ever assigned, including subagents the caller explicitly placed on that model | `hooks/register.ts:317` | FACT (code) |
| B8 | P2 | Keyword collisions on everyday words (`parallel`, `atomic`, `scalable`, `trade-offs`, `leak`, `root cause`, `migrate`, `transactions`, `rollback`, `permissions`, `password`, `format`, `background`, `table`); six or more file names → Opus regardless of the task | `src/classifier.ts:34-65,117` | FACT (`audit/probe-collisions.cjs`: 19/21) |
| B9 | P3 | Tier models are not validated for order. An inverted config defeats the complex-downgrade guard. The judge silently becomes whatever `simpleModel` is | `src/config.ts:116-144`, `hooks/register.ts:60` | FACT |
| B10 | P3 | The `agent.spawn` `.catch` calls `next(e)` without `next.called`. The spawn re-try after a throw is dead code per the PRIOR evidence that the engine refuses a second `next` | `hooks/register.ts:240-251,270` | FACT (code), INFERENCE (effect) |

## Risks

- **R1.** The no-response fallback depends on an undocumented failure shape (`stopReason` and `usage` both null), verified only on 2.1.318. The API is marked EARLY ACCESS. *(FACT)*
- **R2.** Module-global `runtime` state (history key, allowlist, last main model) is wrong if one plugin instance serves several sessions. The docs don't say whether it can. *(unresolved)*
- **R3.** History writes from two processes in the same project are not coordinated. *(HYPOTHESIS: lost entries)*
- **R4.** The judge receives up to 4,000 unredacted characters (same provider and account); history is redacted. *(FACT)*
- **R5.** `tests/regression.test.ts:18` asserts ≥95% on the corpus the weights were tuned on, which gives false confidence. *(INFERENCE)*

## Technical debt

- Hand-tuned regex weights with interacting caps and guards: hard to reason about; every fix risks a new collision.
- No aggregate observability: no `/route stats`, no judge-vs-final agreement rate, no dollar estimate.
- The README promises that "explicit selections" are respected; this holds only for the Agent call's `model` parameter.
- Header comment says "verified in the 2.1.317 type declarations"; the types are now 2.1.318.

## Measured weaknesses (benchmark, holdout n = 80; FACT)

- The shipped hybrid is right 65% of the time (keywords alone: 63%).
- Simple recall is 21%; 22 of its 28 misses are simple tasks sent to Sonnet. That includes "Use haiku to …" and "use the cheapest model".
- Spend is about 124% of no-router (all-Sonnet), as a price-ratio estimate.
- The shipped judge prompt *alone* beats the shipped hybrid: 85%, p = 0.0015.
- The judge's *simple* verdicts were discarded 19 of 19 times.
- Judge latency: median 1.6 s, p90 4.7 s, **6.7% timeouts at 15 s**.
- Output tokens exceed `maxTokens` (up to 290 with a cap of 5): adaptive thinking is not controlled.
- The judge's self-reported confidence did not improve routing (variant G vs E, p = 0.004).

## Unresolved questions

1. Which agent types in your sessions carry their own `model`, and how often are they spawned? This decides how much B1 costs today.
2. Is a plugin module instance per session or per process in the desktop app (R2)?
3. Does the quality of Haiku subagent output hold on real *brief-style* read-only tasks? The benchmark measures classification against labels, not task success on Haiku.
4. Does spreading subagents across three models lose measurable cache reuse in long sessions?
