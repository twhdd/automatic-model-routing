// Main-session routing, wired: the real hooks module under the engine's test
// host. SIMULATED RUNTIME: the hooks registered with `on` stand in for the
// engine, so no real model request is made. The judge is a stub.

import { expect, mock, test } from 'claude-code/testing'

type Verdict = { tier: string; pushback?: boolean }
type ToolReply = { isError?: boolean; text?: unknown; deny?: string }

const OPUS = 'claude-opus-5-5'
const ON = { routeMainLoop: true }

function engine(on: any, judge: (task: string) => Verdict = () => ({ tier: 'simple' }), unavailable: string[] = []) {
  const steps: string[] = []
  const status: (string | undefined)[] = []
  const toasts: string[] = []
  const requests: string[] = []
  const prompts: string[] = []
  const timeouts: number[] = []
  const tools: ToolReply[] = []
  mock.store(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'route' } }))
  on('settings.read', () => ({ value: {} }))
  on('session.model', () => ({ value: OPUS }))
  on('session.root', () => ({ value: '/proj' }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('ui.status', (_: unknown, e: unknown) => (status.push(e as string | undefined), { value: undefined }))
  on('ui.toast', (_: unknown, e: unknown) => (toasts.push(JSON.stringify(e)), { value: undefined }))
  on('model.complete', async (_: unknown, e: any) => {
    const task = String(e.prompt).replace(/^[\s\S]*<task>\n|\n<\/task>[\s\S]*$/g, '')
    requests.push(task)
    prompts.push(String(e.prompt))
    timeouts.push(Number(e.timeoutMs))
    const v = judge(task)
    const usage = { input_tokens: 400, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    return { value: { isAnswered: true, text: JSON.stringify({ tier: v.tier, reason: 'stub verdict', pushback: v.pushback ?? false }), usage } }
  })
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_: unknown, e: { model: string; turnId: string; index: number }) {
    steps.push(e.model)
    if (unavailable.includes(e.model)) return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: null, usage: null }
    const usage = { input_tokens: 1000, output_tokens: 800, cache_read_input_tokens: 79_000, cache_creation_input_tokens: 0, model: e.model }
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [], stopReason: 'end_turn', usage }
  })
  on('tool.call', () => {
    const r = tools.shift() ?? {}
    if (r.deny) return { deny: r.deny }
    return r.isError ? { isError: true, result: String(r.text ?? 'error'), text: r.text ?? 'error', ref: 1 } : { result: 'ok', text: r.text ?? 'ok', ref: 1 }
  })
  on('turn.complete', () => ({ text: '' }))
  return { steps, status, toasts, requests, prompts, timeouts, tools }
}

const START = { cwd: '/proj', surface: 'terminal', isInteractive: true } as const

async function step($: any, turnId: string, index = 0) {
  const s = $.turn.step({ turnId, index, model: OPUS, messageCount: 1 })
  for await (const _ of s) { /* drain */ }
  return s.result
}

async function tool($: any, eng: { tools: ToolReply[] }, reply: ToolReply, name = 'Edit') {
  eng.tools.push(reply)
  const input = name === 'Bash' ? { tool: 'Bash', command: 'npm test' } : { tool: name, file_path: '/proj/a.ts', old_string: 'a', new_string: 'b' }
  return $.tool.call(input)
}

async function complete($: any, turnId: string, model: string) {
  await $.turn.complete({
    turnId, reason: 'answer', answer: '', durationMs: 1, isAborted: false,
    usage: { input_tokens: 1000, output_tokens: 800, cache_read_input_tokens: 79_000, cache_creation_input_tokens: 0, model },
  })
}

/** One whole turn: start, `n` steps, complete with the last step's model. */
async function turn($: any, eng: { steps: string[] }, id: string, text: string, n = 1) {
  await $.turn.start({ text, turnId: id })
  for (let i = 0; i < n; i++) await step($, id, i)
  await complete($, id, eng.steps[eng.steps.length - 1] ?? OPUS)
}

const byText = (map: Record<string, Verdict>) => (task: string): Verdict =>
  Object.entries(map).find(([k]) => task.includes(k))?.[1] ?? { tier: 'simple' }

function runRoute($: any, args: string) {
  return $.command.run({ command: 'route', args })
}

test('per-message: simple → haiku on every step of the turn', { options: ON }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await turn($, eng, 't1', 'List the files in src', 2)
  expect(eng.steps).toEqual(['haiku', 'haiku'])
})

test('cost check: warm Opus at 80K keeps Opus for a moderate message', { options: ON }, async ($, on) => {
  const eng = engine(on, byText({ Design: { tier: 'complex' }, 'unit tests': { tier: 'moderate' } }))
  await $.session.start(START)
  await turn($, eng, 't1', 'Design the plugin architecture')
  await turn($, eng, 't2', 'Write unit tests for the date parser')
  expect(eng.steps).toEqual([OPUS, OPUS])
})

