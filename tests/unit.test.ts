// Unit tests of the pure modules (classifier, router, config, override, logger).
// SIMULATED: no engine events, just functions.

import { describe, expect, test } from 'claude-code/testing'

import { classify } from '../src/classifier'
import { DEFAULT_CONFIG, isAllowedModel, parseConfig, readAllowlist } from '../src/config'
import { DEFAULT_PRICES } from '../src/cost'
import { appendEntry, attachOutcome, formatHistory, redact, type RouteLogEntry } from '../src/logger'
import { parseRouteArgs } from '../src/override'
import { route } from '../src/router'

const SIMPLE = [
  'Fix the typo in the README heading',
  'Rename the variable usr to user in profile.ts',
  'Change the button background color to blue',
  'Run prettier formatting on this file',
  'Remove the unused console.log in app.js',
  'Update the docs',
]
const MODERATE = [
  'Implement a React component that shows a paginated list of orders',
  'Write unit tests for the date parsing helper',
  'Fix the bug where the login form throws an exception on empty input',
  'Add an API endpoint that returns the current user profile',
  'Write a SQL query that returns the top 10 customers by revenue',
]
const COMPLEX = [
  'Design the architecture for a multi-tenant event-driven billing system and its trade-offs',
  'Debug an intermittent race condition: the worker sometimes deadlocks under load',
  'Refactor authentication across the whole codebase to use OAuth with JWT rotation',
  'Plan a production database migration with zero data loss and a rollback path',
  'Find the root cause of a memory leak that only happens in production',
  'Migrate the users table to the new schema without data loss',
]

describe('classifier', () => {
  for (const t of SIMPLE) test(`simple: ${t}`, () => expect(classify(t).tier).toBe('simple'))
  for (const t of MODERATE) test(`moderate: ${t}`, () => expect(classify(t).tier).toBe('moderate'))
  for (const t of COMPLEX) test(`complex: ${t}`, () => expect(classify(t).tier).toBe('complex'))

  test('no signal at all is not called simple (safer middle tier)', () => {
    expect(classify('do the thing we discussed').tier).toBe('moderate')
  })
  test('a security change is never simple, even when it is phrased as small', () => {
    expect(classify('quick fix: rename the password field').tier).not.toBe('simple')
  })
  test('scope raises the tier without keywords: many files named', () => {
    const t = 'Update a.ts, b.ts, c.ts, d.ts, e.ts, f.ts and g.ts to use the new logger'
    expect(classify(t).tier).toBe('complex')
  })
  test('ambiguous scores are raised and flagged', () => {
    const c = classify('Add an API endpoint for uploads and check the permissions')
    expect(c.ambiguous || c.tier === 'complex').toBe(true)
    expect(c.tier).toBe('complex')
  })
  test('thresholds are configurable', () => {
    const t = 'Rename the password field'
    expect(classify(t).tier).toBe('moderate')
    expect(classify(t, { moderate: 0.5, complex: 1 }).tier).toBe('complex')
  })
  test('empty text is handled', () => {
    expect(classify('').tier).toBe('moderate')
  })
})

describe('config', () => {
  test('defaults when nothing is set', () => {
    const { config, warnings } = parseConfig({})
    expect(config).toEqual(DEFAULT_CONFIG)
    expect(warnings).toEqual([])
  })
  test('invalid model names fall back to the default with a warning', () => {
    const { config, warnings } = parseConfig({ complexModel: 'opus; rm -rf /', simpleModel: '' })
    expect(config.models.complex).toBe('opus')
    expect(config.models.simple).toBe('haiku')
    expect(warnings.length).toBe(1)
  })
  test('inverted thresholds are rejected', () => {
    const { config, warnings } = parseConfig({ moderateThreshold: 5, complexThreshold: 2 })
    expect(config.thresholds).toEqual({ moderate: 1, complex: 4 })
    expect(warnings.length).toBe(1)
  })
  test('out-of-range and wrongly typed values are rejected', () => {
    const { config, warnings } = parseConfig({ complexThreshold: 9999, enabled: 'yes', logLevel: 'verbose' })
    expect(config.thresholds.complex).toBe(4)
    expect(config.enabled).toBe(true)
    expect(config.logLevel).toBe('info')
    expect(warnings.length).toBe(3)
  })
  test('full ids and the [1m] suffix are well formed', () => {
    expect(isAllowedModel('claude-opus-5-5')).toBe(true)
    expect(isAllowedModel('claude-sonnet-5-5[1m]')).toBe(true)
    expect(isAllowedModel('$(whoami)')).toBe(false)
  })
  test('the availableModels allowlist is honoured', () => {
    const allow = readAllowlist({ availableModels: ['sonnet', 'haiku'] })
    expect(isAllowedModel('haiku', allow)).toBe(true)
    expect(isAllowedModel('opus', allow)).toBe(false)
    expect(readAllowlist({ availableModels: 'opus' })).toBe(undefined)
  })
})

