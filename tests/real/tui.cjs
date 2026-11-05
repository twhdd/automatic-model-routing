// Drives a real interactive Claude Code TUI in a pseudo-terminal.
// usage: node tui.cjs <name> <steps.json> <cwd> -- <claude args...>
// steps: {"type":"text"} types and presses Enter, then waits for idle;
//        {"esc":true,"afterMs":N} presses Esc N ms after the previous step started;
//        {"type":"text","noWait":true} types and presses Enter without waiting;
//        {"waitIdle":true}; {"sleep":ms}
// Idle = the screen has not changed for 4 s and does not show "esc to interrupt".
// Writes <name>.screens.txt (a snapshot after each step).
const pty = require('@lydell/node-pty')
const { Terminal } = require('@xterm/headless')
const fs = require('fs')
const path = require('path')
const [name, stepsFile, cwd, sep, ...cargs] = process.argv.slice(2)
const steps = JSON.parse(fs.readFileSync(stepsFile, 'utf8'))
const cols = 140, rows = 50
const term = new Terminal({ cols, rows, allowProposedApi: true })
const p = pty.spawn('claude.exe', cargs, { name: 'xterm-256color', cols, rows, cwd, env: { ...process.env, MSYS_NO_PATHCONV: '1' } })
let lastChange = Date.now()
p.onData(d => { term.write(d); lastChange = Date.now() })
const outDir = process.env.ROUTER_TEST_OUT || path.join(process.cwd(), '.real-test-out')
fs.mkdirSync(outDir, { recursive: true })
const out = path.join(outDir, `${name}.screens.txt`)
fs.writeFileSync(out, '')
const t0 = Date.now()
function screen() {
  const b = term.buffer.active
  const lines = []
  for (let i = 0; i < b.length; i++) lines.push(b.getLine(i)?.translateToString(true) ?? '')
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trimEnd()
}
function snap(label) {
  const s = screen().split('\n').slice(-45).join('\n')
  fs.appendFileSync(out, `\n===== @${Date.now() - t0}ms ${label}\n${s}\n`)
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
async function idle(maxMs = 240000) {
  const start = Date.now()
  await sleep(1500)
  while (Date.now() - start < maxMs) {
    const s = screen()
    if (Date.now() - lastChange > 4000 && !/esc to interrupt/i.test(s)) return true
    await sleep(500)
  }
  return false
}
async function type(text) {
  for (const ch of text) { p.write(ch); await sleep(4) }
  await sleep(300)
  p.write('\r')
}
;(async () => {
  await sleep(6000) // startup
  snap('startup')
  for (const s of steps) {
    const started = Date.now()
    if (s.sleep) { await sleep(s.sleep); continue }
    if (s.waitIdle) { const ok = await idle(); snap(`idle ${ok}`); continue }
    if (s.esc) { await sleep(s.afterMs || 0); p.write('\x1b'); snap(`ESC pressed`); continue }
    if (s.type !== undefined) {
      await type(s.type)
      if (s.noWait) { snap(`typed (no wait): ${s.type.slice(0, 60)}`); continue }
      const ok = await idle()
      snap(`after: ${s.type.slice(0, 80)} (idle=${ok}, ${Date.now() - started}ms)`)
    }
  }
  p.write('/exit\r')
  await sleep(3000)
  try { p.kill() } catch {}
  console.log(`done ${name} in ${Date.now() - t0}ms`)
  process.exit(0)
})()