test('follow-up "yes, do it" after an Opus turn stays on Opus and makes no judge call', { options: ON }, async ($, on) => {
  const eng = engine(on, byText({ Design: { tier: 'complex' } }))
  await $.session.start(START)
  await turn($, eng, 't1', 'Design the plugin architecture')
  expect(eng.requests.length).toBe(1)
  await turn($, eng, 't2', 'yes, do it')
  expect(eng.requests.length).toBe(1)
  expect(eng.steps).toEqual([OPUS, OPUS])
})

test('pushback after a Haiku turn: retried on Haiku, caution saved in state', { options: ON }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await turn($, eng, 't1', 'Rename the helper to parseDate')
  await turn($, eng, 't2', "that didn't work")
  expect(eng.requests.length).toBe(1)
  await turn($, eng, 't3', 'Rename the other helper to formatDate')
  expect(eng.steps).toEqual(['haiku', 'haiku', 'sonnet'])
})

test('pushback twice in a row: retry on Haiku, then up to Sonnet', { options: ON }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await turn($, eng, 't1', 'Rename the helper to parseDate')
  await turn($, eng, 't2', "that didn't work")
  await turn($, eng, 't3', 'still wrong, try again')
  expect(eng.steps).toEqual(['haiku', 'haiku', 'sonnet'])
  expect(eng.requests.length).toBe(1)
})

test('a clean turn between pushbacks resets the retry', { options: ON }, async ($, on) => {
  const eng = engine(on, byText({ Rename: { tier: 'moderate' } }))
  await $.session.start(START)
  await turn($, eng, 't1', 'Rename the helper to parseDate')
  await turn($, eng, 't2', "that didn't work")
  await turn($, eng, 't3', 'Rename the other helper to formatDate')
  await turn($, eng, 't4', "that didn't work")
  expect(eng.steps).toEqual(['sonnet', 'sonnet', 'sonnet', 'sonnet'])
})

test('a continuation turn between pushbacks does not reset the retry', { options: ON }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await turn($, eng, 't1', 'Rename the helper to parseDate')
  await turn($, eng, 't2', "that didn't work")
  await turn($, eng, 't3', '')
  await turn($, eng, 't4', 'still wrong, try again')
  expect(eng.steps[3]).toBe('sonnet')
})

test('the judge sees the previous message: none on the first turn, the last message after', { options: ON }, async ($, on) => {
  const eng = engine(on, byText({ 'event bus': { tier: 'complex' }, 'keep ordering': { tier: 'complex' } }))
  await $.session.start(START)
  await turn($, eng, 't1', 'Design an event bus with per-topic ordering')
  await turn($, eng, 't2', 'yes do that but keep ordering per topic')
  expect(eng.prompts.length).toBe(2)
  expect(eng.prompts[0]).not.toContain('<previous>')
  expect(eng.prompts[1]).toContain('<previous>\nDesign an event bus with per-topic ordering\n</previous>')
  expect(eng.steps).toEqual([OPUS, OPUS])
})

test('main-session judge calls use the longer 8 s timeout, first turn included', { options: ON }, async ($, on) => {
  const eng = engine(on, byText({ 'event bus': { tier: 'complex' }, 'keep ordering': { tier: 'complex' } }))
  await $.session.start(START)
  await turn($, eng, 't1', 'Design an event bus with per-topic ordering')
  await turn($, eng, 't2', 'yes do that but keep ordering per topic')
  expect(eng.timeouts).toEqual([8000, 8000])
})

test('judge-reported pushback retries on the same model', { options: ON }, async ($, on) => {
  const eng = engine(on, byText({ 'looks different': { tier: 'moderate', pushback: true } }))
  await $.session.start(START)
  await turn($, eng, 't1', 'Rename the helper to parseDate')
  await turn($, eng, 't2', 'hmm, the output looks different from what I expected here')
  expect(eng.steps).toEqual(['haiku', 'haiku'])
})

test('breakage mid-turn: the same Edit error twice moves later steps of the turn up one tier', { options: ON }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await $.turn.start({ text: 'Rename the helper to parseDate', turnId: 't1' })
  await step($, 't1', 0)
  await tool($, eng, { isError: true })
  await tool($, eng, { isError: true })
  await step($, 't1', 1)
  expect(eng.steps).toEqual(['haiku', 'sonnet'])
})

test('Review Focus 3: three tool errors in one turn escalate only one tier', { options: ON }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await $.turn.start({ text: 'Rename the helper to parseDate', turnId: 't1' })
  await step($, 't1', 0)
  for (let i = 0; i < 3; i++) await tool($, eng, { isError: true })
  await tool($, eng, { text: 'Tests: 2 failed, 9 passed' }, 'Bash')
  await step($, 't1', 1)
  await step($, 't1', 2)
  expect(eng.steps).toEqual(['haiku', 'sonnet', 'sonnet'])
})

test('breakage sets the next turn to escalate', { options: ON }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await $.turn.start({ text: 'Rename the helper to parseDate', turnId: 't1' })
  await step($, 't1', 0)
  await tool($, eng, { text: 'FAIL  src/date.test.ts' }, 'Bash')
  await complete($, 't1', 'haiku')
  await turn($, eng, 't2', 'carry on with the next file please')
  expect(eng.steps).toEqual(['haiku', 'sonnet'])
  expect(eng.requests.length).toBe(1)
})

