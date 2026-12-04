// Phase 2 benchmark mod (audit only, never installed): runs one judge variant
// on one task through $.model.complete, as the router does, and returns the
// raw reply, usage and latency as JSON. `/jb <variant> <base64 task>`.
// llm.ts and config.ts are copied from ../../../src by run-judge.cjs before
// each run (byte-checked), so "new-*" variants send the shipped request.
import type { Register } from 'claude-code'
import { CUR_SYSTEM, curPrompt } from './current'
import { judgeRequest } from './llm'

// The audit's alternative judge (audit/judgebench), verbatim.
const ALT_SYSTEM = [
  'You choose which Claude model runs a task given to a coding agent. Pick the CHEAPEST tier that will reliably do it well.',
  'simple (Haiku): finding, listing, reading, counting or summarising code, logs or docs; running a command and reporting; a small mechanical edit (typo, rename, formatting, constant, text, config value, import path), even across several files.',
  'moderate (Sonnet): ordinary engineering: a bounded feature, tests, a bug with a findable cause, a local refactor, reviewing a bounded diff, explaining one subsystem, comparing libraries; vague requests with no sign of risk.',
  'complex (Opus): architecture or system design; concurrency, races, duplicate or lost data, consistency across services or devices; security flaws or security review; production data migration; intermittent, unreproducible or slowly degrading bugs; changes cutting across a whole codebase.',
  'Risky words inside a mechanical edit (a typo in an auth message) do not make it complex. If the task names a model or asks for the cheapest or strongest one, follow it.',
  'Answer exactly two words: the tier, then high or low for your confidence.',
].join('\n')
const altPrompt = (task: string) => `<task>\n${task.slice(0, 4000).replace(/<\/?task>/gi, '')}\n</task>\nTier and confidence?`

function decode(b64: string): string {
  const bin = atob(b64)
  const bytes = new Uint8Array(bin.length)
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
  return new TextDecoder().decode(bytes)
}

function request(variant: string, task: string) {
  const ctx = { subagentType: 'general-purpose' }
  switch (variant) {
    case 'cur': return { model: 'haiku', system: CUR_SYSTEM, prompt: curPrompt(task), maxTokens: 5, timeoutMs: 15000 }
    case 'alt': return { model: 'haiku', system: ALT_SYSTEM, prompt: altPrompt(task), maxTokens: 8, timeoutMs: 15000 }
    case 'new-low': return judgeRequest(task, 'haiku', ctx) // exactly what the router sends
    case 'main-low': { // the main session: no agent type; 9c sends the previous message too
      if (!task.startsWith('{"task":')) return judgeRequest(task, 'haiku', { main: true })
      const { task: t, previous } = JSON.parse(task) as { task: string; previous?: string }
      return judgeRequest(t, 'haiku', previous ? { previous, main: true } : { main: true }) // 9d: main = the router's 8 s timeout
    }
    case 'new-def': { const { effort: _e, ...r } = judgeRequest(task, 'haiku', ctx); return { ...r, timeoutMs: 15000 } }
    default: throw new Error(`unknown variant ${variant}`)
  }
}

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'jb', description: 'judge benchmark (audit, phase 3)', argumentHint: '<variant> <b64>' })
    return next(e)
  })
  on('command.run', { command: 'jb' }, async ($, e) => {
    const [variant = '', b64 = ''] = e.args.trim().split(/\s+/)
    const req = request(variant, decode(b64))
    const t0 = Date.now()
    const r = await $.model.complete(req)
    const ms = Date.now() - t0
    const out = {
      variant, ms, answered: r.isAnswered,
      text: r.isAnswered ? r.text : undefined,
      reason: r.isAnswered ? undefined : r.reason,
      usage: r.usage,
      effort: (req as { effort?: string }).effort ?? null,
      timeoutMs: req.timeoutMs,
    }
    return { text: `JB${JSON.stringify(out)}JB` }
  })
}
