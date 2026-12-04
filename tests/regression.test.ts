// Regression tests for the issues found in the 2026-11-04 QA cycle.
// SIMULATED: pure functions, plus hooks driven by Claude Code's test host with
// the engine beneath the plugin stubbed. No real model is called.

import { describe, expect, mock, test } from 'claude-code/testing'

import { classify } from '../src/classifier'
import { isWellFormedModel, parseConfig } from '../src/config'
import { parseJudge } from '../src/llm'
import { historyKey, projectId } from '../src/logger'
import { parseRouteArgs } from '../src/override'
import { CORPUS } from './corpus'
import { HOLDOUT } from './holdout'

const ORDER = ['simple', 'moderate', 'complex']

describe('classifier accuracy (Test 1)', () => {
  test('tuning corpus: no under-routing, >= 95% exact', () => {
    const results = CORPUS.map(p => ({ p, tier: classify(p.text).tier }))
    const under = results.filter(r => ORDER.indexOf(r.tier) < ORDER.indexOf(r.p.expected))
    const exact = results.filter(r => r.tier === r.p.expected).length
    expect(under.map(r => r.p.text)).toEqual([])
    expect(exact / CORPUS.length).toBeGreaterThanOrEqual(0.95)
  })
  test('the ten brief prompts route as expected', () => {
    for (const p of CORPUS.filter(x => x.group === 'user-short')) expect(`${p.text} → ${classify(p.text).tier}`).toBe(`${p.text} → ${p.expected}`)
  })
  test('held-out set: a complex task is never classified simple', () => {
    for (const p of HOLDOUT.filter(x => x.expected === 'complex')) expect(classify(p.text).tier).not.toBe('simple')
  })
  test('held-out complex tasks the heuristic misses are flagged noEvidence (so the judge can see them)', () => {
    const missed = HOLDOUT.filter(p => p.expected === 'complex' && classify(p.text).tier !== 'complex')
    const flagged = missed.filter(p => classify(p.text).noEvidence)
    expect(flagged.length).toBeGreaterThanOrEqual(missed.length - 1)
  })
  test('file names do not trigger keywords (index.ts is not a database index)', () => {
    expect(classify('Delete the commented-out code in index.ts').tier).toBe('simple')
  })
  test('stacked moderate signals do not reach complex without complex evidence', () => {
    expect(classify('Write integration tests for the orders API').tier).toBe('moderate')
  })
  test('risky words in a cosmetic edit do not escalate', () => {
    expect(classify('Fix the typo in the auth error message.').tier).toBe('simple')
    expect(classify('Fix the typo that causes the auth bypass.').tier).toBe('complex')
  })
  test('single strong signals reach complex without the ambiguity raise', () => {
    for (const t of ['Fix race condition.', 'Fix the distributed locking issue.', 'Make the payment webhook idempotent.']) {
      const c = classify(t)
      expect(c.tier).toBe('complex')
      expect(c.ambiguous).toBe(false)
    }
  })
})

describe('model names (Tests 2-3)', () => {
  test('only Claude names pass', () => {
    for (const ok of ['haiku', 'Opus', 'claude-sonnet-5-5', 'claude-opus-5-5[1m]', 'us.anthropic.claude-haiku-5-5-v1:0', 'claude-sonnet-5-5@20260101']) expect(isWellFormedModel(ok)).toBe(true)
    for (const bad of ['gpt-4', 'foo-bar', 'opus; rm -rf /', '', 'llama3']) expect(isWellFormedModel(bad)).toBe(false)
  })
  test('a bare "claude" or a name with no version is not a model (Phase 3 audit)', () => {
    for (const bad of ['claude', 'claude-foo', 'Claude-Sonnet']) expect(isWellFormedModel(bad)).toBe(false)
    expect(parseRouteArgs('claude').kind).toBe('error')
  })
  test('the small-model judge is on by default (Phase 3 decision)', () => {
    expect(parseConfig({}).config.useModelClassifier).toBe(true)
  })
  test('/route rejects a non-Claude name with an explanation', () => {
    const r = parseRouteArgs('gpt-4')
    expect(r.kind).toBe('error')
    expect(r.kind === 'error' ? r.message : '').toContain('not a Claude model name')
  })
  test('config rejects a non-Claude model and keeps the default', () => {
    const { config, warnings } = parseConfig({ simpleModel: 'gpt-4' })
    expect(config.models.simple).toBe('haiku')
    expect(warnings[0]).toContain('simpleModel')
  })
})

