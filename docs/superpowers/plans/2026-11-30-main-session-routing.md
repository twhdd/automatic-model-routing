# Main-Session Routing with Cost-Aware Switching — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Route each of the owner's own messages to the cheapest model that can handle it. Switch down only when the cache cost pays off, and recover from cheap-model mistakes using free signals.

**Architecture:** New pure modules in `src/`:
- `cost.ts`: the switching cost estimate;
- `signals.ts`: follow-ups, pushback and breakage;
- `caution.ts`: per-session caution;
- `main.ts`: the main-session decision.

`hooks/register.ts` only wires them into the existing `turn.start` / `turn.step` / `turn.complete` hooks and a new `tool.call` observer. The judge is shared with helpers and gains one `pushback` field.

**Tech Stack:** TypeScript 5.8 (strict, `noUncheckedIndexedAccess`), Claude Code mod API (`claude-code` module, 2.1.317+ types), tests via `claude-code/testing` run by `claude plugin test .`.

**Spec:** `docs/superpowers/specs/2026-11-30-main-session-routing-design.md`. Read it before starting. Section numbers below (§) refer to it.

## Global Constraints

- `hooks/register.ts` is wiring only; every decision lives in a pure `src/` module with unit tests.
- Every new hook fails open: on any error the request, tool result or turn continues exactly as the engine had it.
- No request is re-run after output has streamed or after an interrupt (existing invariant). Mid-turn escalation only changes the model of *later* requests in the turn.
- `routeMainLoop` default stays `false`. Turn it on in the owner's settings only after Task 9 passes.
- New option defaults (§5.7): `notify` `status` · `costAwareSwitching` `true` · `switchHorizon` `3` (1–10) · `cacheTtlMinutes` `60` · `cautionCleanTurns` `5` · `priceWeights` built-in.
- Price defaults (§3), $/MTok:
  - Haiku: input 0.10, output 0.50; above a 100K-token prompt, 0.50 / 2.50.
  - Sonnet: 2 / 10.
  - Opus: 4 / 20.
  - Cache write 1.25× input, cache read 0.05× input.
- Before-data defaults (§5.2): requests per turn `k` = 4, output per request `O` = 800, growth `Δ` = 0. Running averages use EMA with α = 0.3.
- A tie in the cost check is not cheaper: stay.
- `audit/phase2/` is frozen, and a project hook blocks writes there. New benchmark data and results go in `audit/phase3/`.
- Real-model scripts (`tests/real`, `audit/**`) cost tokens: ask the owner before each run.
- After every task: `npx tsc -p .` passes and `claude plugin test .` passes with no previously passing test failing.

## Review Focus

1. **First message of a session.** There are no usage stats and no previous message yet. It routes by tier alone, with no cost check, no follow-up inheritance and no crash. Pinned in Task 6.
2. **Unknown model families** (gateway ids, `fable`, full ids without a family). The cost check passes them through, so they route by tier as today, and nothing throws. Pinned in Task 2.
3. **Several tools erroring in one turn.** Parallel or repeated failures in one turn escalate at most one tier, not one per error. Pinned in Task 7.
4. **Hot reload mid-session.** Module memory resets, but caution stored in `$.state` survives, and routing falls back to tier-only until new usage arrives. Pinned in Task 7.
5. **Messages that are both short and negative** ("no, the second one"). Pushback wins over follow-up. Non-English or code-only messages are neither. Pinned in Task 3.

---

### Task 0: Branch and baseline

**Files:** none changed.

- [ ] **Step 1:** Ask the owner how to handle the existing uncommitted Phase 1/2 work and setup files (`git status` shows them). Recommended: one baseline commit on a new branch, so this feature's commits are reviewable on their own.
- [ ] **Step 2:** `git switch -c feat/main-session-routing`, then commit the baseline as the owner decides. The commit message ends with the attribution trailer from the session's system reminder.
- [ ] **Step 3:** Run `npx tsc -p .` and `claude plugin test .`. Expected: both pass (169 tests). Record the count; it is the regression baseline.

---

### Task 1: Cost module

**Files:**
- Create: `src/cost.ts`
- Test: `tests/main-session.test.ts` (new file, `describe('cost')`)

**Interfaces:**
- Produces:

