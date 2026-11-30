// Combines the keyword results and the real judge replies, and scores every
// classifier variant on dev / holdout / all. No model calls.
// usage: node audit/analyze.cjs [results-keyword.json] [results-judge.jsonl]
const fs = require('fs')
const path = require('path')
const { DATASET } = require('./dataset.cjs')
const { score, report, RANK, TIERS } = require('./score.cjs')

const kwFile = process.argv[2] || path.join(__dirname, 'results-keyword.json')
const jFile = process.argv[3] || path.join(__dirname, 'results-judge.jsonl')
const kw = Object.fromEntries(JSON.parse(fs.readFileSync(kwFile, 'utf8')).map(r => [r.id, r]))
const judge = {}
for (const line of fs.readFileSync(jFile, 'utf8').split('\n').filter(Boolean)) {
  const r = JSON.parse(line)
  ;(judge[r.id] ??= {})[r.variant] = r
}

// Same parser as src/llm.ts parseJudge.
const parse = t => { const m = /\b(simple|moderate|complex)\b/i.exec(t ?? ''); return m ? m[1].toLowerCase() : undefined }
const conf = t => (/\blow\b/i.test(t ?? '') ? 'low' : /\bhigh\b/i.test(t ?? '') ? 'high' : undefined)
const max = (a, b) => (RANK[a] >= RANK[b] ? a : b)
const up = t => TIERS[Math.min(2, RANK[t] + 1)]
const cur = id => parse(judge[id]?.cur?.text)
const alt = id => parse(judge[id]?.alt?.text)
const altConf = id => conf(judge[id]?.alt?.text)
const gated = id => kw[id].ambiguous || kw[id].noEvidence

// Each variant returns { tier, calls } where calls = judge calls it would make.
const VARIANTS = {
  'A keyword only': id => ({ tier: kw[id].tier, calls: 0 }),
  'B shipped judge alone': id => ({ tier: cur(id) ?? 'moderate', calls: 1 }),
  'C hybrid as shipped (gated, max)': id => gated(id)
    ? { tier: cur(id) ? max(kw[id].baseTier, cur(id)) : kw[id].tier, calls: 1 }
    : { tier: kw[id].tier, calls: 0 },
  'D hybrid, judge on every task (max)': id => ({ tier: cur(id) ? max(kw[id].baseTier, cur(id)) : kw[id].tier, calls: 1 }),
  'E alt judge alone': id => ({ tier: alt(id) ?? kw[id].tier, calls: 1 }),
  'F alt; low conf → max(alt, keyword)': id => {
    const a = alt(id); if (!a) return { tier: kw[id].tier, calls: 1 }
    return { tier: altConf(id) === 'low' ? max(a, kw[id].tier) : a, calls: 1 }
  },
  'G alt; low conf → one tier up': id => {
    const a = alt(id); if (!a) return { tier: kw[id].tier, calls: 1 }
    return { tier: altConf(id) === 'low' ? up(a) : a, calls: 1 }
  },
  'H keyword-confident simple skips judge, else alt': id => {
    const k = kw[id]
    if (k.baseTier === 'simple' && k.score <= -1.5) return { tier: 'simple', calls: 0 }
    return { tier: alt(id) ?? k.tier, calls: 1 }
  },
}

const ids = DATASET.map(d => d.id)
const missing = ids.filter(id => !judge[id]?.cur || !judge[id]?.alt)
if (missing.length) console.log(`WARNING: judge replies missing for ids ${missing.join(',')}`)
const unparsed = v => ids.filter(id => judge[id]?.[v] && !parse(judge[id][v].text))
console.log(`unparseable replies: cur ${unparsed('cur').length}, alt ${unparsed('alt').length}`)

const out = {}
for (const [name, fn] of Object.entries(VARIANTS)) {
  for (const split of ['dev', 'holdout', 'all']) {
    const items = DATASET.filter(d => split === 'all' || d.split === split)
    const r = score(items, it => fn(it.id).tier)
    const calls = items.reduce((s, it) => s + fn(it.id).calls, 0)
    ;(out[name] ??= {})[split] = { ...r, judgeCallsPerTask: calls / items.length }
    console.log(report(`${name} — ${split}`, r) + `\njudge calls per task ${(calls / items.length).toFixed(2)}\n`)
  }
}

// Judge cost and latency, from the real replies.
for (const v of ['cur', 'alt']) {
  const rs = ids.map(id => judge[id]?.[v]).filter(Boolean)
  const ms = rs.map(r => r.ms).sort((a, b) => a - b)
  const inT = rs.reduce((s, r) => s + (r.usage?.input_tokens ?? 0), 0) / rs.length
  const outT = rs.reduce((s, r) => s + (r.usage?.output_tokens ?? 0), 0) / rs.length
  const usd = (inT * 0.10 + outT * 0.50) / 1e6
  const q = p => ms[Math.min(ms.length - 1, Math.floor(p * ms.length))]
  console.log(`judge ${v}: n ${rs.length}, answered ${rs.filter(r => r.answered).length}, input ${inT.toFixed(0)} tok, output ${outT.toFixed(1)} tok, $${usd.toFixed(6)}/call, latency median ${q(0.5)} ms p90 ${q(0.9)} ms max ${ms[ms.length - 1]} ms`)
}

// Agreement and per-category accuracy for the main variants.
const cats = [...new Set(DATASET.map(d => d.category))]
console.log('\nper-category accuracy (all splits): ' + ['A keyword only', 'C hybrid as shipped (gated, max)', 'B shipped judge alone', 'E alt judge alone'].map(n => n.split(' ')[0]).join(' / '))
for (const c of cats) {
  const items = DATASET.filter(d => d.category === c)
  const acc = n => (items.filter(it => VARIANTS[n](it.id).tier === it.expected).length / items.length * 100).toFixed(0).padStart(3) + '%'
  console.log(`  ${c.padEnd(18)} n=${String(items.length).padStart(2)}  ${['A keyword only', 'C hybrid as shipped (gated, max)', 'B shipped judge alone', 'E alt judge alone'].map(acc).join(' / ')}`)
}
for (const style of ['user', 'brief']) {
  const items = DATASET.filter(d => d.style === style)
  const acc = n => (items.filter(it => VARIANTS[n](it.id).tier === it.expected).length / items.length * 100).toFixed(0) + '%'
  console.log(`  style ${style.padEnd(6)} n=${items.length}: A ${acc('A keyword only')}, C ${acc('C hybrid as shipped (gated, max)')}, B ${acc('B shipped judge alone')}, E ${acc('E alt judge alone')}`)
}
// Judge said lower than the final shipped tier (i.e. the "cannot downgrade" rule bit).
const blocked = DATASET.filter(d => gated(d.id) && cur(d.id) && RANK[cur(d.id)] < RANK[kw[d.id].baseTier])
console.log(`\nshipped hybrid: judge consulted on ${DATASET.filter(d => gated(d.id)).length}/120; judge wanted a LOWER tier than keyword base on ${blocked.length} of those (ignored by design): ` +
  blocked.map(d => `#${d.id}(${d.expected}; kw ${kw[d.id].baseTier}, judge ${cur(d.id)})`).join(' '))

fs.writeFileSync(path.join(__dirname, 'results-summary.json'), JSON.stringify(out, (k, v) => (k === 'misses' ? undefined : v), 1))
