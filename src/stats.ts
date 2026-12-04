// `/route stats`: a spend estimate from the stored routing history. Pure:
// prices the token counts the history already holds with the price table from
// cost.ts. The comparison prices the same tokens on a baseline model, so it
// is a rough guide to what routing saved, not a measurement.

import { familyOf, type Family, type PriceTable } from './cost'
import type { RouteLogEntry } from './logger'

const PER_MTOK = 1e6
const FAMILIES: readonly Family[] = ['haiku', 'sonnet', 'opus']

interface Tokens { input: number; output: number; read: number; write: number }

const count = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0)
const text = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const usd = (n: number): string => `$${n.toFixed(4)}`
const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`

const isEntry = (e: unknown): e is RouteLogEntry => typeof e === 'object' && e !== null && 'scope' in e

function priced(f: Family, t: Tokens, p: PriceTable): number {
  const { input, output } = p.prices[f]
  return (t.input * input + t.output * output + t.read * input * p.cacheRead + t.write * input * p.cacheWrite) / PER_MTOK
}

interface Turn { family?: Family; tokens: Tokens }

function turnOf(e: RouteLogEntry): Turn | undefined {
  const o = e.outcome
  if (!o || typeof o.inputTokens !== 'number') return undefined
  return {
    family: familyOf(text(o.answeredBy) ?? text(e.model) ?? ''),
    tokens: { input: count(o.inputTokens), output: count(o.outputTokens), read: count(o.cacheReadTokens), write: count(o.cacheCreationTokens) },
  }
}

/** The judge call's spend, when the entry recorded one (no caching: a one-shot request). */
function judgeCostOf(e: RouteLogEntry, p: PriceTable): number | undefined {
  const j = e.judge
  if (!j || typeof j.inputTokens !== 'number') return undefined
  return priced(familyOf(text(j.model) ?? '') ?? 'haiku', { input: count(j.inputTokens), output: count(j.outputTokens), read: 0, write: 0 }, p)
}

/** The spend estimate for `history`; `baseline` is the model to compare "everything on one model" against. */
export function summarizeHistory(history: unknown, prices: PriceTable, baseline?: string): string {
  const entries = (Array.isArray(history) ? history : []).filter(isEntry)
  if (entries.length === 0) return 'No routing decisions recorded yet.'

  const turns = entries.map(turnOf).filter((t): t is Turn => t !== undefined)
  const judgeCosts = entries.map(e => judgeCostOf(e, prices)).filter((c): c is number => c !== undefined)
  if (turns.length === 0 && judgeCosts.length === 0) {
    return `No token data yet in ${plural(entries.length, 'recorded decision')}: outcomes are attached when a turn or agent finishes.`
  }

  const known = turns.filter(t => t.family !== undefined)
  const unpriced = turns.length - known.length
  const byFamily = FAMILIES.map(f => {
    const mine = known.filter(t => t.family === f)
    return { family: f, turns: mine.length, cost: mine.reduce((sum, t) => sum + priced(f, t.tokens, prices), 0) }
  }).filter(r => r.turns > 0)

  const judgeCost = judgeCosts.reduce((sum, c) => sum + c, 0)
  const total = byFamily.reduce((sum, r) => sum + r.cost, 0) + judgeCost

  const lines = [
    `Routing stats: ${turns.length} of ${plural(entries.length, 'recorded decision')} have token data (the history keeps the newest 200).`,
    'Spend by model (estimate; list prices from the price table):',
    ...byFamily.map(r => `  ${r.family.padEnd(7)} ${plural(r.turns, 'turn').padEnd(9)} ${usd(r.cost)}`),
    ...(judgeCosts.length > 0 ? [`  judge   ${plural(judgeCosts.length, 'call').padEnd(9)} ${usd(judgeCost)}`] : []),
    ...(unpriced > 0 ? [`  ${plural(unpriced, 'turn')} on an unpriced model, left out`] : []),
    `Total: ${usd(total)}${judgeCosts.length > 0 ? ' (judge included)' : ''}`,
  ]

  const base = baseline ? familyOf(baseline) : undefined
  if (baseline && !base) {
    lines.push(`No price for baseline "${baseline.slice(0, 40)}", comparison skipped.`)
  } else if (baseline && base && known.length > 0) {
    const same = known.reduce((sum, t) => sum + priced(base, t.tokens, prices), 0)
    const diff = same - total
    const pct = same > 0 ? Math.round((Math.abs(diff) / same) * 100) : 0
    lines.push(
      `The same tokens all on ${baseline.slice(0, 40)}: ${usd(same)}`,
      diff >= 0 ? `Routing saved about ${usd(diff)} (${pct}%).` : `Routing cost about ${usd(-diff)} more (${pct}%).`,
    )
  }
  lines.push('Estimate only: it assumes the same tokens on the baseline, ignores cache lifetime, and leaves out the 100k-token price tier.')
  return lines.join('\n')
}