```ts
export type Family = 'haiku' | 'sonnet' | 'opus'
export interface ModelPrice { input: number; output: number; inputAbove100k?: number; outputAbove100k?: number }
export interface PriceTable { prices: Record<Family, ModelPrice>; cacheWrite: number; cacheRead: number }
export const DEFAULT_PRICES: PriceTable
export function parsePriceWeights(v: unknown): PriceTable | undefined   // JSON string or object; undefined if invalid
export function familyOf(model: string): Family | undefined           // alias or full id containing the family name
export interface WarmState { lastUsedMs: number; contextTokens: number }
export interface ConvStats {
  contextTokens?: number          // last main request's input + cache_read + cache_write
  requestsPerTurn: number         // EMA, starts 4
  outputPerRequest: number        // EMA, starts 800
  growthPerRequest: number        // EMA, starts 0
  warm: Partial<Record<Family, WarmState>>
}
export const EMPTY_STATS: ConvStats
export interface RequestUsage { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null }
export function recordRequest(s: ConvStats, model: string, u: RequestUsage, nowMs: number): ConvStats
export function recordTurnEnd(s: ConvStats, requestsInTurn: number): ConvStats
export function estimateTurns(f: Family, s: ConvStats, nowMs: number, ttlMs: number, horizon: number, p: PriceTable): number
/** True when moving from `from` to the lower model `to` is cheaper over the horizon; true when either family is unknown or contextTokens is unset. */
export function cheaperToSwitch(from: string, to: string, s: ConvStats, nowMs: number, ttlMs: number, horizon: number, p: PriceTable): boolean
```

- [ ] **Step 1: Write the failing tests.** The §5.2 table values (k = 4, O = 800, Δ = 0, H = 3) are the expectations:

```ts
const NOW = 1_000_000, TTL = 3_600_000
const stats = (ctx: number, warmFamily: Family): ConvStats =>
  ({ ...EMPTY_STATS, contextTokens: ctx, warm: { [warmFamily]: { lastUsedMs: NOW - 1000, contextTokens: ctx } } })
const near = (a: number, b: number) => expect(Math.abs(a - b) < 0.001).toBe(true)

describe('cost', () => {
  test('§5.2 table: warm Sonnet 80K → Haiku switches', () => {
    const s = stats(80_000, 'sonnet')
    near(estimateTurns('sonnet', s, NOW, TTL, 3, DEFAULT_PRICES), 0.192)
    near(estimateTurns('haiku', s, NOW, TTL, 3, DEFAULT_PRICES), 0.019)
    expect(cheaperToSwitch('sonnet', 'haiku', s, NOW, TTL, 3, DEFAULT_PRICES)).toBe(true)
  })
  test('§5.2 table: warm Opus 80K → Sonnet stays (tie), switches at H=4', () => {
    const s = stats(80_000, 'opus')
    expect(cheaperToSwitch('opus', 'sonnet', s, NOW, TTL, 3, DEFAULT_PRICES)).toBe(false)
    expect(cheaperToSwitch('opus', 'sonnet', s, NOW, TTL, 4, DEFAULT_PRICES)).toBe(true)
  })
  test('§5.2 table: warm Opus 20K → Sonnet switches', () =>
    expect(cheaperToSwitch('opus', 'sonnet', stats(20_000, 'opus'), NOW, TTL, 3, DEFAULT_PRICES)).toBe(true))
  test('§5.2 table: Haiku above 100K uses the high tier and still switches', () => {
    const s = stats(150_000, 'sonnet')
    near(estimateTurns('sonnet', s, NOW, TTL, 3, DEFAULT_PRICES), 0.276)
    near(estimateTurns('haiku', s, NOW, TTL, 3, DEFAULT_PRICES), 0.159)
  })
  test('a cache older than the TTL counts as cold', () => {
    const s = { ...stats(80_000, 'opus'), warm: { opus: { lastUsedMs: NOW - TTL - 1, contextTokens: 80_000 } } }
    expect(estimateTurns('opus', s, NOW, TTL, 3, DEFAULT_PRICES)).toBeGreaterThan(estimateTurns('opus', stats(80_000, 'opus'), NOW, TTL, 3, DEFAULT_PRICES))
  })
  test('unknown family or no data → switch (tier routing)', () => {
    expect(cheaperToSwitch('fable', 'haiku', stats(80_000, 'sonnet'), NOW, TTL, 3, DEFAULT_PRICES)).toBe(true)
    expect(cheaperToSwitch('claude-gateway-x', 'sonnet', stats(80_000, 'opus'), NOW, TTL, 3, DEFAULT_PRICES)).toBe(true)
    expect(cheaperToSwitch('opus', 'sonnet', EMPTY_STATS, NOW, TTL, 3, DEFAULT_PRICES)).toBe(true)
  })
  test('recordRequest sets context and warm state; recordTurnEnd moves the k average', () => {
    const s1 = recordRequest(EMPTY_STATS, 'claude-sonnet-5-5', { input_tokens: 1000, output_tokens: 500, cache_read_input_tokens: 40_000, cache_creation_input_tokens: 2000 }, NOW)
    expect(s1.contextTokens).toBe(43_000)
    expect(s1.warm.sonnet).toEqual({ lastUsedMs: NOW, contextTokens: 43_000 })
    near(recordTurnEnd(s1, 10).requestsPerTurn, 4 + 0.3 * (10 - 4))
  })
  test('familyOf', () => {
    expect([familyOf('haiku'), familyOf('claude-opus-5-5'), familyOf('fable'), familyOf('x')]).toEqual(['haiku', 'opus', undefined, undefined])
  })
})
```

