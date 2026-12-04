// Builds the Phase 2 dataset. Rules fixed before any labeling or judge run:
// - sources: raw/gen-a.json and raw/gen-b.json, written by two independent
//   Sonnet subagents that never saw the judge prompt, the labels or the repo.
//   (No real-transcript items: copying transcript text into the repo was not
//   permitted, so the set is entirely synthetic. See PHASE2_REPORT.md.)
// - near-duplicates (word-set Jaccard >= 0.6) against the frozen audit dataset
//   and within the new set are dropped (the later item goes).
// - split: dev when sha256(description\nprompt) starts with 0-3 (~25%),
//   else holdout.
const fs = require('fs'), path = require('path'), crypto = require('crypto')
const here = __dirname
const { DATASET: FROZEN } = require('../dataset.cjs')
const words = s => new Set(s.toLowerCase().match(/[a-z0-9_.]+/g) || [])
const jac = (a, b) => { let i = 0; for (const x of a) if (b.has(x)) i++; return i / (a.size + b.size - i || 1) }
const frozen = FROZEN.map(d => words(`${d.description} ${d.prompt}`))
const gen = [...JSON.parse(fs.readFileSync(path.join(here, 'raw/gen-a.json'), 'utf8')).map(x => ({ ...x, source: 'gen-a' })),
             ...JSON.parse(fs.readFileSync(path.join(here, 'raw/gen-b.json'), 'utf8')).map(x => ({ ...x, source: 'gen-b' }))]
const kept = [], dropped = []
for (const it of gen) {
  const w = words(`${it.description} ${it.prompt}`)
  const f = frozen.findIndex(x => jac(x, w) >= 0.6)
  const k = kept.findIndex(x => jac(x._w, w) >= 0.6)
  if (f >= 0 || k >= 0) { dropped.push({ desc: it.description, vs: f >= 0 ? `frozen#${FROZEN[f].id}` : `new:${kept[k].description}` }); continue }
  kept.push({ ...it, _w: w })
}
const items = kept.map((it, i) => {
  const h = crypto.createHash('sha256').update(`${it.description}\n${it.prompt}`).digest('hex')
  return { id: `p2-${String(i + 1).padStart(3, '0')}`, source: it.source, style: it.style || 'user', split: '0123'.includes(h[0]) ? 'dev' : 'holdout', description: it.description, prompt: it.prompt }
})
fs.writeFileSync(path.join(here, 'items.json'), JSON.stringify(items, null, 1))
fs.writeFileSync(path.join(here, 'items-unlabeled.json'), JSON.stringify(items.map(({ id, description, prompt }) => ({ id, description, prompt })), null, 1))
const count = f => items.filter(f).length
console.log({ total: items.length, dev: count(x => x.split === 'dev'), holdout: count(x => x.split === 'holdout'), brief: count(x => x.style === 'brief'), dropped: dropped.length })
dropped.forEach(d => console.log('dropped:', d.desc, '~', d.vs))