describe('judge, explain, history keys', () => {
  test('judge reply parsing (strict JSON)', () => {
    expect(parseJudge('{"tier":"complex","reason":"race"}')).toEqual({ tier: 'complex', reason: 'race', pushback: false })
    expect(parseJudge('```json\n{"tier":"simple","reason":"typo"}\n```')).toEqual({ tier: 'simple', reason: 'typo', pushback: false })
    expect(parseJudge('{"tier":"moderate"}')).toEqual({ tier: 'moderate', reason: '', pushback: false })
    expect(parseJudge('complex')).toBe(undefined) // a bare word is out of format
    expect(parseJudge('I think {"tier":"simple"}')).toBe(undefined) // prose around the JSON
    expect(parseJudge('{"tier":"hard"}')).toBe(undefined)
    expect(parseJudge('{"tier":')).toBe(undefined)
    expect(parseJudge('')).toBe(undefined)
  })
  test('/route explain parsing', () => {
    expect(parseRouteArgs('explain --judge Fix the deadlock')).toEqual({ kind: 'explain', text: 'Fix the deadlock', forceJudge: true })
    expect(parseRouteArgs('explain').kind).toBe('error')
  })
  test('history key is per project and path-separator independent', () => {
    expect(projectId('C:\\work\\a')).toBe(projectId('c:/work/a/'))
    expect(historyKey('C:\\work\\a')).not.toBe(historyKey('C:\\work\\b'))
  })
})

// ---- hooks under the test host ----

const START = { cwd: '/proj', surface: 'terminal', isInteractive: true } as const

// The judge answers in its JSON format; `judge` is the tier it gives (or a
// function of the prompt), default simple.
const verdict = (tier: string) => JSON.stringify({ tier, reason: 'test' })

function engine(on: any, opts: { root?: () => string; allow?: string[]; judge?: string | ((prompt: string) => string); judgeDelayMs?: number; failModel?: string; deadModel?: string } = {}) {
  const spawned: (string | undefined)[] = []
  const steps: string[] = []
  const judged: string[] = []
  mock.store(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'route' } }))
  on('settings.read', () => ({ value: opts.allow ? { availableModels: opts.allow } : {} }))
  on('session.model', () => ({ value: 'claude-sonnet-5-5' }))
  on('session.root', () => ({ value: opts.root ? opts.root() : '/proj' }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('model.complete', async (_: unknown, e: { prompt: string }) => {
    judged.push(String(e.prompt))
    for (let i = 0; i < (opts.judgeDelayMs ?? 0); i++) await Promise.resolve() // yield, so parallel calls overlap
    const tier = typeof opts.judge === 'function' ? opts.judge(String(e.prompt)) : (opts.judge ?? 'simple')
    return { value: { isAnswered: true, text: verdict(tier), usage: { input_tokens: 180, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 } } }
  })
  on('agent.spawn', (_: unknown, e: { model?: string }) => {
    spawned.push(e.model)
    if (opts.failModel && e.model === opts.failModel) throw new Error('model not found')
    return { model: e.model ?? 'claude-sonnet-5-5', agentId: `a${spawned.length}` }
  })
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_: unknown, e: { model: string; turnId: string; index: number }) {
    steps.push(e.model)
    if (opts.failModel && e.model === opts.failModel) throw new Error('404 model not found')
    // The shape a real unknown model produced (2.1.318): engine chunks only
    // (the test host cannot make those), then no response. Nothing is thrown.
    if (opts.deadModel && e.model.includes(opts.deadModel)) {
      return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: null }
    }
    yield { kind: 'text', ref: 2, index: 0, text: `answer from ${e.model}` }
    return { turnId: e.turnId, index: e.index, answer: `answer from ${e.model}`, toolUses: [], stopReason: 'end_turn', usage: null }
  })
  on('turn.complete', () => ({ text: '' }))
  return { spawned, steps, judged }
}