- [ ] **Step 2: Run the tests.** Expected: FAIL, module not found.
- [ ] **Step 3: Implement.** Follow the §5.2 formula. The first request after a switch is warm (`C_m × read + (C − C_m) × write`) or cold (`C × write`). Each of the remaining `H × k − 1` requests costs `C × read + Δ × write`. Every request adds `O × out`. Prices are per token = $/MTok ÷ 1e6. Haiku's `*Above100k` prices apply when `C > 100_000`. "Warm" means `nowMs − lastUsedMs < ttlMs` **and** the current context ≥ the warm context. `cheaperToSwitch` uses strict `<`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(cost): cache-aware switching estimate`.

---

### Task 2: Config options

**Files:**
- Modify: `src/config.ts` (`RouterConfig`, `DEFAULT_CONFIG`, `parseConfig`)
- Modify: `.claude-plugin/plugin.json` (`userConfig`)
- Test: `tests/unit.test.ts` (new `describe('config: main-session options')`)

**Interfaces:**
- Consumes: `PriceTable`, `DEFAULT_PRICES` and `parsePriceWeights` from Task 1.
- Produces: on `RouterConfig`:
  - `notify: 'status' | 'toast' | 'silent'`
  - `costAwareSwitching: boolean`
  - `switchHorizon: number`
  - `cacheTtlMinutes: number`
  - `cautionCleanTurns: number`
  - `prices: PriceTable`

  Option keys: `notify`, `costAwareSwitching`, `switchHorizon`, `cacheTtlMinutes`, `cautionCleanTurns`, `priceWeights`.

- [ ] **Step 1: Write the failing tests**

```ts
describe('config: main-session options', () => {
  test('defaults', () => {
    const { config, warnings } = parseConfig({})
    expect(config.notify).toBe('status')
    expect(config.costAwareSwitching).toBe(true)
    expect(config.switchHorizon).toBe(3)
    expect(config.cacheTtlMinutes).toBe(60)
    expect(config.cautionCleanTurns).toBe(5)
    expect(config.prices).toEqual(DEFAULT_PRICES)
    expect(config.routeMainLoop).toBe(false)
    expect(warnings).toEqual([])
  })
  test('valid values are taken', () => {
    const { config } = parseConfig({ notify: 'toast', costAwareSwitching: false, switchHorizon: 5, cacheTtlMinutes: 5, cautionCleanTurns: 2 })
    expect([config.notify, config.costAwareSwitching, config.switchHorizon, config.cacheTtlMinutes, config.cautionCleanTurns]).toEqual(['toast', false, 5, 5, 2])
  })
  test('out-of-range values fall back with a warning', () => {
    const { config, warnings } = parseConfig({ notify: 'loud', switchHorizon: 0, cacheTtlMinutes: 0, cautionCleanTurns: 99 })
    expect([config.notify, config.switchHorizon, config.cacheTtlMinutes, config.cautionCleanTurns]).toEqual(['status', 3, 60, 5])
    expect(warnings.length).toBe(4)
  })
  test('priceWeights: valid JSON overrides, invalid warns and keeps defaults', () => {
    expect(parseConfig({ priceWeights: JSON.stringify({ ...DEFAULT_PRICES, cacheWrite: 2 }) }).config.prices.cacheWrite).toBe(2)
    const bad = parseConfig({ priceWeights: '{nope' })
    expect(bad.config.prices).toEqual(DEFAULT_PRICES)
    expect(bad.warnings.length).toBe(1)
  })
})
```

- [ ] **Step 2: Run the tests.** Run `claude plugin test .`. Expected: the 4 new tests FAIL (properties undefined).
- [ ] **Step 3: Implement.** Add the fields and defaults. Parse with the existing `bool` / `oneOf` helpers. Add a local `intIn(v, d, min, max, key, w)` helper for the integer ranges: `switchHorizon` 1–10, `cacheTtlMinutes` 1–1440, `cautionCleanTurns` 1–50. `priceWeights` goes through `parsePriceWeights`. In `plugin.json`, add `userConfig` entries with `title`/`description`/`default`, and give `notify` a description listing all three values.
- [ ] **Step 4: Run the tests.** Expected: all pass; `npx tsc -p .` clean.
- [ ] **Step 5: Commit** `feat(config): main-session routing options` (with the trailer).