test('interrupted or denied tool calls never count', { options: ON }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await $.turn.start({ text: 'Rename the helper to parseDate', turnId: 't1' })
  await step($, 't1', 0)
  await tool($, eng, { deny: 'not allowed' })
  await tool($, eng, { deny: 'not allowed' })
  await tool($, eng, { isError: true }, 'Read')
  await tool($, eng, { isError: true }, 'Read')
  await step($, 't1', 1)
  expect(eng.steps).toEqual(['haiku', 'haiku'])
})

test('Review Focus 4: caution in state survives a session restart', { options: ON }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await turn($, eng, 't1', 'Rename the helper to parseDate')
  await turn($, eng, 't2', 'no, that is wrong')
  await $.session.start(START)
  await turn($, eng, 't3', 'Rename the other helper to formatDate')
  expect(eng.steps).toEqual(['haiku', 'haiku', 'sonnet'])
})

test('caution relaxes after cautionCleanTurns clean turns', { options: { ...ON, cautionCleanTurns: 2 } }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await turn($, eng, 't1', 'Rename the helper to parseDate')
  await turn($, eng, 't2', 'no, that is wrong')
  await turn($, eng, 't3', 'Rename the helper to a')
  await turn($, eng, 't4', 'Rename the helper to b')
  await turn($, eng, 't5', 'Rename the helper to c')
  expect(eng.steps).toEqual(['haiku', 'haiku', 'sonnet', 'sonnet', 'haiku'])
})

test('notify: status shows the model and no toast', { options: ON }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await turn($, eng, 't1', 'Rename the helper to parseDate')
  expect(JSON.stringify(eng.status)).toContain('haiku (simple)')
  expect(eng.toasts).toEqual([])
})

test('notify: toast notes switches only', { options: { ...ON, notify: 'toast' } }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await turn($, eng, 't1', 'Rename the helper to parseDate')
  await turn($, eng, 't2', 'Rename the helper to formatDate')
  await turn($, eng, 't3', "that didn't work")       // same-tier retry: no switch, no toast
  expect(eng.toasts.length).toBe(1)
  await turn($, eng, 't4', 'still wrong, try again')
  expect(eng.toasts.length).toBe(2)
  expect(eng.toasts[0]).toContain('→ haiku')
  expect(eng.toasts[1]).toContain('↑ sonnet: you pushed back')
})

test('notify: silent shows nothing', { options: { ...ON, notify: 'silent' } }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await turn($, eng, 't1', 'Rename the helper to parseDate')
  expect(eng.status.filter(s => s !== undefined)).toEqual([])
  expect(eng.toasts).toEqual([])
})

test('tool.call observer passes results through untouched', { options: ON }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await $.turn.start({ text: 'Rename the helper to parseDate', turnId: 't1' })
  const r = await tool($, eng, { isError: true, text: 'boom' })
  expect([r.isError, r.text]).toEqual([true, 'boom'])
  const ok = await tool($, eng, { text: 'Tests: 1 failed' }, 'Bash')
  expect(ok.text).toBe('Tests: 1 failed')
})

test('history records skippedJudge, escalation, followUp and caution', { options: ON }, async ($, on) => {
  const eng = engine(on, byText({ Design: { tier: 'complex' } }))
  await $.session.start(START)
  await turn($, eng, 't1', 'Rename the helper to parseDate')
  await turn($, eng, 't2', "that didn't work")
  await turn($, eng, 't3', 'ok')
  await turn($, eng, 't4', "that didn't work")
  await turn($, eng, 't5', 'still wrong, try again')
  const h = (await runRoute($, 'history 5')).text as string
  expect(h).toContain('judge skipped: pushback')
  expect(h).toContain('retried: pushback')
  expect(h).toContain('escalated: pushback')
  expect(h).toContain('judge skipped: follow-up')
  expect(h).toContain('caution 1')
})

test('a /route override is never escalated by breakage', { options: ON }, async ($, on) => {
  const eng = engine(on)
  await $.session.start(START)
  await runRoute($, 'haiku')
  await $.turn.start({ text: 'Rename the helper to parseDate', turnId: 't1' })
  await step($, 't1', 0)
  await tool($, eng, { text: 'Tests: 2 failed, 9 passed' }, 'Bash')
  await step($, 't1', 1)
  expect(eng.steps).toEqual(['haiku', 'haiku'])
})

test('an unavailable escalated model is tried once per turn, not on every request', { options: ON }, async ($, on) => {
  const eng = engine(on, undefined, ['sonnet'])
  await $.session.start(START)
  await $.turn.start({ text: 'Rename the helper to parseDate', turnId: 't1' })
  await step($, 't1', 0)
  await tool($, eng, { text: 'Tests: 2 failed, 9 passed' }, 'Bash')
  await step($, 't1', 1)
  await step($, 't1', 2)
  expect(eng.steps).toEqual(['haiku', 'sonnet', OPUS, OPUS])
})
