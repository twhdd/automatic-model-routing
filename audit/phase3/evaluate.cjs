// Phase 2 evaluation. No model calls: combines labels, real judge replies
// (run-judge.cjs) and the shipped classifier code (src/ compiled to CommonJS).
//
// usage: node audit/phase2/evaluate.cjs <compiled-src-dir> <items.json> <labels.json> <split|all> <results.jsonl...>
//   items.json:  [{ id, description, prompt, split }]
//   labels.json: [{ id, tier }]
//
// Classifiers compared (each falls back to the keyword tier when its judge
// call gives no usable answer, exactly as the code does):
//   keyword       classify() alone (useModelClassifier: false)
//   hybrid        Phase 1 as shipped: shipped judge prompt ("cur") only when the
//                 keyword result is ambiguous or has no evidence; raise-only
//   cur-alone     shipped judge prompt on every task, its label alone
//   alt-alone     the audit's alternative prompt on every task, its label alone
//   new-low       Phase 2 judge-first: new prompt, effort low, 5 s timeout, + floors
//   new-def       same prompt, no effort setting, 15 s timeout, + floors
//   new-low-nofloor  new-low without the safety floors (shows what floors do)

const fs = require('fs')
const path = require('path')

const [buildDir, itemsFile, labelsFile, splitArg, ...resultFiles] = process.argv.slice(2)
const build = path.resolve(buildDir)
const { classify, safetyFloor, applyJudge, maxTier } = require(path.join(build, 'classifier.js'))
const { parseJudge } = require(path.join(build, 'llm.js'))

const TIERS = ['simple', 'moderate', 'complex']
const RANK = { simple: 0, moderate: 1, complex: 2 }
// Cost-of-error weights, identical to the frozen audit (audit/score.cjs).
const ERROR_WEIGHT = {
  simple: { simple: 0, moderate: 1, complex: 1.5 },
  moderate: { simple: 3, moderate: 0, complex: 0.5 },
  complex: { simple: 6, moderate: 3, complex: 0 },
}

// ---- prices (ASSUMPTION: Claude API list prices per MTok, from the claude-api
// skill reference in this environment; cache write 1.25x input, read 0.1x).
const PRICE = { simple: { in: 0.10, out: 0.50 }, moderate: { in: 2, out: 10 }, complex: { in: 4, out: 20 } }
// ---- subagent token profile (MEASURED once, local transcripts: one real
// 14-turn Explore subagent). The same profile is assumed for every model.
const PROFILE = { in: 114, cw: 46055, cr: 377337, out: 8963 }
const subagentCost = t => (PROFILE.in + 1.25 * PROFILE.cw + 0.1 * PROFILE.cr) * PRICE[t].in / 1e6 + PROFILE.out * PRICE[t].out / 1e6
// ---- retry ASSUMPTION: a task routed below its tier fails and is re-run at
// the right tier with probability 0.5 (one tier low) or 0.8 (two tiers low).
const FAIL = { 1: 0.5, 2: 0.8 }

const items = JSON.parse(fs.readFileSync(itemsFile, 'utf8'))
const labels = Object.fromEntries(JSON.parse(fs.readFileSync(labelsFile, 'utf8')).map(l => [l.id, l.tier]))
const pool = items.filter(it => labels[it.id] && (splitArg === 'all' || it.split === splitArg))

const judge = {}
for (const f of resultFiles) {
  for (const line of fs.readFileSync(f, 'utf8').split('\n').filter(Boolean)) {
    const r = JSON.parse(line)
    if (r.id) (judge[r.id] ??= {})[r.variant] = r
  }
}
const oldParse = t => { const m = /\b(simple|moderate|complex)\b/i.exec(t ?? ''); return m ? m[1].toLowerCase() : undefined }
const text = it => `${it.description}\n${it.prompt}`

