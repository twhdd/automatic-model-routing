// Cache-aware switching estimate for main-session routing (spec §5.2).
// Pure: no engine calls. Prices are $/MTok; per-token = price / 1e6.

export type Family = 'haiku' | 'sonnet' | 'opus'
export interface ModelPrice { input: number; output: number; inputAbove100k?: number; outputAbove100k?: number }
export interface PriceTable { prices: Record<Family, ModelPrice>; cacheWrite: number; cacheRead: number }

export const DEFAULT_PRICES: PriceTable = {
  prices: {
    haiku: { input: 0.10, output: 0.50, inputAbove100k: 0.50, outputAbove100k: 2.50 },
    sonnet: { input: 2, output: 10 },
    opus: { input: 4, output: 20 },
  },
  cacheWrite: 1.25,
  cacheRead: 0.05,
}

const FAMILIES: readonly Family[] = ['haiku', 'sonnet', 'opus']
const LONG_PROMPT = 100_000
const ALPHA = 0.3

const nonNeg = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** JSON string or object, merged over the defaults. Undefined when anything is malformed. */
export function parsePriceWeights(v: unknown): PriceTable | undefined {
  let raw = v
  if (typeof raw === 'string') {
    try { raw = JSON.parse(raw) } catch { return undefined }
  }
  if (!isObj(raw)) return undefined
  const out: PriceTable = {
    prices: { ...DEFAULT_PRICES.prices },
    cacheWrite: DEFAULT_PRICES.cacheWrite,
    cacheRead: DEFAULT_PRICES.cacheRead,
  }
  for (const k of ['cacheWrite', 'cacheRead'] as const) {
    if (raw[k] === undefined) continue
    if (!nonNeg(raw[k])) return undefined
    out[k] = raw[k]
  }
  if (raw.prices !== undefined) {
    if (!isObj(raw.prices)) return undefined
    for (const f of FAMILIES) {
      const p = raw.prices[f]
      if (p === undefined) continue
      if (!isObj(p)) return undefined
      const merged: ModelPrice = { ...DEFAULT_PRICES.prices[f] }
      for (const key of ['input', 'output', 'inputAbove100k', 'outputAbove100k'] as const) {
        if (p[key] === undefined) continue
        if (!nonNeg(p[key])) return undefined
        merged[key] = p[key]
      }
      out.prices[f] = merged
    }
  }
  return out
}

/** A cache-lifetime setting such as '5m' or '1h', in ms; undefined when absent or unreadable. */
export function ttlMsFromSetting(v: unknown): number | undefined {
  if (typeof v !== 'string') return undefined
  const m = /^\s*(\d{1,4})\s*(m|h)\s*$/i.exec(v)
  if (!m) return undefined
  const n = Number(m[1]) * (m[2]!.toLowerCase() === 'h' ? 3_600_000 : 60_000)
  return n > 0 ? n : undefined
}

export function familyOf(model: string): Family | undefined {
  const m = model.toLowerCase()
  return FAMILIES.find(f => m.includes(f))
}

export interface WarmState { lastUsedMs: number; contextTokens: number }
export interface ConvStats {
  contextTokens?: number
  requestsPerTurn: number
  outputPerRequest: number
  growthPerRequest: number
  warm: Partial<Record<Family, WarmState>>
}

export const EMPTY_STATS: ConvStats = { requestsPerTurn: 4, outputPerRequest: 800, growthPerRequest: 0, warm: {} }

export interface RequestUsage {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens?: number | null
  cache_creation_input_tokens?: number | null
}

const ema = (prev: number, next: number) => prev + ALPHA * (next - prev)

export function recordRequest(s: ConvStats, model: string, u: RequestUsage, nowMs: number): ConvStats {
  const ctx = (u.input_tokens || 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0)
  const next: ConvStats = {
    ...s,
    contextTokens: ctx,
    outputPerRequest: ema(s.outputPerRequest, u.output_tokens || 0),
    growthPerRequest: s.contextTokens === undefined ? s.growthPerRequest : ema(s.growthPerRequest, Math.max(0, ctx - s.contextTokens)),
    warm: { ...s.warm },
  }
  const f = familyOf(model)
  if (f) next.warm[f] = { lastUsedMs: nowMs, contextTokens: ctx }
  return next
}

export function recordTurnEnd(s: ConvStats, requestsInTurn: number): ConvStats {
  if (!(requestsInTurn > 0)) return s
  return { ...s, requestsPerTurn: ema(s.requestsPerTurn, requestsInTurn) }
}

/** Estimated $ for the next `horizon` turns on family `f` (spec §5.2). */
export function estimateTurns(f: Family, s: ConvStats, nowMs: number, ttlMs: number, horizon: number, p: PriceTable): number {
  const C = s.contextTokens ?? 0
  const price = p.prices[f]
  const long = C > LONG_PROMPT
  const input = ((long ? price.inputAbove100k : undefined) ?? price.input) / 1e6
  const output = ((long ? price.outputAbove100k : undefined) ?? price.output) / 1e6
  const read = input * p.cacheRead
  const write = input * p.cacheWrite
  const n = Math.max(1, Math.round(horizon * s.requestsPerTurn))

  const w = s.warm[f]
  const warm = w !== undefined && nowMs - w.lastUsedMs < ttlMs && C >= w.contextTokens
  const first = warm ? w.contextTokens * read + (C - w.contextTokens) * write : C * write
  const rest = (n - 1) * (C * read + s.growthPerRequest * write)
  return first + rest + n * s.outputPerRequest * output
}

/** True when moving from `from` to the lower model `to` is cheaper over the horizon;
 *  true when either family is unknown or there is no usage yet (route by tier). A tie stays. */
export function cheaperToSwitch(from: string, to: string, s: ConvStats, nowMs: number, ttlMs: number, horizon: number, p: PriceTable): boolean {
  const ff = familyOf(from), tf = familyOf(to)
  if (!ff || !tf || s.contextTokens === undefined) return true
  // 1e-9 $: float noise on an exact tie must not flip it into a switch.
  return estimateTurns(tf, s, nowMs, ttlMs, horizon, p) < estimateTurns(ff, s, nowMs, ttlMs, horizon, p) - 1e-9
}
