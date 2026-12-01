// Integration tests: the real hooks module loaded by the engine's own test
// host (`claude plugin test`), events raised as a session raises them.
// SIMULATED RUNTIME: the hooks registered here with `on` stand in for the
// engine beneath the plugin, so no real model request is made.

import { expect, mock, test } from 'claude-code/testing'

type Spawned = { model: string | undefined; prompt: string }

type SpawnBottom = (e: { model?: string; prompt: string }) => { model: string; agentId: string }

// The engine beneath the plugin, for the events the plugin uses.
function engine(on: any, spawnBottom?: SpawnBottom) {
  const spawned: Spawned[] = []
  const steps: string[] = []
  const statusLine: (string | undefined)[] = []
  mock.store(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'route' } }))
  on('settings.read', () => ({ value: {} }))
  on('session.model', () => ({ value: 'claude-opus-5-5' }))
  on('ui.status', (_: unknown, e: unknown) => (statusLine.push(e as string | undefined), { value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('agent.spawn', (_: unknown, e: { model?: string; prompt: string }) => {
    spawned.push({ model: e.model, prompt: e.prompt })
    return spawnBottom ? spawnBottom(e) : { model: e.model ?? 'inherited', agentId: `agent-${spawned.length}` }
  })
  on('turn.start', (_: unknown, e: { turnId: string }) => ({ turnId: e.turnId }))
  on('turn.step', async function* (_: unknown, e: { model: string; turnId: string; index: number }) {
    steps.push(e.model)
    return { turnId: e.turnId, index: e.index, answer: '', toolUses: [] }
  })
  on('turn.complete', () => ({ text: '' }))
  return { spawned, steps, statusLine }
}

const START = { cwd: '/', surface: 'terminal', isInteractive: true } as const

async function spawn($: any, prompt: string, extra: Record<string, unknown> = {}) {
  return $.agent.spawn({ prompt, description: prompt.slice(0, 30), ...extra })
}

async function step($: any, turnId: string, model = 'claude-opus-5-5') {
  const s = $.turn.step({ turnId, index: 0, model, messageCount: 1 })
  for await (const _ of s) { /* drain */ }
  return s.result
}

test('subagents: simple → haiku, moderate → sonnet, complex → opus', async ($, on) => {
  const { spawned } = engine(on)
  await $.session.start(START)
  await spawn($, 'Fix the typo in the README heading')
  await spawn($, 'Write unit tests for the date parsing helper')
  await spawn($, 'Debug an intermittent race condition where the worker sometimes deadlocks')
  expect(spawned.map(s => s.model)).toEqual(['haiku', 'sonnet', 'opus'])
  // The task text reaches the subagent unchanged.
  expect(spawned[0]?.prompt).toBe('Fix the typo in the README heading')
})

test("subagents: the caller's explicit model and forks are left alone", async ($, on) => {
  const { spawned } = engine(on)
  await $.session.start(START)
  await spawn($, 'Fix the typo in the README heading', { model: 'opus' })
  await spawn($, 'Fix the typo in the README heading', { subagentType: 'fork' })
  expect(spawned.map(s => s.model)).toEqual(['opus', undefined])
})

test('/route override, auto, off and on', async ($, on) => {
  const { spawned } = engine(on)
  await $.session.start(START)
  const set = await runRoute($, 'sonnet')
  expect(set.text).toContain('Model override: sonnet')
  await spawn($, 'Design the architecture for a multi-tenant billing system')
  await runRoute($, 'auto')
  await spawn($, 'Fix the typo in the README heading')
  await runRoute($, 'off')
  await spawn($, 'Fix the typo in the README heading')
  await runRoute($, 'on')
  await spawn($, 'Fix the typo in the README heading')
  expect(spawned.map(s => s.model)).toEqual(['sonnet', 'haiku', undefined, 'haiku'])
  const status = await runRoute($, 'status')
  expect(status.text).toContain('Mode: automatic')
})

test('/route history shows decisions with manual vs automatic source', async ($, on) => {
  engine(on)
  await $.session.start(START)
  await spawn($, 'Fix the typo in the README heading')
  await runRoute($, 'opus')
  await spawn($, 'Fix the typo in the README heading')
  const h = await runRoute($, 'history')
  expect(h.text).toContain('[auto]')
  expect(h.text).toContain('[manual]')
})

test('/route stats runs on a history with no token data, and rejects a non-Claude baseline', async ($, on) => {
  engine(on)
  await $.session.start(START)
  await spawn($, 'Fix the typo in the README heading')
  const s = await runRoute($, 'stats')
  expect(s.text).toMatch(/no token data/i)
  expect((await runRoute($, 'stats gpt-4')).text).toMatch(/not a Claude model/i)
})

test('main session is not routed by default', async ($, on) => {
  const { steps } = engine(on)
  await $.session.start(START)
  await $.turn.start({ text: 'Fix the typo in the README heading', turnId: 't1' })
  await step($, 't1')
  expect(steps).toEqual(['claude-opus-5-5'])
})

test('main session routing (opt-in): per-turn model on every step', { options: { routeMainLoop: true } }, async ($, on) => {
  const { steps, statusLine } = engine(on)
  await $.session.start(START)
  await $.turn.start({ text: 'Fix the typo in the README heading', turnId: 't1' })
  await step($, 't1')
  await step($, 't1')
  // Complex while the session already runs Opus: left on the session's model.
  await $.turn.start({ text: 'Debug an intermittent race condition in the scheduler', turnId: 't2' })
  await step($, 't2')
  // Moderate: Sonnet.
  await $.turn.start({ text: 'Write unit tests for the date parsing helper', turnId: 't3' })
  await step($, 't3')
  expect(steps).toEqual(['haiku', 'haiku', 'claude-opus-5-5', 'sonnet'])
  expect(JSON.stringify(statusLine)).toContain('haiku (simple)')
})

test('invalid config model falls back to the default', { options: { simpleModel: 'not a model!' } }, async ($, on) => {
  const { spawned } = engine(on)
  await $.session.start(START)
  await spawn($, 'Fix the typo in the README heading')
  // The invalid value is replaced by the built-in default for that tier.
  expect(spawned[0]?.model).toBe('haiku')
  const status = await runRoute($, 'status')
  expect(status.text).toContain('simpleModel')
})

test('engine refusing the routed model: the spawn runs unchanged', async ($, on) => {
  const { spawned } = engine(on, e => {
    if (e.model === 'haiku') throw new Error('model not available')
    return { model: e.model ?? 'inherited', agentId: 'x' }
  })
  await $.session.start(START)
  const r = await spawn($, 'Fix the typo in the README heading')
  expect(spawned.map(s => s.model)).toEqual(['haiku', undefined])
  expect(r.model).toBe('inherited')
})

test('disabled in config: nothing is routed', { options: { enabled: false, routeMainLoop: true } }, async ($, on) => {
  const { spawned, steps } = engine(on)
  await $.session.start(START)
  await spawn($, 'Fix the typo in the README heading')
  await $.turn.start({ text: 'Fix the typo', turnId: 't1' })
  await step($, 't1')
  expect(spawned[0]?.model).toBe(undefined)
  expect(steps).toEqual(['claude-opus-5-5'])
})

// `/route <args>` typed at the prompt, as the engine raises it.
function runRoute($: any, args: string) {
  return $.command.run({
    command: 'route',
    args,
    origin: { kind: 'composer' },
    presentation: { isFullscreen: false, columns: 100 },
  })
}

test('/route status shows the main-session options', { options: { routeMainLoop: true } }, async ($, on) => {
  engine(on)
  await $.session.start(START)
  const status = (await runRoute($, 'status')).text as string
  expect(status).toContain('notify: status')
  expect(status).toContain('cost-aware switching: on')
  expect(status).toContain('caution: none')
})