---

### Task 3: Signals — follow-ups, pushback, breakage

**Files:**
- Create: `src/signals.ts`
- Test: `tests/main-session.test.ts` (`describe('signals')`)

**Interfaces:**
- Produces:

```ts
export function isFollowUp(text: string): boolean                 // ≤ 12 words, approval/continuation/choice; false if isPushback
export function isPushback(text: string, previous?: string): boolean
export function similarity(a: string, b: string): number          // word-set Jaccard on lowercased words, 0..1
export function isTestFailure(toolText: string): boolean
export interface ToolOutcome { tool: string; isError: boolean; text: string; interrupted: boolean; denied: boolean }
export interface BreakageState { lastErrorTool?: string }
export function breakage(state: BreakageState, o: ToolOutcome): { state: BreakageState; broke: boolean }
```

- [ ] **Step 1: Write the failing tests**

```ts
describe('signals', () => {
  test('follow-ups', () => {
    for (const t of ['yes', 'Yes, do it', 'go ahead', 'ok', 'option 2', 'the second one', 'continue', 'sounds good', 'now the other file'])
      expect(isFollowUp(t)).toBe(true)
    for (const t of ['Fix the typo in the README', 'yes but first explain why the cache misses happen on every request after a deploy and what we can do about it'])
      expect(isFollowUp(t)).toBe(false)
  })
  test('pushback', () => {
    for (const t of ['no, that is wrong', "that's not what I asked", "that didn't work", 'still broken', 'try again', 'you misunderstood'])
      expect(isPushback(t)).toBe(true)
    expect(isPushback('Fix the login bug', 'Fix the login bug')).toBe(true)          // repeated question
    expect(isPushback('Notice the login flow', undefined)).toBe(false)               // "no" inside a word
    expect(isPushback('Fix the login bug')).toBe(false)
  })
  test('Review Focus 5: pushback beats follow-up; non-English and code are neither', () => {
    expect(isFollowUp('no, the second one')).toBe(false)
    expect(isPushback('no, the second one')).toBe(true)
    for (const t of ['sí, hazlo', 'const x = 1;']) { expect(isFollowUp(t)).toBe(false); expect(isPushback(t)).toBe(false) }
  })
  test('test failures', () => {
    expect(isTestFailure('Tests: 3 failed, 10 passed')).toBe(true)
    expect(isTestFailure('AssertionError: expected 2 to equal 3')).toBe(true)
    expect(isTestFailure('FAIL  src/cart.test.ts')).toBe(true)
    expect(isTestFailure('All 12 tests passed')).toBe(false)
  })
  test('breakage: twice in a row, test failures, never interrupts/denials/read-only/single error', () => {
    const err = (tool: string, extra: Partial<ToolOutcome> = {}): ToolOutcome => ({ tool, isError: true, text: 'error', interrupted: false, denied: false, ...extra })
    let r = breakage({}, err('Edit')); expect(r.broke).toBe(false)
    r = breakage(r.state, err('Edit')); expect(r.broke).toBe(true)
    expect(breakage({}, { tool: 'Bash', isError: false, text: '2 failed', interrupted: false, denied: false }).broke).toBe(true)
    expect(breakage({ lastErrorTool: 'Bash' }, err('Bash', { interrupted: true })).broke).toBe(false)
    expect(breakage({ lastErrorTool: 'Bash' }, err('Bash', { denied: true })).broke).toBe(false)
    expect(breakage({ lastErrorTool: 'Grep' }, err('Grep')).broke).toBe(false)
    const ok = breakage({ lastErrorTool: 'Edit' }, { tool: 'Edit', isError: false, text: 'ok', interrupted: false, denied: false })
    expect(ok.state.lastErrorTool).toBeUndefined()
  })
})
```

- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Word lists from §5.3 and §5.3a. Match whole words or phrases at the start of the message (`^\s*(no|wrong)\b`, …), so "Notice" doesn't match "no".
  - The repeat rule is `similarity ≥ 0.8`.
  - `isTestFailure` uses test-runner phrasing only (`\b\d+ failed\b`, `^FAIL\s`, `AssertionError`, `Tests? failed`). Don't match a bare "error".
  - Counted tools are `Edit`, `Write`, `NotebookEdit`, `Bash` and `PowerShell`. A test failure in Bash/PowerShell output counts even without `isError`.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(signals): follow-up, pushback and breakage detection`.

---

### Task 4: Caution state

**Files:**
- Create: `src/caution.ts`
- Modify: `types/index.d.ts` (`RouterSession` gains `caution?: Caution`)
- Test: `tests/main-session.test.ts` (`describe('caution')`)

**Interfaces:**
- Produces:

```ts
export interface Caution { level: 0 | 1; cleanTurns: number }
export const NO_CAUTION: Caution
export function onMiss(c: Caution): Caution                          // { level: 1, cleanTurns: 0 }
export function onCleanTurn(c: Caution, relaxAfter: number): Caution  // level 1 → counts up; at relaxAfter → NO_CAUTION
export function applyCaution(t: Tier, c: Caution): Tier               // simple → moderate when level 1
```

- [ ] **Step 1: Write the failing tests**

```ts
describe('caution', () => {
  test('a miss raises simple to moderate; moderate and complex unchanged', () => {
    const c = onMiss(NO_CAUTION)
    expect([applyCaution('simple', c), applyCaution('moderate', c), applyCaution('complex', c)]).toEqual(['moderate', 'moderate', 'complex'])
    expect(applyCaution('simple', NO_CAUTION)).toBe('simple')
  })
  test('relaxes after N clean turns; a new miss resets the count', () => {
    let c = onMiss(NO_CAUTION)
    for (let i = 0; i < 4; i++) c = onCleanTurn(c, 5)
    expect(c.level).toBe(1)
    c = onCleanTurn(c, 5)
    expect(c).toEqual(NO_CAUTION)
    c = onCleanTurn(onMiss(onCleanTurn(onMiss(NO_CAUTION), 5)), 5)
    expect(c).toEqual({ level: 1, cleanTurns: 1 })
  })
})
```

- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement** per the interfaces above.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(caution): per-session caution after a miss`.

---

### Task 5: Judge `pushback` field

**Files:**
- Modify: `src/llm.ts` (`JUDGE_SYSTEM`, `JudgeVerdict`, `parseJudge`)
- Test: `tests/judge-first.test.ts` (extend the parse tests)

**Interfaces:**
- Produces: `JudgeVerdict = { tier: Tier; reason: string; pushback: boolean }`. A missing or non-boolean `pushback` reads as `false`, so older replies still parse.

- [ ] **Step 1: Write the failing tests**

```ts
test('parseJudge reads pushback; missing or non-boolean is false', () => {
  expect(parseJudge('{"tier":"simple","reason":"r","pushback":true}')?.pushback).toBe(true)
  expect(parseJudge('{"tier":"simple","reason":"r"}')?.pushback).toBe(false)
  expect(parseJudge('{"tier":"simple","reason":"r","pushback":"yes"}')?.pushback).toBe(false)
})
test('the judge prompt asks for pushback in its JSON', () => {
  expect(JUDGE_SYSTEM).toContain('"pushback"')
})
```

- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement.**
  - Add one line to `JUDGE_SYSTEM` before the JSON line: `pushback = true only when the task says the previous answer was wrong, did not work, or repeats a request that was not met.`
  - Change the JSON line to `{"tier":"simple|moderate|complex","reason":"at most 12 words","pushback":false}`.
  - `parseJudge` stays strict about `tier`.
- [ ] **Step 4: Run the tests.** Expected: PASS. Any existing test that asserts the exact old reply format gets the new field added; no other change to it.
- [ ] **Step 5: Commit** `feat(judge): pushback field in the judge reply`. Note in the commit body that the Task 9a re-run is required before release.

---

### Task 6: Main-session decision (pure)

**Files:**
- Create: `src/main.ts`
- Test: `tests/main-session.test.ts` (`describe('main decision')`)

**Interfaces:**
- Consumes: `route`, `Decision` (src/router.ts); `classify`, `applyJudge`, `safetyFloor` (src/classifier.ts); `cheaperToSwitch`, `ConvStats` (Task 1); `isFollowUp`, `isPushback` (Task 3); `Caution`, `applyCaution` (Task 4).
- Produces:

```ts
export type SkipReason = 'override' | 'follow-up' | 'pushback' | 'breakage' | 'floor' | 'converged'
export interface MainFacts {
  text: string
  previousText?: string
  previousTier?: Tier
  previousModel?: string          // model that answered the previous turn
  breakagePending: boolean
  caution: Caution
  currentModel: string            // the model that answered the last main request (main.lastModel), else $.session.model(): the warm cache is on the model last used
  override?: string
  config: RouterConfig
  allowlist?: readonly string[]
  stats: ConvStats
  nowMs: number
  ttlMs: number
}
export interface MainOutcome { decision: Decision; tier: Tier; skipped?: SkipReason; escalation?: 'pushback' | 'breakage'; followUp: boolean }
export function planMain(f: MainFacts): { judge: false; outcome: MainOutcome } | { judge: true }
export function resolveMain(f: MainFacts, tier: Tier): MainOutcome     // tier = judge verdict with floors already applied, or the keyword fallback tier
export function escalateMain(f: MainFacts, why: 'pushback' | 'breakage'): MainOutcome
export function tierOfModel(model: string | undefined, config: RouterConfig): Tier | undefined
```

