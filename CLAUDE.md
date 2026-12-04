# Automatic Model Router

Claude Code mod (plugin) that picks Haiku, Sonnet or Opus per task by complexity. TypeScript, no runtime dependencies. `README.md` is the full spec; this file is the short version for working in the repo.

## Commands

- `claude plugin test .` — the automated suite (simulated engine, no model calls). Run after any change to `src/` or `hooks/`.
- `npx tsc -p .` — typecheck (~2 s). Needs `.claude-plugin/types/`, which the engine writes the first time it loads the mod.
- `claude plugin validate .` — manifest check after editing `.claude-plugin/plugin.json`.
- `tests/real/*.cjs` and `audit/**/*.cjs` make **real model calls and cost tokens**. Don't run them unless asked. On Git Bash set `MSYS_NO_PATHCONV=1` first, or `/route …` gets rewritten into a path.

## Layout

- `hooks/register.ts` — engine wiring only. Keep logic out of it.
- `src/llm.ts` judge prompt + strict JSON parsing · `src/classifier.ts` safety floors, judge+floor combination, keyword fallback · `src/router.ts` tier → model rules · `src/config.ts` defaults/validation · `src/override.ts` `/route` parsing · `src/logger.ts` redaction + history format · main session: `src/main.ts` per-message decision · `src/cost.ts` cache-aware switching estimate · `src/signals.ts` follow-up/pushback/breakage · `src/caution.ts` caution after a miss.
- Tests: `unit`, `p0` (agent-type allowlist, parent cap, cost policy), `integration`, `regression` (one test per QA bug), `judge-first` (Phase 2), `main-session` (pure main-session modules), `main-session-integration` (main-session wiring).

## Invariants — don't break these without being asked

These have been changed and reversed before; check the tests before touching them.

- **Judge-first.** Every routed subagent task without an override or explicit model goes to the judge once. A main-session message goes to the judge unless a follow-up, an escalation, a complex floor, or a converged decision already settles its model, and the skip is logged with its reason. The judge's tier stands, up *or* down.
- **Safety floors only raise.** A small set of high-precision phrases sets a floor: complex for severe security work (auth bypass, privilege escalation, RCE, security review/audit), races/deadlocks, data loss/double charge and exactly-once/split-brain; only moderate for a vulnerability class named on its own (injection, XSS/CSRF/SSRF, path traversal, vulnerabilities). Broad words ("auth", "database") are not floors. A floor word inside a cosmetic edit doesn't bind.
- **Fallback is labelled.** Judge timeout/failure/bad JSON → keyword classifier, logged as `FALLBACK to keywords: <why>`. Never make a fallback look like a judge verdict.
- **Cost policy, no Opus floor.** The parent model is not a floor: an Opus parent still sends simple work to Haiku. Complex work is never moved below Opus or below the parent's model.
- **Parent cap.** A subagent rises above its parent only as far as positive evidence supports. No evidence (no judge verdict *and* no keyword hit) → stays on the parent's model.
- **Overrides and explicit models are authoritative.** `/route <model>` and an Agent call's `model` are never capped or raised.
- **Never routed:** forks, teammates, workflow agents, resumed agents, and agent types outside `routeAgentTypes`. They skip the judge too.
- **Fail-open.** A throwing hook must leave the request exactly as Claude Code would have run it.
- **Main session: down only when it pays.** Moving up a tier always happens; moving down happens only when the cache-cost estimate over `switchHorizon` turns is strictly lower (a tie stays). The session model is not a floor.
- **Signals never alter tools.** The `tool.call` observer only reads main-session results; interrupts, denials and read-only tools never count as breakage.
- **No duplicate output.** The unavailable-model re-run happens only before any output streams, and never after a user interrupt.

## Benchmark data is frozen

`audit/phase2/` items, labels, raw generations and `results/` back the accuracy claims in `PHASE2_REPORT.md`. A project hook blocks edits to them. `tests/holdout2.ts` is measurement-only: never tune the classifier or judge prompt against it. If the judge prompt or floors change, re-run `audit/phase2` (costs tokens) rather than editing results.

## When behaviour changes, also update

README options table, architecture diagram and routing rules · `userConfig` descriptions in `.claude-plugin/plugin.json` · the `/route status` text · the README test count. These drifted out of sync last time.
