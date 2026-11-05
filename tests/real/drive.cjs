// Like drive.cjs, plus interrupts. A message may be followed by directives:
//   @int:<ms>                 interrupt <ms> after that message was sent
//   @intOn:<substring>:<ms>   interrupt <ms> after a stdout line contains <substring> (once)
// Each message after the first waits for the previous `result` line.
// usage: node drive2.cjs <name> <cwd> <model> <settings|-> <plugin|-> <msg|directive>...
const { spawn } = require('child_process')
const fs = require('fs')
const path = require('path')
const [name, cwd, model, settings, plugin, ...items] = process.argv.slice(2)
const dir = process.env.ROUTER_TEST_OUT || path.join(process.cwd(), '.real-test-out')
fs.mkdirSync(dir, { recursive: true })
fs.mkdirSync(cwd, { recursive: true })
const args = ['-p', '--model', model, '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose',
  '--include-partial-messages', '--debug-file', path.join(dir, `${name}.debug.log`)]
if (plugin !== '-') args.push('--plugin-dir', plugin)
if (settings !== '-') args.push('--settings', settings)
args.push(...(process.env.EXTRA_ARGS ? JSON.parse(process.env.EXTRA_ARGS) : []))
const child = spawn('claude', args, { cwd, env: { ...process.env, MSYS_NO_PATHCONV: '1' } })
const out = fs.createWriteStream(path.join(dir, `${name}.jsonl`))
const t0 = Date.now()
const note = o => out.write(JSON.stringify({ type: 'driver', at: Date.now() - t0, ...o }) + '\n')
let i = 0
let watch = null
let n = 0
function interrupt(why) {
  const id = `int-${++n}`
  note({ interrupt: id, why })
  child.stdin.write(JSON.stringify({ type: 'control_request', request_id: id, request: { subtype: 'interrupt' } }) + '\n')
}
function send() {
  if (i >= items.length) { setTimeout(() => child.stdin.end(), 500); return }
  const text = items[i++]
  note({ sent: text })
  child.stdin.write(JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text }] } }) + '\n')
  while (i < items.length && items[i].startsWith('@')) {
    const d = items[i++]
    let m
    if ((m = d.match(/^@int:(\d+)$/))) { const ms = +m[1]; setTimeout(() => interrupt(`timer ${ms}ms`), ms) }
    else if ((m = d.match(/^@intOn:(.+):(\d+)$/))) watch = { needle: m[1], ms: +m[2] }
  }
}
let buf = ''
child.stdout.on('data', d => {
  buf += d
  let k
  while ((k = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, k); buf = buf.slice(k + 1)
    out.write(line + '\n')
    if (watch && line.includes(watch.needle)) { const w = watch; watch = null; setTimeout(() => interrupt(`after "${w.needle}" +${w.ms}ms`), w.ms) }
    if (line.includes('"type":"result"')) send()
  }
})
child.stderr.on('data', d => out.write(JSON.stringify({ type: 'stderr', text: String(d) }) + '\n'))
child.on('close', code => out.end(() => console.log(`exit ${code}, ${Date.now() - t0} ms`)))
send()
