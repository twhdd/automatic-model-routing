// Phase 3 copy of audit/phase2/run-judge.cjs: uses audit/phase3/bench (adds the
// `main-low` variant, the main-session request with no agent type) and an
// item's `text` verbatim when present.
// REAL model calls. Runs judge variants on dataset items through Claude Code's
// own $.model.complete via the audit-only bench mod (audit/phase2/bench).
// Headless sessions with user settings NOT loaded (--setting-sources
// project,local), so no installed plugin (including this router) runs.
//
// usage: node audit/phase2/run-judge.cjs <items.json> <variants,comma> <out.jsonl> [shards=4]
// items.json: [{ id, description, prompt }]
// Before running it copies src/llm.ts and src/config.ts into the bench mod and
// checks they are byte-identical, so "new-*" variants send the shipped request.

const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const path = require('path')

const [itemsFile, variantsArg, outFile, shardsArg] = process.argv.slice(2)
const repo = path.resolve(__dirname, '..', '..')
const bench = path.join(__dirname, 'bench')
for (const f of ['llm.ts', 'config.ts']) {
  const src = path.join(repo, 'src', f)
  const dst = path.join(bench, 'hooks', f)
  fs.copyFileSync(src, dst)
  if (!fs.readFileSync(src).equals(fs.readFileSync(dst))) throw new Error(`copy mismatch: ${f}`)
}

const items = JSON.parse(fs.readFileSync(itemsFile, 'utf8'))
const variants = variantsArg.split(',')
const jobs = []
// 9c: an item with `previous` sends it to the main-low judge, as the router does.
const jobText = (it, v) => v === 'main-low' && it.previous !== undefined
  ? JSON.stringify({ task: it.text, previous: it.previous })
  : it.text ?? `${it.description}\n${it.prompt}`
for (const it of items) for (const v of variants) jobs.push({ id: it.id, v, text: jobText(it, v) })
const shards = Math.max(1, Number(shardsArg || 4))
const out = fs.createWriteStream(outFile, { flags: 'a' })
let finished = 0
let doneShards = 0

function runShard(k) {
  const mine = jobs.filter((_, i) => i % shards === k)
  const args = ['-p', '--model', 'haiku', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
    '--setting-sources', 'project,local', '--no-session-persistence', '--plugin-dir', bench]
  const child = spawn('claude', args, { cwd: os.tmpdir(), env: { ...process.env, MSYS_NO_PATHCONV: '1' }, shell: process.platform === 'win32' })
  let i = -1
  const send = () => {
    i++
    if (i >= mine.length) { child.stdin.end(); return }
    const j = mine[i]
    const b64 = Buffer.from(j.text, 'utf8').toString('base64')
    child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `/jb ${j.v} ${b64}` }] } }) + '\n')
  }
  let buf = ''
  child.stdout.on('data', d => {
    buf += d
    let n
    while ((n = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, n); buf = buf.slice(n + 1)
      const m = /JB(\{.*?\})JB/.exec(line.replace(/\\"/g, '"').replace(/\\\\/g, '\\'))
      if (m && i < mine.length && !mine[i].done) {
        mine[i].done = true
        let payload
        try { payload = JSON.parse(m[1]) } catch { payload = { variant: mine[i].v, error: 'unparsable payload', raw: m[1].slice(0, 300) } }
        out.write(JSON.stringify({ id: mine[i].id, ...payload }) + '\n')
      }
      if (line.includes('"type":"result"')) {
        if (i < mine.length && !mine[i]?.done) out.write(JSON.stringify({ id: mine[i]?.id, variant: mine[i]?.v, error: 'no JB payload', raw: line.slice(0, 300) }) + '\n')
        finished++
        process.stderr.write(`\r${finished}/${jobs.length}`)
        send()
      }
    }
  })
  child.stderr.on('data', d => process.stderr.write(String(d)))
  child.on('close', code => {
    if (code) process.stderr.write(`\nshard ${k} exit ${code}\n`)
    if (++doneShards === shards) out.end(() => console.log(`\ndone ${finished}/${jobs.length}`))
  })
  send()
}
for (let k = 0; k < shards; k++) runShard(k)
