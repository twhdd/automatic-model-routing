// Scoring for the router audit benchmark. Pure functions, no model calls.

const TIERS = ['simple', 'moderate', 'complex']
const RANK = { simple: 0, moderate: 1, complex: 2 }

// Cost-of-error matrix, rows = expected, cols = predicted. Fixed before any run.
// Under-routing is a quality risk (rework, wrong answer shipped) and costs more
// than over-routing, which only costs money. Opus over Sonnet is cheap (2x price);
// Sonnet over Haiku is 20x price, so simple->moderate is not free either.
const ERROR_WEIGHT = {
  simple:   { simple: 0, moderate: 1, complex: 1.5 },
  moderate: { simple: 3, moderate: 0, complex: 0.5 },
  complex:  { simple: 6, moderate: 3, complex: 0 },
}

// Relative spend per routed subagent, from input price per MTok (Haiku 0.10,
// Sonnet 2, Opus 4). A subagent's cost is dominated by its fixed context
// (~25-50k tokens observed), so price ratio approximates spend ratio.
const SPEND = { simple: 0.1, moderate: 2, complex: 4 }

function score(items, predict) {
  const conf = Object.fromEntries(TIERS.map(e => [e, Object.fromEntries(TIERS.map(p => [p, 0]))]))
  let exact = 0, under = 0, over = 0, weighted = 0, spend = 0, complexUnder = 0, simpleOver = 0
  const misses = []
  for (const it of items) {
    const p = predict(it)
    conf[it.expected][p]++
    if (p === it.expected) exact++
    else {
      if (RANK[p] < RANK[it.expected]) under++
      else over++
      misses.push({ id: it.id, expected: it.expected, got: p, text: it.description })
    }
    if (it.expected === 'complex' && p !== 'complex') complexUnder++
    if (it.expected === 'simple' && p !== 'simple') simpleOver++
    weighted += ERROR_WEIGHT[it.expected][p]
    spend += SPEND[p]
  }
  const n = items.length
  const per = {}
  for (const t of TIERS) {
    const tp = conf[t][t]
    const predicted = TIERS.reduce((s, e) => s + conf[e][t], 0)
    const actual = TIERS.reduce((s, p) => s + conf[t][p], 0)
    per[t] = { precision: predicted ? tp / predicted : NaN, recall: actual ? tp / actual : NaN, n: actual }
  }
  const ideal = items.reduce((s, it) => s + SPEND[it.expected], 0)
  const allSonnet = n * SPEND.moderate
  return {
    n, exact, accuracy: exact / n, under, over, complexUnder, simpleOver,
    weightedError: weighted / n, spendVsSonnet: spend / allSonnet, spendVsIdeal: spend / ideal,
    per, conf, misses,
  }
}

const pct = x => (Number.isNaN(x) ? '  n/a' : `${(x * 100).toFixed(0).padStart(3)}%`)

function report(name, r) {
  const lines = [
    `### ${name}  (n=${r.n})`,
    `accuracy ${pct(r.accuracy)} | under ${r.under} | over ${r.over} | complex under-routed ${r.complexUnder} | simple over-routed ${r.simpleOver} | weighted error ${r.weightedError.toFixed(3)} | spend vs all-Sonnet ${pct(r.spendVsSonnet)} | spend vs ideal ${pct(r.spendVsIdeal)}`,
    `per tier: ` + TIERS.map(t => `${t} P ${pct(r.per[t].precision)} R ${pct(r.per[t].recall)}`).join(' | '),
    `confusion (rows expected, cols predicted S/M/C): ` + TIERS.map(e => `${e[0].toUpperCase()}[${TIERS.map(p => r.conf[e][p]).join(' ')}]`).join(' '),
  ]
  return lines.join('\n')
}

module.exports = { TIERS, RANK, ERROR_WEIGHT, SPEND, score, report }