// Each classifier returns { tier, call } where call is the judge result used (or undefined).
const CLASSIFIERS = {
  keyword: it => ({ tier: classify(text(it)).tier }),
  hybrid: it => {
    const c = classify(text(it))
    if (!(c.ambiguous || c.noEvidence)) return { tier: c.tier }
    const r = judge[it.id]?.cur
    const l = r?.answered ? oldParse(r.text) : undefined
    return { tier: l ? maxTier(c.baseTier, l) : c.tier, call: r }
  },
  'cur-alone': it => { const r = judge[it.id]?.cur; const l = r?.answered ? oldParse(r.text) : undefined; return { tier: l ?? classify(text(it)).tier, call: r } },
  'alt-alone': it => { const r = judge[it.id]?.alt; const l = r?.answered ? oldParse(r.text) : undefined; return { tier: l ?? classify(text(it)).tier, call: r } },
  'new-low': it => newJudge(it, 'new-low', true),
  'new-def': it => newJudge(it, 'new-def', true),
  'new-low-nofloor': it => newJudge(it, 'new-low', false),
}
function newJudge(it, variant, floors) {
  const c = classify(text(it))
  const r = judge[it.id]?.[variant]
  const v = r?.answered ? parseJudge(r.text) : undefined
  if (!v) return { tier: c.tier, call: r, fellBack: true }
  const floor = floors ? safetyFloor(text(it)) : { tier: 'simple', rules: [] }
  return { tier: applyJudge(c, v.tier, floor).tier, call: r }
}

const q = (xs, p) => { if (!xs.length) return NaN; const s = [...xs].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(p * s.length))] }
const judgeCost = r => r?.usage ? ((r.usage.input_tokens ?? 0) * PRICE.simple.in + (r.usage.output_tokens ?? 0) * PRICE.simple.out) / 1e6 : 0

function evaluate(name) {
  const f = CLASSIFIERS[name]
  const conf = Object.fromEntries(TIERS.map(e => [e, Object.fromEntries(TIERS.map(p => [p, 0]))]))
  let exact = 0, weighted = 0, sub = 0, subRetry = 0, jCost = 0, calls = 0, missing = 0, fails = 0, malformed = 0, timeouts = 0, c2s = 0
  const lat = [], outTok = [], dist = { simple: 0, moderate: 0, complex: 0 }, misses = []
  for (const it of pool) {
    const want = labels[it.id]
    const { tier, call, fellBack } = f(it)
    conf[want][tier]++
    dist[tier]++
    if (tier === want) exact++
    else misses.push(`${it.id} ${want}→${tier} ${it.description}`)
    if (want === 'complex' && tier === 'simple') c2s++
    weighted += ERROR_WEIGHT[want][tier]
    const cost = subagentCost(tier)
    sub += cost
    const gap = RANK[want] - RANK[tier]
    subRetry += cost + (gap > 0 ? FAIL[gap] * subagentCost(want) : 0)
    if (call === undefined && name !== 'keyword' && name !== 'hybrid') missing++
    if (call) {
      calls++
      jCost += judgeCost(call)
      if (typeof call.ms === 'number') lat.push(call.ms)
      if (call.usage?.output_tokens !== undefined) outTok.push(call.usage.output_tokens)
      if (!call.answered) { fails++; if (call.reason === 'aborted') timeouts++ }
      else if (fellBack) malformed++
    }
  }
  const n = pool.length
  const per = {}
  for (const t of TIERS) {
    const tp = conf[t][t]
    const pred = TIERS.reduce((s, e) => s + conf[e][t], 0)
    const act = TIERS.reduce((s, p) => s + conf[t][p], 0)
    const P = pred ? tp / pred : NaN, R = act ? tp / act : NaN
    per[t] = { P, R, F1: P + R ? (2 * P * R) / (P + R) : NaN, n: act }
  }
  const allSonnet = n * subagentCost('moderate'), allOpus = n * subagentCost('complex')
  const ideal = pool.reduce((s, it) => s + subagentCost(labels[it.id]), 0)
  return {
    name, n, accuracy: exact / n, weightedError: weighted / n, per, conf, c2s, dist, misses,
    calls, missing, fails, timeouts, malformed,
    latency: { median: q(lat, 0.5), p90: q(lat, 0.9), max: lat.length ? Math.max(...lat) : NaN, mean: lat.length ? lat.reduce((a, b) => a + b, 0) / lat.length : NaN, over5s: lat.filter(x => x > 5000).length },
    outTokens: { median: q(outTok, 0.5), max: outTok.length ? Math.max(...outTok) : NaN },
    cost: { judge: jCost, subagents: sub, subagentsRetry: subRetry, total: sub + jCost, totalRetry: subRetry + jCost, allSonnet, allOpus, ideal },
  }
}

