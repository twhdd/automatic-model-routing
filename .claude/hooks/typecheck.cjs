// PostToolUse (Edit|Write): after a .ts file changes, run `tsc -p .` and feed
// any errors back to Claude (exit 2). Silent when the typecheck passes.
const path = require('path')
const { spawnSync } = require('child_process')

let raw = ''
process.stdin.on('data', (c) => (raw += c))
process.stdin.on('end', () => {
  let input
  try { input = JSON.parse(raw) } catch { return }
  const file = (input.tool_input && input.tool_input.file_path) || ''
  if (!/\.tsx?$/.test(file)) return

  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd()
  const tsc = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc')
  const r = spawnSync(process.execPath, [tsc, '-p', '.', '--pretty', 'false'], {
    cwd: root,
    encoding: 'utf8',
    timeout: 60000,
  })
  if (r.error) return // tsc missing or timed out: don't block work
  if (r.status === 0) return

  const out = `${r.stdout || ''}${r.stderr || ''}`.trim().split('\n').slice(0, 30).join('\n')
  process.stderr.write(`Typecheck failed after editing ${path.basename(file)}:\n${out}\n`)
  process.exit(2)
})