describe('router', () => {
  const config = DEFAULT_CONFIG
  test('maps tiers to models', () => {
    expect(route({ config, classification: classify(SIMPLE[0]!) }).model).toBe('haiku')
    expect(route({ config, classification: classify(MODERATE[0]!) }).model).toBe('sonnet')
    expect(route({ config, classification: classify(COMPLEX[0]!) }).model).toBe('opus')
  })
  test('manual override wins and is marked manual', () => {
    const d = route({ config, classification: classify(COMPLEX[0]!), override: 'sonnet' })
    expect(d.model).toBe('sonnet')
    expect(d.source).toBe('manual')
  })
  test('an invalid override is ignored, with the reason given', () => {
    const d = route({ config, classification: classify(SIMPLE[0]!), override: 'opus', allowlist: ['haiku'] })
    expect(d.source).toBe('auto')
    expect(d.reason).toContain('not a valid or allowed model')
  })
  test("a caller's explicit model is kept", () => {
    const d = route({ config, classification: classify(SIMPLE[0]!), requestedModel: 'opus' })
    expect(d.model).toBe(undefined)
    expect(d.source).toBe('explicit')
  })
  test('disabled routing passes through', () => {
    expect(route({ config: { ...config, enabled: false }, classification: classify(SIMPLE[0]!) }).source).toBe('disabled')
  })
  test('a disallowed tier model falls back to the default model', () => {
    const d = route({ config, classification: classify(SIMPLE[0]!), allowlist: ['sonnet', 'opus'] })
    expect(d.model).toBe('sonnet')
    expect(d.source).toBe('fallback')
  })
  test('passthrough fallback mode leaves the engine default', () => {
    const d = route({ config: { ...config, fallback: 'passthrough' }, classification: classify(SIMPLE[0]!), allowlist: ['opus'] })
    expect(d.model).toBe(undefined)
    expect(d.source).toBe('passthrough')
  })
  test('a complex task is never downgraded by fallback', () => {
    const d = route({ config, classification: classify(COMPLEX[0]!), allowlist: ['haiku', 'sonnet'] })
    expect(d.model).toBe(undefined)
    expect(d.reason).toContain('refused to downgrade')
  })
  test('a complex task never goes below the current model', () => {
    const d = route({
      config: { ...config, models: { ...config.models, complex: 'claude-opus-5-5' } },
      classification: classify(COMPLEX[0]!),
      currentModel: 'fable',
    })
    expect(d.model).toBe(undefined)
  })
  test('no change when the engine already uses the model', () => {
    const d = route({ config, classification: classify(MODERATE[0]!), currentModel: 'sonnet' })
    expect(d.model).toBe(undefined)
    expect(d.reason).toContain('already sonnet')
  })
})

describe('override command parsing', () => {
  test('commands', () => {
    expect(parseRouteArgs('')).toEqual({ kind: 'status' })
    expect(parseRouteArgs('opus')).toEqual({ kind: 'set', model: 'opus' })
    expect(parseRouteArgs('auto')).toEqual({ kind: 'auto' })
    expect(parseRouteArgs('history 5')).toEqual({ kind: 'history', count: 5 })
    expect(parseRouteArgs('history 0').kind).toBe('error')
    expect(parseRouteArgs('stats')).toEqual({ kind: 'stats' })
    expect(parseRouteArgs('stats opus')).toEqual({ kind: 'stats', baseline: 'opus' })
    expect(parseRouteArgs('stats gpt-4').kind).toBe('error')
    expect(parseRouteArgs('stats opus sonnet').kind).toBe('error')
    expect(parseRouteArgs('opus now please').kind).toBe('error')
    expect(parseRouteArgs('`rm -rf`').kind).toBe('error')
  })
})

describe('logger', () => {
  test('redacts secrets and personal data', () => {
    const t = redact('use key sk-ant-abcdef1234567890xyz and password=hunter2 mail me@example.com', 500)
    expect(t).not.toContain('sk-ant')
    expect(t).not.toContain('hunter2')
    expect(t).not.toContain('me@example.com')
  })
  test('caps the history and attaches outcomes', () => {
    let h: RouteLogEntry[] = []
    for (let i = 0; i < 205; i++) h = appendEntry(h, { at: '2026-11-04T00:00:00Z', scope: 'subagent', task: `t${i}`, source: 'auto', reason: 'r', ref: `a${i}` })
    expect(h.length).toBe(200)
    h = attachOutcome(h, 'a204', { reason: 'answer', inputTokens: 10, outputTokens: 2 })
    expect(h[199]?.outcome?.reason).toBe('answer')
    expect(formatHistory(h, 3)).toContain('10 in + 0 cache-read + 0 cache-write, 2 out')
    expect(formatHistory([], 3)).toBe('No routing decisions recorded yet.')
  })
})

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