const pct = x => (Number.isNaN(x) ? 'n/a' : `${(x * 100).toFixed(1)}%`)
const usd = x => `$${x.toFixed(x < 0.01 ? 5 : 3)}`
const names = (process.env.ONLY ? process.env.ONLY.split(',') : Object.keys(CLASSIFIERS))
const results = names.map(evaluate)
console.log(`split=${splitArg} n=${pool.length} labels=${path.basename(labelsFile)}`)
console.log('| classifier | acc | weighted err | simple P/R/F1 | moderate P/R/F1 | complex P/R/F1 | complex→simple | S/M/C predicted | judge fails (timeouts) / malformed | judge median/p90/max ms | total vs all-Sonnet | vs all-Opus | with retries vs all-Sonnet |')
console.log('|---|---|---|---|---|---|---|---|---|---|---|---|---|')
for (const r of results) {
  const prf = t => `${pct(r.per[t].P)}/${pct(r.per[t].R)}/${pct(r.per[t].F1)}`
  console.log(`| ${r.name} | ${pct(r.accuracy)} | ${r.weightedError.toFixed(3)} | ${prf('simple')} | ${prf('moderate')} | ${prf('complex')} | ${r.c2s} | ${r.dist.simple}/${r.dist.moderate}/${r.dist.complex} | ${r.calls ? `${r.fails} (${r.timeouts}) / ${r.malformed}` : '–'} | ${r.calls ? `${r.latency.median}/${r.latency.p90}/${r.latency.max}` : '–'} | ${pct(r.cost.total / r.cost.allSonnet)} | ${pct(r.cost.total / r.cost.allOpus)} | ${pct(r.cost.totalRetry / r.cost.allSonnet)} |`)
}
if (process.env.DETAIL) {
  for (const r of results) {
    console.log(`\n## ${r.name}`)
    console.log(`confusion rows=expected cols=predicted S/M/C: ` + TIERS.map(e => `${e[0].toUpperCase()}[${TIERS.map(p => r.conf[e][p]).join(' ')}]`).join(' '))
    console.log(`cost (USD, n=${r.n}): judge ${usd(r.cost.judge)} (${r.calls} calls, ${usd(r.calls ? r.cost.judge / r.calls : 0)}/call) | subagents ${usd(r.cost.subagents)} | total ${usd(r.cost.total)} | per task ${usd(r.cost.total / r.n)} | all-Sonnet ${usd(r.cost.allSonnet)} | all-Opus ${usd(r.cost.allOpus)} | ideal ${usd(r.cost.ideal)} | with retries ${usd(r.cost.totalRetry)}`)
    console.log(`judge latency mean ${Math.round(r.latency.mean)} ms, >5s ${r.latency.over5s}; output tokens median ${r.outTokens.median}, max ${r.outTokens.max}; calls missing ${r.missing}`)
    if (process.env.DETAIL === 'misses') r.misses.forEach(m => console.log('  miss', m))
  }
}
if (process.env.JSON_OUT) fs.writeFileSync(process.env.JSON_OUT, JSON.stringify(results.map(({ misses, ...r }) => r), null, 1))
