// Scratch benchmark mod (audit only, never installed): runs a judge prompt on
// one task through $.model.complete exactly as the router does, and returns
// the raw reply, usage and latency as JSON. `/jb <variant> <base64 task>`.
import type { Register } from 'claude-code'
import { CUR_SYSTEM, curPrompt } from './current'

// Alternative judge, frozen 2026-11-05 before any judge result was seen.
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

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'jb', description: 'judge benchmark (audit)', argumentHint: '<cur|alt> <b64>' })
    return next(e)
  })
  on('command.run', { command: 'jb' }, async ($, e) => {
    const [variant = '', b64 = ''] = e.args.trim().split(/\s+/)
    const task = decode(b64)
    const req = variant === 'alt'
      ? { model: 'haiku', system: ALT_SYSTEM, prompt: altPrompt(task), maxTokens: 8, timeoutMs: 15000 }
      : { model: 'haiku', system: CUR_SYSTEM, prompt: curPrompt(task), maxTokens: 5, timeoutMs: 15000 }
    const t0 = Date.now()
    const r = await $.model.complete(req)
    const ms = Date.now() - t0
    const out = {
      variant, ms, answered: r.isAnswered,
      text: r.isAnswered ? r.text : undefined,
      reason: r.isAnswered ? undefined : r.reason,
      usage: r.usage,
    }
    return { text: `JB${JSON.stringify(out)}JB` }
  })
}
