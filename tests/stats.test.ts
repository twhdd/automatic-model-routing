// /route stats: a spend estimate from the stored routing history. Pure module.
// SIMULATED: no engine events, no model calls.

import { describe, expect, test } from 'claude-code/testing'

import { DEFAULT_PRICES } from '../src/cost'
import type { RouteLogEntry } from '../src/logger'
import { summarizeHistory } from '../src/stats'

const entry = (over: Partial<RouteLogEntry> = {}): RouteLogEntry => ({
  at: '2026-12-01T10:00:00.000Z', scope: 'main', task: 't', source: 'auto', reason: 'r', ...over,
})
const withTokens = (model: string, inputTokens: number, over: Partial<RouteLogEntry> = {}): RouteLogEntry =>
  entry({ model, outcome: { reason: 'completed', answeredBy: model, inputTokens, outputTokens: 0, cacheReadTokens: 0, cacheCreationTokens: 0 }, ...over })

describe('summarizeHistory', () => {
  test('nothing recorded', () => {
    expect(summarizeHistory([], DEFAULT_PRICES)).toBe('No routing decisions recorded yet.')
    expect(summarizeHistory(undefined, DEFAULT_PRICES)).toBe('No routing decisions recorded yet.')
  })

  test('decisions without token data say so instead of reporting $0', () => {
    const t = summarizeHistory([entry({ model: 'haiku' })], DEFAULT_PRICES, 'opus')
    expect(t).toMatch(/no token data/i)
    expect(t).not.toMatch(/\$0\.0000/)
  })

  test('prices each model and compares with the same tokens on the baseline', () => {
    // 1M uncached input tokens: sonnet $2, opus $4 (DEFAULT_PRICES).
    const t = summarizeHistory([withTokens('claude-sonnet-5-5', 1_000_000)], DEFAULT_PRICES, 'claude-opus-5-5')
    expect(t).toContain('sonnet')
    expect(t).toContain('$2.0000')
    expect(t).toContain('$4.0000')
    expect(t).toMatch(/saved about \$2\.0000 \(50%\)/)
  })

  test('output, cache-read and cache-write tokens are priced', () => {
    const e = entry({ model: 'sonnet', outcome: { reason: 'completed', answeredBy: 'sonnet', inputTokens: 0, outputTokens: 1_000_000, cacheReadTokens: 1_000_000, cacheCreationTokens: 1_000_000 } })
    // sonnet: output $10 + read 2*0.05 + write 2*1.25 = 12.6
    expect(summarizeHistory([e], DEFAULT_PRICES)).toContain('$12.6000')
  })

  test('the model that answered wins over the model that was routed to', () => {
    const t = summarizeHistory([withTokens('haiku', 1_000_000, { outcome: { reason: 'completed', answeredBy: 'claude-opus-5-5', inputTokens: 1_000_000 } })], DEFAULT_PRICES)
    expect(t).toMatch(/opus\s+1 turn/)
    expect(t).not.toMatch(/haiku\s+1 turn/)
  })

  test('judge calls are counted as spend', () => {
    const e = withTokens('sonnet', 1_000_000, { judge: { model: 'haiku', label: 'moderate', inputTokens: 1_000_000, outputTokens: 0 } })
    const t = summarizeHistory([e], DEFAULT_PRICES)
    expect(t).toMatch(/judge.*1 call.*\$0\.1000/)
    expect(t).toContain('$2.1000') // total: $2 sonnet + $0.10 judge
  })

  test('routing that costs more than the baseline says so', () => {
    const t = summarizeHistory([withTokens('opus', 1_000_000)], DEFAULT_PRICES, 'sonnet')
    expect(t).toMatch(/cost about \$2\.0000 more/)
  })

  test('an unknown model is listed as unpriced, never NaN', () => {
    const t = summarizeHistory([withTokens('mystery-9', 1_000_000), withTokens('haiku', 1_000_000)], DEFAULT_PRICES, 'opus')
    expect(t).toMatch(/1 .*unpriced/i)
    expect(t).not.toContain('NaN')
  })

  test('without a baseline there is no comparison line', () => {
    expect(summarizeHistory([withTokens('sonnet', 1_000_000)], DEFAULT_PRICES)).not.toMatch(/saved|cost about/)
  })

  test('malformed entries are skipped', () => {
    const t = summarizeHistory([null, 5, 'x', {}, withTokens('sonnet', 1_000_000)], DEFAULT_PRICES, 'opus')
    expect(t).toContain('$2.0000')
  })

  test('non-string stored models do not throw', () => {
    const bad: any = entry({ outcome: { reason: 'x', answeredBy: 42, inputTokens: 1 } as any, judge: { model: undefined, inputTokens: 5 } as any })
    expect(() => summarizeHistory([bad], DEFAULT_PRICES, 'opus')).not.toThrow()
  })

  test('an unrecognised baseline is named, not silently dropped', () => {
    const t = summarizeHistory([withTokens('sonnet', 1_000_000)], DEFAULT_PRICES, 'claude-gateway-9')
    expect(t).toMatch(/No price for baseline "claude-gateway-9"/)
    expect(t).not.toMatch(/saved|cost about/)
  })

  test('the comparison names the baseline model it was given', () => {
    expect(summarizeHistory([withTokens('sonnet', 1_000_000)], DEFAULT_PRICES, 'claude-opus-5-5')).toContain('all on claude-opus-5-5')
  })

  test('judge calls alone give no comparison', () => {
    const e = entry({ judge: { model: 'haiku', label: 'simple', inputTokens: 1_000_000, outputTokens: 0 } })
    expect(summarizeHistory([e], DEFAULT_PRICES, 'opus')).not.toMatch(/saved|cost about/)
  })

  test('says it is an estimate', () => {
    expect(summarizeHistory([withTokens('sonnet', 1_000_000)], DEFAULT_PRICES, 'opus')).toMatch(/estimate/i)
  })
})