function cmd($: any, args: string) {
  return $.command.run({ command: 'route', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
}
async function step($: any, turnId: string, model = 'claude-sonnet-5-5', agentId?: string) {
  const s = $.turn.step({ turnId, index: 0, model, messageCount: 1, ...(agentId ? { agentId } : {}) })
  const chunks: any[] = []
  const it = s[Symbol.asyncIterator]()
  let x = await it.next()
  for (; !x.done; x = await it.next()) chunks.push(x.value)
  const r = (await s.result) ?? x.value ?? {}
  return { ...r, chunks }
}
const spawn = ($: any, prompt: string, extra: Record<string, unknown> = {}) => $.agent.spawn({ prompt, description: prompt.slice(0, 30), ...extra })

test('overrides: haiku on complex, sonnet on simple, opus on moderate, then auto (Test 2)', async ($, on) => {
  const { spawned } = engine(on)
  await $.session.start(START)
  await cmd($, 'haiku'); await spawn($, 'Fix the deadlock in the scheduler')
  await cmd($, 'sonnet'); await spawn($, 'Fix the typo in the README')
  await cmd($, 'opus'); await spawn($, 'Write unit tests for the cart reducer')
  await cmd($, 'auto'); await spawn($, 'Fix the typo in the README')
  expect(spawned).toEqual(['haiku', 'sonnet', 'opus', 'haiku'])
  const h = await cmd($, 'history 4')
  expect((h.text.match(/\[manual\]/g) ?? []).length).toBe(3)
  expect(h.text).toContain('[auto]')
})

test('override beats a model an Agent call names; without override the call is kept (Test 2)', async ($, on) => {
  const { spawned } = engine(on)
  await $.session.start(START)
  await spawn($, 'Fix the typo in the README', { model: 'opus' })
  await cmd($, 'sonnet')
  await spawn($, 'Fix the typo in the README', { model: 'opus' })
  expect(spawned).toEqual(['opus', 'sonnet'])
})

test('invalid and disallowed overrides are refused and change nothing (Tests 2-3)', async ($, on) => {
  const { spawned } = engine(on, { allow: ['haiku', 'sonnet'] })
  await $.session.start(START)
  expect((await cmd($, 'gpt-4')).text).toContain('not a Claude model name')
  expect((await cmd($, 'opus')).text).toContain('Override refused')
  expect((await cmd($, 'status')).text).toContain('Mode: automatic')
  await spawn($, 'Fix the typo in the README')
  expect(spawned).toEqual(['haiku'])
})

test('subagent: failed routed model falls back, logs FAILED, never claims the failed model (Test 3)', async ($, on) => {
  const { spawned } = engine(on, { failModel: 'haiku' })
  await $.session.start(START)
  const r = await spawn($, 'Fix the typo in the README')
  expect(spawned).toEqual(['haiku', undefined])
  expect(r.model).toBe('claude-sonnet-5-5')
  const h = await cmd($, 'history 1')
  expect(h.text).toContain('FAILED')
  expect(h.text).toContain('claude-sonnet-5-5')
  expect(h.text).toContain('[fallback]')
})

test('main session: a routed model that fails before output re-runs unchanged (Test 3)', { options: { routeMainLoop: true } }, async ($, on) => {
  const { steps } = engine(on, { failModel: 'haiku' })
  await $.session.start(START)
  await $.turn.start({ text: 'Fix the typo in the README', turnId: 't1' })
  await step($, 't1')
  await step($, 't1') // the rest of the turn is no longer routed
  expect(steps).toEqual(['haiku', 'claude-sonnet-5-5', 'claude-sonnet-5-5'])
})

test('judge-first: every eligible task is judged, and the judge can raise (Phase 2)', { options: { useModelClassifier: true } }, async ($, on) => {
  const { spawned, judged } = engine(on, { judge: 'complex' })
  await $.session.start(START)
  await spawn($, 'Users occasionally see each other\'s carts.') // no keyword evidence
  await spawn($, 'Fix the typo in the README') // clear keyword evidence: judged all the same
  expect(judged.length).toBe(2)
  expect(spawned).toEqual(['opus', 'opus'])
  const h = await cmd($, 'history 2')
  expect(h.text).toContain('judge haiku: complex (test) (180 in / 1 out tokens')
})

test('judge: off when disabled; /route explain --judge forces one', { options: { useModelClassifier: false } }, async ($, on) => {
  const { spawned, judged } = engine(on, { judge: 'complex' })
  await $.session.start(START)
  await spawn($, 'Users occasionally see each other\'s carts.')
  expect(judged.length).toBe(0)
  expect(spawned).toEqual(['sonnet'])
  const x = await cmd($, 'explain --judge Users occasionally see each other\'s carts.')
  expect(judged.length).toBe(1)
  expect(x.text).toContain('Tier: complex')
  expect(x.text).toContain('judge: complex (test)')
})

test('judge-first: the judge can lower a tier (Phase 2; was "cannot lower")', { options: { useModelClassifier: true } }, async ($, on) => {
  const { spawned } = engine(on, { judge: 'simple' })
  await $.session.start(START)
  await spawn($, 'Write unit tests for the cart reducer') // keywords alone: moderate
  expect(spawned).toEqual(['haiku'])
})

test('history is kept per project (Test 6)', async ($, on) => {
  let root = '/projA'
  engine(on, { root: () => root })
  await $.session.start(START)
  await spawn($, 'Fix the typo in the README')
  root = '/projB'
  await $.session.start(START)
  expect((await cmd($, 'history')).text).toBe('No routing decisions recorded yet.')
  await spawn($, 'Write unit tests for the cart reducer')
  root = '/projA'
  await $.session.start(START)
  const a = (await cmd($, 'history')).text
  expect(a).toContain('Fix the typo')
  expect(a).not.toContain('cart reducer')
})

test('main session: a routed model that answers with no response (real 404 shape) re-runs once, no leftover chunks (Test 3)', { options: { routeMainLoop: true } }, async ($, on) => {
  const { steps } = engine(on, { deadModel: 'nonexistent' })
  await $.session.start(START)
  await cmd($, 'claude-nonexistent-0-0')
  await $.turn.start({ text: 'Reply with PONG', turnId: 't1' })
  const r = await step($, 't1')
  expect(steps).toEqual(['claude-nonexistent-0-0', 'claude-sonnet-5-5'])
  expect(r.answer).toBe('answer from claude-sonnet-5-5')
  // only the re-run's output reaches the transcript
  expect(r.chunks.map((c: any) => c.kind)).toEqual(['text'])
  await $.turn.complete({ turnId: 't1', reason: 'answer', answer: '', durationMs: 1, isAborted: false })
  expect((await cmd($, 'history 1')).text).toContain('claude-nonexistent-0-0 failed before output (no response) → re-ran on claude-sonnet-5-5')
})

test('subagent: an assigned model with no response re-runs on the session model and stays there (Test 3)', async ($, on) => {
  const { steps } = engine(on, { deadModel: 'nonexistent' })
  await $.session.start(START)
  await cmd($, 'claude-nonexistent-0-0')
  const a = await spawn($, 'Reply with PING')
  expect(a.model).toBe('claude-nonexistent-0-0') // the engine accepts it at spawn, as the real one did
  const r1 = await step($, 't9', 'claude-nonexistent-0-0', a.agentId)
  const r2 = await step($, 't9', 'claude-nonexistent-0-0', a.agentId)
  expect(steps).toEqual(['claude-nonexistent-0-0', 'claude-sonnet-5-5', 'claude-sonnet-5-5'])
  expect(r1.answer).toBe('answer from claude-sonnet-5-5')
  expect(r2.answer).toBe('answer from claude-sonnet-5-5')
})

test('a working routed model is not re-run, and unrouted subagents are untouched (Test 3)', { options: { routeMainLoop: true } }, async ($, on) => {
  const { steps } = engine(on)
  await $.session.start(START)
  await $.turn.start({ text: 'Fix the typo in the README', turnId: 't1' })
  const r = await step($, 't1')
  await step($, 't2', 'claude-sonnet-5-5', 'unrouted-agent')
  expect(steps).toEqual(['haiku', 'claude-sonnet-5-5'])
  expect(r.chunks.map((c: any) => c.kind)).toEqual(['text'])
})

// ---- Phase 3: concurrency and unnecessary calls ----

test('parallel subagents are each judged and each logged (Phase 3 race)', async ($, on) => {
  const { spawned, judged } = engine(on, { judge: p => (p.includes('README') ? 'simple' : 'complex'), judgeDelayMs: 20 })
  await $.session.start(START)
  await Promise.all([
    spawn($, 'Users occasionally see each other\'s carts.'),
    spawn($, 'The totals page shows the wrong number for some customers.'),
    spawn($, 'Fix the typo in the README'),
  ])
  expect(judged.length).toBe(3) // judge-first: every task
  expect(spawned.filter(m => m === 'opus').length).toBe(2)
  expect(spawned.filter(m => m === 'haiku').length).toBe(1)
  const h = (await cmd($, 'history 10')).text
  expect(h).toContain('(3 of 3;')
  expect(h).toContain('Users occasionally')
  expect(h).toContain('The totals page')
  expect(h).toContain('README')
})

test('no judge call when the model is already decided: override or explicit Agent model (Phase 3)', async ($, on) => {
  const { spawned, judged } = engine(on, { judge: 'complex' })
  await $.session.start(START)
  await spawn($, 'Users occasionally see each other\'s carts.', { model: 'sonnet' })
  await cmd($, 'haiku')
  await spawn($, 'Users occasionally see each other\'s carts.')
  expect(judged.length).toBe(0)
  expect(spawned).toEqual(['sonnet', 'haiku'])
})

test('outcomes of parallel subagents attach to their own entries (Phase 3 race)', async ($, on) => {
  engine(on)
  await $.session.start(START)
  const [a, b] = await Promise.all([spawn($, 'Fix the typo in the README'), spawn($, 'Fix the typo in the docs')])
  await Promise.all([
    $.turn.complete({ turnId: 'x1', agentId: a.agentId, reason: 'answer', answer: '', durationMs: 1, isAborted: false, usage: { input_tokens: 1, output_tokens: 2, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-haiku-5-5' } }),
    $.turn.complete({ turnId: 'x2', agentId: b.agentId, reason: 'answer', answer: '', durationMs: 1, isAborted: false, usage: { input_tokens: 3, output_tokens: 4, cache_read_input_tokens: 0, cache_creation_input_tokens: 0, model: 'claude-haiku-5-5' } }),
  ])
  const h = (await cmd($, 'history 2')).text
  expect((h.match(/answer by claude-haiku-5-5/g) ?? []).length).toBe(2)
})
