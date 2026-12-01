// Main-session routing (spec: docs/superpowers/specs/2026-11-30-main-session-routing-design.md).
// Pure-module tests; no model is called.

import { describe, expect, test } from 'claude-code/testing'

import {
  cheaperToSwitch, DEFAULT_PRICES, EMPTY_STATS, estimateTurns, familyOf, recordRequest, recordTurnEnd, ttlMsFromSetting,
  type ConvStats, type Family,
} from '../src/cost'
import { applyCaution, NO_CAUTION, onCleanTurn, onMiss } from '../src/caution'
import { parseConfig } from '../src/config'
import { afterJudge, planMain, resolveMain, tierOfModel, type MainFacts } from '../src/main'
import { breakage, isFollowUp, isPushback, isTestFailure, type ToolOutcome } from '../src/signals'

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
  test('ttlMsFromSetting', () => {
    expect([ttlMsFromSetting('5m'), ttlMsFromSetting('1h'), ttlMsFromSetting('soon'), ttlMsFromSetting(undefined), ttlMsFromSetting('0m')])
      .toEqual([300_000, 3_600_000, undefined, undefined, undefined])
  })
  test('familyOf', () => {
    expect([familyOf('haiku'), familyOf('claude-opus-5-5'), familyOf('fable'), familyOf('x')]).toEqual(['haiku', 'opus', undefined, undefined])
  })
})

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
  test('a leading "no" that starts a new request is not pushback (9c db-21)', () => {
    expect(isPushback('no tests cover the lexer either, can you add some there too')).toBe(false)
    expect(isPushback('no other file uses this helper, can you inline it')).toBe(false)
    for (const t of ['no', 'No.', 'nope, wrong file', 'no it still fails', 'no that is wrong', 'no you misunderstood', 'no i meant the other one', 'nope same failures, you didnt fix it', 'no again the same error'])
      expect(isPushback(t)).toBe(true)
  })
  test('Review Focus 5: pushback beats follow-up; non-English and code are neither', () => {
    expect(isFollowUp('no, the second one')).toBe(false)
    expect(isPushback('no, the second one')).toBe(true)
    for (const t of ['sí, hazlo', 'const x = 1;']) { expect(isFollowUp(t)).toBe(false); expect(isPushback(t)).toBe(false) }
  })
  test('precision guards: a new task after "ok", repeated "continue", "no worries", zero failures', () => {
    expect(isFollowUp('ok now refactor the whole auth module to use signed JWT tokens')).toBe(false)
    expect(isPushback('continue', 'continue')).toBe(false)
    expect(isPushback('no worries, thanks')).toBe(false)
    expect(isTestFailure('12 passed, 0 failed')).toBe(false)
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

const facts = (over: Partial<MainFacts> = {}): MainFacts => ({
  text: '',
  breakagePending: false,
  caution: NO_CAUTION,
  currentModel: 'claude-opus-5-5',
  config: parseConfig({ routeMainLoop: true }).config,
  stats: EMPTY_STATS,
  nowMs: NOW,
  ttlMs: TTL,
  ...over,
})

describe('main decision', () => {
  test('Review Focus 1: first message routes by tier, no crash, judge needed', () => {
    expect(planMain(facts({ text: 'Write unit tests for the cart reducer' }))).toEqual({ judge: true })
    expect(resolveMain(facts({ text: 'x' }), 'simple').decision.model).toBe('haiku')
  })
  test('override wins and skips everything', () =>
    expect(planMain(facts({ text: 'no, wrong', override: 'sonnet' }))).toMatchObject({ judge: false, outcome: { skipped: 'override', decision: { model: 'sonnet' } } }))
  test('a pushback while breakage is pending escalates instead of retrying the model that broke', () => {
    const o = planMain(facts({ text: "that didn't work", previousTier: 'simple', previousModel: 'claude-haiku-5-5', breakagePending: true }))
    expect(o).toMatchObject({ judge: false, outcome: { escalation: 'pushback', decision: { model: 'sonnet' } } })
    expect(o).not.toMatchObject({ outcome: { retry: true } })
  })
  test('follow-up inherits the previous tier without the judge', () =>
    expect(planMain(facts({ text: 'yes, do it', previousTier: 'complex', previousModel: 'claude-opus-5-5' })))
      .toMatchObject({ judge: false, outcome: { skipped: 'follow-up', tier: 'complex', followUp: true, decision: { model: 'opus' } } }))
  test('first pushback after Haiku retries on Haiku; after Opus there is nothing to retry or escalate', () => {
    const o = planMain(facts({ text: "that didn't work", previousTier: 'simple', previousModel: 'claude-haiku-5-5' }))
    expect(o).toMatchObject({ judge: false, outcome: { skipped: 'pushback', escalation: 'pushback', retry: true, tier: 'simple', decision: { model: 'haiku' } } })
    expect(o.judge === false && o.outcome.decision.reason).toContain('retried')
    expect(planMain(facts({ text: "that didn't work", previousTier: 'complex', previousModel: 'claude-opus-5-5' }))).toEqual({ judge: true })
  })
  test('same-tier retry: the retry ignores caution and the cost check (same warm model)', () =>
    expect(planMain(facts({ text: "that didn't work", previousTier: 'moderate', previousModel: 'claude-sonnet-5-5', caution: { level: 1, cleanTurns: 0 } })))
      .toMatchObject({ judge: false, outcome: { retry: true, tier: 'moderate', decision: { model: 'sonnet' } } }))
  test('a second pushback in a row escalates one tier', () => {
    expect(planMain(facts({ text: 'still wrong, try again', previousTier: 'simple', previousModel: 'claude-haiku-5-5', previousPushback: true })))
      .toMatchObject({ judge: false, outcome: { skipped: 'pushback', escalation: 'pushback', tier: 'moderate', decision: { model: 'sonnet' } } })
    const o = planMain(facts({ text: 'still wrong, try again', previousTier: 'simple', previousModel: 'claude-haiku-5-5', previousPushback: true }))
    expect(o.judge === false && o.outcome.retry).toBeFalsy()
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
  test('tierOfModel maps by family; unknown is undefined; pushback with no previous turn is not an escalation', () => {
    const config = parseConfig({}).config
    expect([tierOfModel('claude-haiku-5-5', config), tierOfModel('opus', config), tierOfModel('fable', config), tierOfModel(undefined, config)])
      .toEqual(['simple', 'complex', undefined, undefined])
    expect(planMain(facts({ text: 'no, that is wrong' }))).toEqual({ judge: true })
  })
})

describe('main decision: after the judge', () => {
  test('a judge-reported pushback retries, then escalates, only below the complex model', () => {
    expect(afterJudge(facts({ previousModel: 'claude-haiku-5-5' }), 'moderate', true)).toMatchObject({ escalation: 'pushback', retry: true, decision: { model: 'haiku' } })
    expect(afterJudge(facts({ previousModel: 'claude-haiku-5-5', previousPushback: true }), 'simple', true)).toMatchObject({ escalation: 'pushback', decision: { model: 'sonnet' } })
    expect(afterJudge(facts({ previousModel: 'claude-opus-5-5' }), 'simple', true).escalation).toBeUndefined()
    // pending breakage means the previous model just broke: escalate, don't retry it
    expect(afterJudge(facts({ previousModel: 'claude-haiku-5-5', breakagePending: true }), 'simple', true)).toMatchObject({ escalation: 'pushback', decision: { model: 'sonnet' } })
    expect(afterJudge(facts({ previousModel: 'claude-haiku-5-5', breakagePending: true }), 'simple', true).retry).toBeUndefined()
    expect(afterJudge(facts({ previousModel: 'claude-haiku-5-5' }), 'moderate', false)).toMatchObject({ tier: 'moderate', decision: { model: 'sonnet' } })
  })
})

describe('final review fixes', () => {
  test('the complex floor binds on follow-ups and pushback', () => {
    expect(planMain(facts({ text: 'yes, and also fix the race condition', previousTier: 'simple', previousModel: 'claude-haiku-5-5' })))
      .toMatchObject({ judge: false, outcome: { tier: 'complex', decision: { model: 'opus' } } })
    expect(planMain(facts({ text: 'no, fix the split-brain bug in the leader election', previousTier: 'simple', previousModel: 'claude-haiku-5-5' })))
      .toMatchObject({ judge: false, outcome: { tier: 'complex', escalation: 'pushback', decision: { model: 'opus' } } })
  })
  test('a number or "next" starting a new task is not a follow-up', () => {
    for (const t of ['500 errors on checkout page now', 'next.js build is broken on vercel']) expect(isFollowUp(t)).toBe(false)
    for (const t of ['2', '2.', 'next', 'ok.', 'option 3']) expect(isFollowUp(t)).toBe(true)
  })
  test('passing runs and commit subjects are not test failures', () => {
    for (const t of ['No tests failed', 'abc123 fix 2 failing tests']) expect(isTestFailure(t)).toBe(false)
    expect(isTestFailure('  3 passing\n  2 failing\n')).toBe(true)
  })
})
