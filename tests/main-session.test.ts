// Main-session routing (spec: docs/superpowers/specs/2026-11-30-main-session-routing-design.md).
// Pure-module tests; no model is called.

import { describe, expect, test } from 'claude-code/testing'

import {
  cheaperToSwitch, DEFAULT_PRICES, EMPTY_STATS, estimateTurns, familyOf, recordRequest, recordTurnEnd,
  type ConvStats, type Family,
} from '../src/cost'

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
