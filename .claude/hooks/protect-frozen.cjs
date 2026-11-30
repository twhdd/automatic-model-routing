// PreToolUse (Edit|Write|NotebookEdit): deny edits to the frozen benchmark data
// that backs PHASE2_REPORT.md. Set ROUTER_UNFREEZE=1 (e.g. in .claude/settings.local.json "env")
// to edit them deliberately.
const path = require('path')

let raw = ''
process.stdin.on('data', (c) => (raw += c))
process.stdin.on('end', () => {
  if (process.env.ROUTER_UNFREEZE === '1') return
  let input
  try { input = JSON.parse(raw) } catch { return }
  const ti = input.tool_input || {}
  let file = ti.file_path || ti.notebook_path
  if (!file) return
  // Git Bash style "/c/Users/..." -> "C:/Users/..." on Windows
  if (process.platform === 'win32') file = file.replace(/^\/([a-zA-Z])\//, '$1:/')

  const root = process.env.CLAUDE_PROJECT_DIR || input.cwd || process.cwd()
  const rel = path.relative(root, path.resolve(root, file)).split(path.sep).join('/')

  const frozen = [
    /^audit\/phase2\/(items|items-unlabeled|floor-items|floor-items-unlabeled)\.json$/,
    /^audit\/phase2\/labels-[^/]+\.json$/,
    /^audit\/phase2\/raw\//,
    /^audit\/phase2\/results\//,
    /^audit\/dataset\.cjs$/,
    /^audit\/results-[^/]+$/,
    /^tests\/holdout2\.ts$/,
  ]
  if (!frozen.some((re) => re.test(rel))) return

  process.stdout.write(JSON.stringify({
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      permissionDecision: 'deny',
      permissionDecisionReason:
        `${rel} is frozen benchmark data (backs PHASE2_REPORT.md). ` +
        'Re-run the benchmark instead of editing results. ' +
        'If the user explicitly wants this file changed, they can set ROUTER_UNFREEZE=1.',
    },
  }))
})
