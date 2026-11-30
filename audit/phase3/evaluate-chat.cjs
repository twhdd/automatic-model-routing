// Phase 3 (9b): the FULL main-session decision on chat-style messages.
// No model calls here; judge replies come from run-judge.cjs (variant main-low).
//
// usage:
//   node audit/phase3/evaluate-chat.cjs <build> plan  <items.json> <judge-items.json>
//       writes the items planMain sends to the judge (as the router would)
//   node audit/phase3/evaluate-chat.cjs <build> score <items.json> <labels.json> <judge.jsonl>
// <build>: src/ compiled to CommonJS, e.g.
//   npx tsc src/*.ts --outDir <build> --module commonjs --target es2022 --moduleResolution node --skipLibCheck
//
// Facts per item: the previous turn ran on its writer-given difficulty's tier model,
// there is no usage yet (so the cost check routes by tier), no caution, no override.

const fs = require('fs')
const path = require('path')

const [buildDir, mode, itemsFile, a, b] = process.argv.slice(2)
const B = path.resolve(buildDir)
const { parseConfig } = require(path.join(B, 'config.js'))
const { EMPTY_STATS } = require(path.join(B, 'cost.js'))
const { NO_CAUTION } = require(path.join(B, 'caution.js'))
const { planMain, afterJudge } = require(path.join(B, 'main.js'))
const { classify, safetyFloor, applyJudge } = require(path.join(B, 'classifier.js'))
const { parseJudge } = require(path.join(B, 'llm.js'))
const { isPushback } = require(path.join(B, 'signals.js'))

const config = parseConfig({ routeMainLoop: true }).config
const items = JSON.parse(fs.readFileSync(itemsFile, 'utf8'))

function facts(it) {
  const prevModel = config.models[it.previousDifficulty]
  return {
    text: it.message, previousText: it.previous, previousTier: it.previousDifficulty, previousModel: prevModel,
    breakagePending: false, caution: NO_CAUTION, currentModel: prevModel, config, stats: EMPTY_STATS,
    nowMs: 0, ttlMs: 3_600_000,
  }
}

if (mode === 'plan') {
  const need = items.filter(it => planMain(facts(it)).judge).map(it => ({ id: it.id, text: it.message, previous: it.previous }))
  fs.writeFileSync(a, JSON.stringify(need, null, 1))
  console.log(`${need.length} of ${items.length} need the judge`)
  process.exit(0)
}

const labels = Object.fromEntries(JSON.parse(fs.readFileSync(a, 'utf8')).map(l => [l.id, l]))
const replies = Object.fromEntries(fs.readFileSync(b, 'utf8').split('\n').filter(Boolean).map(JSON.parse).map(r => [r.id, r]))

const TIERS = ['simple', 'moderate', 'complex']
const rows = []
for (const it of items) {
  const f = facts(it)
  const L = labels[it.id]
  if (!L) throw new Error(`no label for ${it.id}`)
  const p = planMain(f)
  let o, judge = 'skipped', judgePush = false, ms
  if (p.judge) {
    const r = replies[it.id]
    const v = r && r.answered ? parseJudge(r.text) : undefined
    ms = r?.ms
    const c = classify(it.message, config.thresholds)
    if (v) {
      judge = 'answered'
      judgePush = v.pushback
      o = afterJudge(f, applyJudge(c, v.tier, safetyFloor(it.message)).tier, v.pushback)
    } else {
      judge = r ? `fallback (${r.reason || r.error || 'malformed'})` : 'missing'
      o = afterJudge(f, c.tier, false)
    }
  } else {
    o = p.outcome
  }
  rows.push({
    id: it.id, message: it.message, label: L, tier: o.tier, model: o.decision.model,
    skipped: o.skipped, escalation: o.escalation, followUp: o.followUp,
    pushback: isPushback(it.message, it.previous) || judgePush, judge, ms,
  })
}

const n = rows.length
const acc = rows.filter(r => r.tier === r.label.tier).length / n
const conf = Object.fromEntries(TIERS.map(t => [t, Object.fromEntries(TIERS.map(u => [u, 0]))]))
for (const r of rows) conf[r.label.tier][r.tier]++
const pr = key => {
  const tp = rows.filter(r => r[key] && r.label[key]).length
  const fp = rows.filter(r => r[key] && !r.label[key]).length
  const fn = rows.filter(r => !r[key] && r.label[key]).length
  return { tp, fp, fn, precision: tp + fp ? tp / (tp + fp) : 1, recall: tp + fn ? tp / (tp + fn) : 1 }
}
const fu = pr('followUp'), pb = pr('pushback')
const skipped = rows.filter(r => r.judge === 'skipped').length
const fallbacks = rows.filter(r => r.judge.startsWith('fallback') || r.judge === 'missing').length
const lat = rows.map(r => r.ms).filter(x => typeof x === 'number').sort((x, y) => x - y)
const q = p => lat.length ? lat[Math.min(lat.length - 1, Math.floor(p * lat.length))] : null

const gate = { tier: acc >= 0.8, complexToSimple: conf.complex.simple === 0, followUp: fu.precision >= 0.9, pushback: pb.precision >= 0.9 }
const summary = {
  n, accuracy: acc, confusion: conf, complexToSimple: conf.complex.simple, followUp: fu, pushback: pb,
  judgeSkipRate: skipped / n, judgeCalls: n - skipped, judgeFallbacks: fallbacks,
  judgeLatencyMs: { median: q(0.5), p90: q(0.9), max: lat[lat.length - 1] ?? null },
  gate, go: Object.values(gate).every(Boolean),
}
console.log(JSON.stringify(summary, null, 1))
console.log('\nMisses (tier, followUp or pushback):')
for (const r of rows) {
  const bad = [r.tier !== r.label.tier && `tier ${r.label.tier}→${r.tier}`, r.followUp !== r.label.followUp && `followUp ${r.label.followUp}→${r.followUp}`,
    r.pushback !== r.label.pushback && `pushback ${r.label.pushback}→${r.pushback}`].filter(Boolean)
  if (bad.length) console.log(`  ${r.id} [${bad.join(', ')}] via ${r.skipped ?? 'judge'}${r.escalation ? '/' + r.escalation : ''} (${r.judge}): ${r.message.slice(0, 90).replace(/\n/g, ' ')}`)
}