Order inside `planMain` (§5.1):
1. override;
2. pushback (word-match) or `breakagePending` → `escalateMain`, only if `previousModel` is below the complex-tier model;
3. follow-up with `previousTier` → that tier;
4. `safetyFloor(text).tier === 'complex'` → complex;
5. convergence: `resolveMain` for all three tiers; if they agree, skip;
6. otherwise `{ judge: true }`.

`resolveMain` applies caution, then `route()`. If the routed model ranks below `currentModel`, `costAwareSwitching` is on and `!cheaperToSwitch(...)`, it keeps `currentModel` and appends `kept <model>: switching costs more` to the reason.

- [ ] **Step 1: Write the failing tests** (`facts()` builds `MainFacts` from `parseConfig({routeMainLoop: true})`, `EMPTY_STATS`, `NO_CAUTION`, current model `claude-opus-5-5`):

```ts
describe('main decision', () => {
  test('Review Focus 1: first message routes by tier, no crash, judge needed', () => {
    expect(planMain(facts({ text: 'Write unit tests for the cart reducer' }))).toEqual({ judge: true })
    expect(resolveMain(facts({ text: 'x' }), 'simple').decision.model).toBe('haiku')
  })
  test('override wins and skips everything', () =>
    expect(planMain(facts({ text: 'no, wrong', override: 'sonnet' }))).toMatchObject({ judge: false, outcome: { skipped: 'override', decision: { model: 'sonnet' } } }))
  test('follow-up inherits the previous tier without the judge', () =>
    expect(planMain(facts({ text: 'yes, do it', previousTier: 'complex', previousModel: 'claude-opus-5-5' })))
      .toMatchObject({ judge: false, outcome: { skipped: 'follow-up', tier: 'complex', followUp: true, decision: { model: 'opus' } } }))
  test('pushback after Haiku escalates to Sonnet; after Opus nothing to escalate', () => {
    expect(planMain(facts({ text: "that didn't work", previousTier: 'simple', previousModel: 'claude-haiku-5-5' })))
      .toMatchObject({ judge: false, outcome: { skipped: 'pushback', escalation: 'pushback', decision: { model: 'sonnet' } } })
    expect(planMain(facts({ text: "that didn't work", previousTier: 'complex', previousModel: 'claude-opus-5-5' }))).toEqual({ judge: true })
  })
  test('pending breakage escalates like pushback', () =>
    expect(planMain(facts({ text: 'carry on with the next file please', breakagePending: true, previousModel: 'claude-sonnet-5-5' })))
      .toMatchObject({ judge: false, outcome: { escalation: 'breakage', decision: { model: 'opus' } } }))
  test('a complex floor skips the judge', () =>
    expect(planMain(facts({ text: 'Fix the race condition in the job queue worker' }))).toMatchObject({ judge: false, outcome: { skipped: 'floor', tier: 'complex' } }))
  test('caution turns a simple verdict into Sonnet', () =>
    expect(resolveMain(facts({ text: 'x', caution: { level: 1, cleanTurns: 0 } }), 'simple').decision.model).toBe('sonnet'))
  test('cost check keeps warm Opus over Sonnet at 80K', () => {
    const stats = { ...EMPTY_STATS, contextTokens: 80_000, warm: { opus: { lastUsedMs: 0, contextTokens: 80_000 } } }
    const o = resolveMain(facts({ text: 'x', stats, nowMs: 1000, ttlMs: 3_600_000 }), 'moderate')
    expect(o.decision.model).toBe('claude-opus-5-5')
    expect(o.decision.reason).toContain('switching costs more')
  })
  test('costAwareSwitching off routes by tier', () => {
    const stats = { ...EMPTY_STATS, contextTokens: 80_000, warm: { opus: { lastUsedMs: 0, contextTokens: 80_000 } } }
    const config = parseConfig({ routeMainLoop: true, costAwareSwitching: false }).config
    expect(resolveMain(facts({ text: 'x', stats, nowMs: 1000, ttlMs: 3_600_000, config }), 'moderate').decision.model).toBe('sonnet')
  })
})
```

- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Implement** per the interfaces and the order above. `tierOfModel` maps a model to the tier whose configured model shares its family (`sameModel` / `familyOf`), otherwise `undefined`. Escalating from `undefined` treats it as simple.
- [ ] **Step 4: Run the tests.** Expected: PASS.
- [ ] **Step 5: Commit** `feat(main): main-session routing decision`.

---

### Task 7: Wiring, display and history

**Files:**
- Modify: `hooks/register.ts` (`turn.start`, `turn.step`, `turn.complete`, new `tool.call`, `announce`, `classifyTask`'s `Judged`)
- Modify: `src/logger.ts` (`RouteLogEntry` fields + `formatEntry`)
- Create: `tests/main-session-integration.test.ts` (engine stub in the style of `tests/judge-first.test.ts`; `turn.step` stub returns `{ …, stopReason: 'end_turn', usage: {...} }`; `tool.call` bottom returns `{ ref, result, text, isError }`)

**Interfaces:**
- Consumes: everything from Tasks 1–6.
- Produces:
  - Module memory `main` in `register.ts`: `{ stats: ConvStats; lastText?; lastTier?; lastModel?; breakagePending: boolean; turnId?; turnRequests: number; turnMiss: boolean; turnEscalated: Map<string, string>; breakage: BreakageState }`.
  - `Judged` gains `pushback?: boolean`.
  - `RouteLogEntry` gains `skippedJudge?: string; escalation?: string; caution?: number; followUp?: boolean; cost?: string`.

Behaviour:
- **`turn.start`:**
  1. Build `MainFacts` with `currentModel = main.lastModel ?? await $.session.model()`. `ttlMs` comes from `promptCacheTtl` in `$.settings.read()` (`'5m'` → 300 000, `'1h'` → 3 600 000), otherwise `cacheTtlMinutes`.
  2. Call `planMain`. If it returns `judge: true`, call `classifyTask` then `resolveMain(f, c.tier)`. If `Judged.pushback` and the previous model is below complex, use `escalateMain(f, 'pushback')` instead.
  3. On any escalation: set `turnMiss = true` and save `onMiss(caution)` to `$.state`.
  4. Set `turnModels`, `announce`, `writeLog` with the new fields.
- **`turn.step`:**
  - Use `main.turnEscalated.get(e.turnId) ?? turnModels.get(e.turnId)`.
  - After `stream.result`, if `usage` is non-null, do `main.stats = recordRequest(...)` and `turnRequests++`.
  - The existing hold-back / re-run logic is unchanged.
- **`tool.call`** (main loop only, `e.agentId === undefined`):
  - `const r = await next(e)`. Then in a `try`, build `ToolOutcome`:
    - `interrupted = next.signal.aborted`;
    - `denied = 'deny' in r`;
    - `isError = !!r.isError`;
    - `text = String(r.text ?? '')`.
  - Run `breakage()`. If `broke`: set `breakagePending = true` and `turnMiss = true`. If the turn's model is below the complex-tier model **and the turn is not already escalated**, set `turnEscalated` to the next tier's model.
  - Always `return r`.
- **`turn.complete`** (main): `recordTurnEnd(stats, turnRequests)`. Save `onCleanTurn` to `$.state` if `!turnMiss`. Set `lastText`, `lastTier`, `lastModel = e.usage?.model`, then reset the per-turn fields. A turn that breaks sets `breakagePending` for the *next* turn; the next `turn.start` consumes and clears it.
- **`announce`:**
  - `notify !== 'silent'` → `$.ui.status(label)`.
  - `notify === 'toast'` and the model differs from the previous main model → `$.ui.toast('→ Haiku: <reason>')`, or for escalations `'↑ Sonnet: you pushed back' | '↑ Sonnet: tests failed'`.
  - The `logLevel: 'debug'` toast stays.
- **`/route auto` and `/route on`** reset `caution` to `NO_CAUTION`.

- [ ] **Step 1: Write the failing integration tests**, one `test(...)` each, all with `{ options: { routeMainLoop: true } }`:
  - `'per-message: simple → haiku on every step of the turn'`
  - `'cost check: warm Opus at 80K keeps Opus for a moderate message'` (feed one prior turn with 80K usage on Opus)
  - `'follow-up "yes, do it" after an Opus turn stays on Opus and makes no judge call'` (assert `requests.length` unchanged)
  - `'pushback after a Haiku turn: next turn on Sonnet, caution saved in state'`
  - `'judge-reported pushback escalates'` (stub judge replies `pushback: true`)
  - `'breakage mid-turn: the same Edit error twice moves later steps of the turn up one tier'`
  - `'Review Focus 3: three tool errors in one turn escalate only one tier'`
  - `'breakage sets the next turn to escalate'`
  - `'interrupted or denied tool calls never count'`
  - `'Review Focus 4: caution in state survives a fresh module (hot reload) and stats reset to tier routing'` (run `session.start` again with new module memory; assert caution is applied)
  - `'notify: status shows the model, toast notes switches only, silent shows nothing'`
  - `'tool.call observer fails open: a throwing analysis still returns the tool result'`
  - `'history records skippedJudge, escalation, followUp and caution'` (via `/route history`)
- [ ] **Step 2: Run the tests.** Expected: the new tests FAIL; all existing tests still pass.
- [ ] **Step 3: Implement** the behaviour above. Keep every decision in `src/`; `register.ts` only gathers facts, calls the modules and writes state.
- [ ] **Step 4: Run the tests.** Run `claude plugin test .` and `npx tsc -p .`. Expected: all pass.
- [ ] **Step 5: Commit** `feat(main-session): wire cost-aware routing, signals and notify`.

---

### Task 8: Docs and the CLAUDE.md amendment

**Files:**
- Modify: `CLAUDE.md` (Invariants: judge-first wording from §6, verbatim)
- Modify: `README.md` (options table, architecture diagram, "How it works" routing rules, a new "Main-session routing" subsection on the cost check, follow-ups, pushback, breakage and caution, the test count)
- Modify: `.claude-plugin/plugin.json` (`routeMainLoop` description: cost-aware switching; still off by default)
- Modify: `hooks/register.ts` (`/route status` lines: notify mode, cost-aware on/off, horizon, TTL, current caution)
- Test: `tests/integration.test.ts` (`/route status` mentions `notify` and `cost-aware`)

- [ ] **Step 1: Write the failing test.** `/route status` output contains `notify: status` and `cost-aware switching: on`.
- [ ] **Step 2: Run the tests.** Expected: FAIL.
- [ ] **Step 3: Update the status text and all the docs listed above.** Make the README test count match the run.
- [ ] **Step 4: Run the tests** and `claude plugin validate .`. Expected: PASS / valid.
- [ ] **Step 5: Commit** `docs: main-session routing, judge-first amendment`.

---

### Task 9: Benchmarks and the go/no-go gate (real model calls — ask the owner before each run)

**Files:**
- Create: `audit/phase3/` with `README.md` (method), `gen-chat.cjs` or the generator prompts, `items.json`, `labels-a.json`, `labels-b.json`, `labels-final.json`, `evaluate.cjs`, `results/`
- Reuse, unmodified: `audit/phase2/run-judge.cjs` and the `audit/phase2/bench` plugin. Pass output paths under `audit/phase3/results/`.

- [ ] **Step 1 (9a, judge re-check):** Re-run the Phase 2 holdout (168 items) with the `new-low` variant, which picks up the Task 5 prompt, into `audit/phase3/results/holdout-v2.jsonl`. Score with a copy of the Phase 2 evaluator in `audit/phase3/evaluate.cjs`. **Pass:** accuracy ≥ 81.9% (83.9% minus 2 points of allowance for run-to-run variation) and complex→simple = 0.
- [ ] **Step 2 (9b, chat-style set):**
  - Two writer subagents, blind to the repo, each write 30 main-session messages. Each set covers follow-ups after hard and easy turns, confirmations, pushback, short hard questions ("why does…"), and plain new tasks. Each message includes a one-line "previous turn" note.
  - Two blind reviewer subagents (Opus and Sonnet) label `tier`, `followUp` and `pushback` from `audit/phase2/LABELING_GUIDE.md` plus a short addendum covering the two new fields.
  - Disagreements are adjudicated into `labels-final.json`, as in Phase 2.
- [ ] **Step 3 (9b, run):** Evaluate the **full main-session decision**, not the judge alone:
  - `planMain` with the previous-turn facts;
  - the judge via `run-judge.cjs` only where `planMain` asks for it;
  - then `resolveMain`.

  Report tier accuracy, complex→simple count, follow-up precision/recall, pushback precision/recall, and the judge-skip rate.
- [ ] **Step 4: Gate.** **Go** if tier accuracy ≥ 80%, complex→simple = 0, follow-up precision ≥ 90% and pushback precision ≥ 90%. Otherwise report the misses to the owner and stop. Do not tune on this set; write a fresh set after any change.
- [ ] **Step 5 (go only, owner's yes):** Set `routeMainLoop: true` (and, if wanted, `notify`) in the owner's plugin options in `~/.claude/settings.json` (`pluginConfigs["automatic-model-router@…"].options`), preserving every other setting.
- [ ] **Step 6: Commit** the `audit/phase3/` files and a short `PHASE3_REPORT.md` with the numbers: `bench: phase 3 main-session benchmark`.
