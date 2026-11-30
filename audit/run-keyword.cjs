// Keyword classifier alone, on the audit dataset. Deterministic, no model calls.
// usage: node audit/run-keyword.cjs <compiled-src-dir> [out.json]
// <compiled-src-dir> holds src/*.ts compiled to CommonJS (see BENCHMARK_REPORT.md).

const path = require('path')
const fs = require('fs')
const { DATASET } = require('./dataset.cjs')
const { score, report } = require('./score.cjs')

const build = path.resolve(process.argv[2])
const { classify } = require(path.join(build, 'classifier.js'))

// The text agent.spawn classifies: `${description}\n${prompt}` (hooks/register.ts).
const text = it => `${it.description}\n${it.prompt}`
const rows = DATASET.map(it => {
  const t0 = process.hrtime.bigint()
  const c = classify(text(it), { moderate: 1, complex: 4 })
  const us = Number(process.hrtime.bigint() - t0) / 1000
  return { id: it.id, split: it.split, tier: c.tier, baseTier: c.baseTier, score: c.score, ambiguous: c.ambiguous, noEvidence: c.noEvidence, signals: c.signals, us }
})
if (process.argv[3]) fs.writeFileSync(process.argv[3], JSON.stringify(rows, null, 1))

const byId = Object.fromEntries(rows.map(r => [r.id, r]))
for (const split of ['dev', 'holdout', 'all']) {
  const items = DATASET.filter(d => split === 'all' || d.split === split)
  console.log(report(`keyword only — ${split}`, score(items, it => byId[it.id].tier)))
}
const gated = rows.filter(r => r.ambiguous || r.noEvidence).length
console.log(`judge would be consulted (ambiguous || noEvidence) on ${gated}/${rows.length}`)
const lat = rows.map(r => r.us).sort((a, b) => a - b)
console.log(`latency µs: median ${lat[lat.length >> 1].toFixed(1)}, max ${lat[lat.length - 1].toFixed(1)}`)
