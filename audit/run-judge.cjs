// REAL model calls. Runs the shipped judge prompt ("cur") and the audit's
// alternative prompt ("alt") on each dataset item through Claude Code's own
// $.model.complete, using an audit-only scratch mod (see BENCHMARK_REPORT.md).
// One headless session; user settings are NOT loaded (--setting-sources
// project,local), so no installed plugin (including this router) runs.
//
// usage: node audit/run-judge.cjs <judgebench-plugin-dir> <out.jsonl> [limit]
// cost: ~240 Haiku calls of ~300 input / ~5 output tokens (~$0.01 at $0.10/$0.50 per MTok)

const { spawn } = require('child_process')
const fs = require('fs')
const os = require('os')
const { DATASET } = require('./dataset.cjs')

const [pluginDir, outFile, limit] = process.argv.slice(2)
const items = DATASET.slice(0, limit ? Number(limit) : DATASET.length)
const jobs = []
for (const it of items) for (const v of ['cur', 'alt']) jobs.push({ id: it.id, v, text: `${it.description}\n${it.prompt}` })

const args = ['-p', '--model', 'haiku', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--setting-sources', 'project,local', '--no-session-persistence', '--plugin-dir', pluginDir]
const child = spawn('claude', args, { cwd: os.tmpdir(), env: { ...process.env, MSYS_NO_PATHCONV: '1' }, shell: process.platform === 'win32' })
const out = fs.createWriteStream(outFile)
let i = -1
function send() {
  i++
  if (i >= jobs.length) { child.stdin.end(); return }
  const j = jobs[i]
  const b64 = Buffer.from(j.text, 'utf8').toString('base64')
  child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: `/jb ${j.v} ${b64}` }] } }) + '\n')
}
let buf = ''
child.stdout.on('data', d => {
  buf += d
  let k
  while ((k = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, k); buf = buf.slice(k + 1)
    const m = /JB(\{.*?\})JB/.exec(line.replace(/\\"/g, '"').replace(/\\\\/g, '\\'))
    if (m && i < jobs.length && !jobs[i].done) {
      jobs[i].done = true
      out.write(JSON.stringify({ id: jobs[i].id, ...JSON.parse(m[1]) }) + '\n')
    }
    if (line.includes('"type":"result"')) {
      if (!jobs[i]?.done) out.write(JSON.stringify({ id: jobs[i]?.id, variant: jobs[i]?.v, error: 'no JB payload', raw: line.slice(0, 400) }) + '\n')
      process.stderr.write(`\r${i + 1}/${jobs.length}`)
      send()
    }
  }
})
child.stderr.on('data', d => process.stderr.write(String(d)))
child.on('close', code => out.end(() => console.log(`\nexit ${code}`)))
send()
