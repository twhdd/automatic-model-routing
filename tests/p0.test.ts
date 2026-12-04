// Phase 1 P0 fixes: agent-type eligibility (P0-1) and the parent-model cap
// (P0-2). Integration tests run the real hooks module under Claude Code's
// test host; the engine beneath is stubbed (SIMULATED: no model is called).
//
// The stub resolves a spawn's model the way the engine documents it
// (AgentSpawnInput.model): the hook's `model` if set, else the agent
// definition's own model, else the parent's model.

import { describe, expect, mock, test } from 'claude-code/testing'

import { classify } from '../src/classifier'
import { DEFAULT_CONFIG, parseConfig, tierOrderConsistent } from '../src/config'
import { route, spawnSkipReason } from '../src/router'

// Agent definitions the stub engine knows: two pin a model, one does not.
const DEFINITIONS: Record<string, string | undefined> = {
  'general-purpose': undefined,
  'my:helper': undefined,
  'my:reviewer': 'opus',
  'my:scout': 'haiku',
  Explore: undefined,
}

const SIMPLE = 'Fix the typo in the README heading'
const MODERATE = 'Write unit tests for the date parsing helper'
const COMPLEX = 'Debug an intermittent race condition: the worker sometimes deadlocks under load'
const NO_EVIDENCE = 'Reply with only the word OK.'

const HAIKU = 'claude-haiku-5-5'
const SONNET = 'claude-sonnet-5-5'
const OPUS = 'claude-opus-5-5'

type Ran = { routed: string | undefined; resolved: string }

// The stub judge answers in its JSON format. By default it gives each known
// prompt its intended tier (a judge that is right); `judge` forces one tier;
// `judgeRaw` sends a reply as is; `judgeFail` makes the call time out or throw.
function defaultJudge(prompt: string): string {
  if (prompt.includes(COMPLEX)) return 'complex'
  if (prompt.includes(MODERATE)) return 'moderate'
  return 'simple'
}

function engine(on: any, opts: { judge?: string; judgeRaw?: string; judgeFail?: 'timeout' | 'throw'; allow?: string[] } = {}) {
  const ran: Ran[] = []
  const judged: string[] = []
  mock.store(on)
  on('session.start', (_: unknown, e: { cwd: string }) => ({ cwd: e.cwd }))
  on('command.register', () => ({ value: { command: 'route' } }))
  on('settings.read', () => ({ value: opts.allow ? { availableModels: opts.allow } : {} }))
  on('session.model', () => ({ value: SONNET }))
  on('session.root', () => ({ value: '/proj' }))
  on('session.cwd', () => ({ value: '/proj' }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.toast', () => ({ value: undefined }))
  on('model.complete', (_: unknown, e: { prompt: string }) => {
    judged.push(String(e.prompt))
    const usage = { input_tokens: 280, output_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 }
    if (opts.judgeFail === 'throw') throw new Error('network down')
    if (opts.judgeFail === 'timeout') return { value: { isAnswered: false, reason: 'aborted', usage } }
    const text = opts.judgeRaw ?? JSON.stringify({ tier: opts.judge ?? defaultJudge(String(e.prompt)), reason: 'test' })
    return { value: { isAnswered: true, text, usage } }
  })
  on('agent.spawn', (_: unknown, e: { model?: string; subagentType?: string; parentModel?: string }) => {
    const resolved = e.model ?? DEFINITIONS[e.subagentType ?? 'general-purpose'] ?? e.parentModel ?? SONNET
    ran.push({ routed: e.model, resolved })
    return { model: resolved, agentId: `a${ran.length}` }
  })
  on('turn.complete', () => ({ text: '' }))
  return { ran, judged }
}

const START = { cwd: '/proj', surface: 'terminal', isInteractive: true } as const

function spawn($: any, prompt: string, extra: Record<string, unknown> = {}) {
  return $.agent.spawn({ prompt, description: prompt.slice(0, 30), subagentType: 'general-purpose', parentModel: SONNET, fork: false, background: false, ...extra })
}
function cmd($: any, args: string) {
  return $.command.run({ command: 'route', args, origin: { kind: 'composer' }, presentation: { isFullscreen: false, columns: 100 } })
}
const resolved = (ran: Ran[]) => ran.map(r => r.resolved)

// ------------------------------------------------------------ P0-1 agent types

test('P0-1: general-purpose is routed by default', async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, SIMPLE)
  await spawn($, MODERATE)
  await spawn($, COMPLEX)
  expect(ran.map(r => r.routed)).toEqual(['haiku', 'sonnet', 'opus'])
})

test('P0-1: a spawn with no type is treated as general-purpose (the Agent tool default)', async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, SIMPLE, { subagentType: undefined })
  expect(ran[0]?.routed).toBe('haiku')
})

test('P0-1: a custom agent type is not routed by default and keeps its parent model', async ($, on) => {
  const { ran, judged } = engine(on)
  await $.session.start(START)
  await spawn($, SIMPLE, { subagentType: 'my:helper' })
  await spawn($, COMPLEX, { subagentType: 'Explore' })
  expect(ran.map(r => r.routed)).toEqual([undefined, undefined])
  expect(resolved(ran)).toEqual([SONNET, SONNET])
  // Not routed means not classified either: no judge call is spent on it.
  expect(judged.length).toBe(0)
})

test('P0-1: a custom agent type is routed when allowlisted', { options: { routeAgentTypes: ['general-purpose', 'my:helper'] } }, async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, SIMPLE, { subagentType: 'my:helper' })
  await spawn($, SIMPLE, { subagentType: 'Explore' })
  expect(ran.map(r => r.routed)).toEqual(['haiku', undefined])
})

test('P0-1: "*" routes every eligible agent type', { options: { routeAgentTypes: ['*'] } }, async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, SIMPLE, { subagentType: 'my:helper' })
  await spawn($, SIMPLE, { subagentType: 'Explore' })
  await spawn($, COMPLEX, { subagentType: 'general-purpose' })
  expect(ran.map(r => r.routed)).toEqual(['haiku', 'haiku', 'opus'])
})

test('P0-1: "*" still overrides a definition-pinned model (documented API limitation)', { options: { routeAgentTypes: ['*'] } }, async ($, on) => {
  // The engine does not tell hooks whether a definition pins a model, so a
  // routed type is routed whatever its definition says. This is why the
  // default list holds only general-purpose.
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, SIMPLE, { subagentType: 'my:reviewer' })
  expect(ran[0]).toEqual({ routed: 'haiku', resolved: 'haiku' })
})

test('P0-1: teammates are never routed, even with "*"', { options: { routeAgentTypes: ['*'] } }, async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, SIMPLE, { subagentType: 'general-purpose', isTeammate: true, name: 'scout' })
  expect(ran[0]?.routed).toBe(undefined)
  expect(ran[0]?.resolved).toBe(SONNET)
})

test('P0-1: workflow agents are never routed, even with "*"', { options: { routeAgentTypes: ['*'] } }, async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, SIMPLE, { subagentType: 'general-purpose', workflow: { runId: 'wf_1', agentIndex: 1 } })
  expect(ran[0]?.routed).toBe(undefined)
})

test('P0-1: forks are never routed (the engine\'s fork flag), even with "*"', { options: { routeAgentTypes: ['*'] } }, async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, SIMPLE, { subagentType: 'general-purpose', fork: true })
  expect(ran[0]?.routed).toBe(undefined)
})

test('P0-1: an agent definition pinned to Opus stays on Opus', async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, SIMPLE, { subagentType: 'my:reviewer' }) // simple task would have gone to Haiku
  expect(ran[0]).toEqual({ routed: undefined, resolved: 'opus' })
})

test('P0-1: an agent definition pinned to Haiku stays on Haiku', async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, COMPLEX, { subagentType: 'my:scout' }) // complex task would have gone to Opus
  expect(ran[0]).toEqual({ routed: undefined, resolved: 'haiku' })
})

test('P0-1: an explicit model in the Agent call is still kept', async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, SIMPLE, { model: 'opus' })
  expect(ran[0]).toEqual({ routed: 'opus', resolved: 'opus' })
})

test('P0-1: manual override still works on routed types and leaves pinned agents alone', async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await cmd($, 'opus')
  await spawn($, SIMPLE)
  await spawn($, SIMPLE, { model: 'haiku' }) // override beats a model the call names (unchanged)
  await spawn($, COMPLEX, { subagentType: 'my:scout' }) // not a routed type: its definition decides
  await cmd($, 'auto')
  await spawn($, SIMPLE)
  expect(resolved(ran)).toEqual(['opus', 'opus', 'haiku', 'haiku'])
  const status = await cmd($, 'status')
  expect(status.text).toContain('Agent types routed: general-purpose')
})

// --------------------------------------------------------- P0-2 parent model

test('P0-2: Haiku parent, no positive evidence, proposed Sonnet → stays Haiku', { options: { useModelClassifier: false } }, async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, NO_EVIDENCE, { parentModel: HAIKU })
  expect(ran[0]).toEqual({ routed: undefined, resolved: HAIKU })
  const h = await cmd($, 'history 1')
  expect(h.text).toContain(`kept parent ${HAIKU}`)
})

test('P0-2: Haiku parent, the judge says simple → stays Haiku (the live "Reply PONG" case)', async ($, on) => {
  const { ran, judged } = engine(on, { judge: 'simple' })
  await $.session.start(START)
  await spawn($, NO_EVIDENCE, { parentModel: HAIKU })
  expect(judged.length).toBe(1)
  // Judge-first: "simple" is evidence for Haiku, so Haiku is named outright.
  expect(ran[0]).toEqual({ routed: 'haiku', resolved: 'haiku' })
})

test('P0-2: Haiku parent, positive complex evidence, proposed Opus → Opus', async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, COMPLEX, { parentModel: HAIKU })
  expect(ran[0]?.resolved).toBe('opus')
})

test('P0-2: Haiku parent, the judge finds a complex task the keywords missed → Opus', async ($, on) => {
  const { ran } = engine(on, { judge: 'complex' })
  await $.session.start(START)
  await spawn($, "Users occasionally see each other's carts.", { parentModel: HAIKU })
  expect(ran[0]?.resolved).toBe('opus')
})

test('P0-2: Haiku parent, moderate evidence, proposed Sonnet → Sonnet', async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, MODERATE, { parentModel: HAIKU })
  expect(ran[0]?.resolved).toBe('sonnet')
})

test('P0-2: Sonnet parent, no positive evidence, proposed Opus → stays Sonnet', { options: { moderateModel: 'opus', useModelClassifier: false } }, async ($, on) => {
  // With moderateModel = opus, a no-evidence task (moderate by default) would
  // be proposed Opus. Nothing supports going above the parent.
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, NO_EVIDENCE, { parentModel: SONNET })
  expect(ran[0]).toEqual({ routed: undefined, resolved: SONNET })
})

test('P0-2: Sonnet parent, moderate evidence, moderateModel = opus → Opus (evidence supports that tier\'s model)', { options: { moderateModel: 'opus', useModelClassifier: false } }, async ($, on) => {
  // The cap limits a subagent to the model of the tier its evidence supports,
  // as configured. Here moderate evidence supports the moderate tier's model.
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, MODERATE, { parentModel: SONNET })
  expect(ran[0]?.resolved).toBe('opus')
})

test('P0-2: Haiku parent, only moderate evidence, proposed Opus → capped at Sonnet (route())', () => {
  // The classifier itself never yields a complex tier on moderate evidence, so
  // this drives route() with a classification whose tier outruns its evidence.
  const c = { ...classify(MODERATE), tier: 'complex' as const }
  const d = route({ config: DEFAULT_CONFIG, classification: c, parentModel: HAIKU })
  expect(d.model).toBe('sonnet')
  expect(d.reason).toContain('capped at sonnet')
})

test('P0-2: Sonnet parent, positive complex evidence, proposed Opus → Opus', async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, COMPLEX, { parentModel: SONNET })
  expect(ran[0]?.resolved).toBe('opus')
})

test('P0-2: Opus parent: a complex task is never downgraded below Opus', { options: { complexModel: 'sonnet' } }, async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, COMPLEX, { parentModel: OPUS })
  expect(ran[0]).toEqual({ routed: undefined, resolved: OPUS })
  const h = await cmd($, 'history 1')
  expect(h.text).toContain(`kept parent ${OPUS}`)
})

// ------------------------------------------- cost policy: parent × complexity

// Every parent routes by evidence: simple → Haiku, moderate → Sonnet,
// complex → Opus. An Opus parent is not a floor: cheaper tiers are the saving.
const PARENTS = { haiku: HAIKU, sonnet: SONNET, opus: OPUS } as const
const LEVELS = { simple: SIMPLE, moderate: MODERATE, complex: COMPLEX } as const
const WANT = { simple: 'haiku', moderate: 'sonnet', complex: 'opus' } as const

for (const [pname, parent] of Object.entries(PARENTS)) {
  for (const [level, prompt] of Object.entries(LEVELS) as [keyof typeof LEVELS, string][]) {
    test(`cost policy: ${pname} parent + ${level} task → ${WANT[level]}`, async ($, on) => {
      const { ran } = engine(on) // the judge gives each task its intended tier
      await $.session.start(START)
      await spawn($, prompt, { parentModel: parent })
      expect(ran[0]).toEqual({ routed: WANT[level], resolved: WANT[level] })
    })
  }
}

test('cost policy: no positive evidence (judge timed out, no keyword signal) → Haiku parent stays Haiku; Sonnet and Opus parents go to Sonnet', async ($, on) => {
  const { ran } = engine(on, { judgeFail: 'timeout' })
  await $.session.start(START)
  for (const parent of [HAIKU, SONNET, OPUS]) await spawn($, NO_EVIDENCE, { parentModel: parent })
  expect(resolved(ran)).toEqual([HAIKU, 'sonnet', 'sonnet'])
})

test('cost policy: Opus parent, complex task, Opus not allowed → stays on the Opus parent (no downgrade)', async ($, on) => {
  const { ran } = engine(on, { allow: ['haiku', 'sonnet'] })
  await $.session.start(START)
  await spawn($, COMPLEX, { parentModel: OPUS })
  expect(ran[0]).toEqual({ routed: undefined, resolved: OPUS })
})

for (const override of ['haiku', 'sonnet', 'opus'] as const) {
  test(`/route ${override} is authoritative under every parent and task level`, async ($, on) => {
    const { ran, judged } = engine(on, { judge: 'complex' })
    await $.session.start(START)
    await cmd($, override)
    for (const parent of [HAIKU, SONNET, OPUS]) {
      for (const prompt of [SIMPLE, MODERATE, COMPLEX]) await spawn($, prompt, { parentModel: parent })
    }
    expect(ran.map(r => r.routed)).toEqual(Array(9).fill(override))
    expect(judged.length).toBe(0) // an override skips the judge
  })
}

test('an explicit Agent model is kept under every parent', async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, COMPLEX, { parentModel: OPUS, model: 'haiku' })
  await spawn($, SIMPLE, { parentModel: HAIKU, model: 'opus' })
  await spawn($, MODERATE, { parentModel: SONNET, model: 'haiku' })
  expect(ran.map(r => r.routed)).toEqual(['haiku', 'opus', 'haiku'])
})

test('excluded spawns are untouched under an Opus parent', async ($, on) => {
  const { ran, judged } = engine(on)
  await $.session.start(START)
  await spawn($, SIMPLE, { parentModel: OPUS, subagentType: 'my:scout' }) // definition pins Haiku
  await spawn($, SIMPLE, { parentModel: OPUS, subagentType: 'my:helper' })
  await spawn($, SIMPLE, { parentModel: OPUS, isTeammate: true, name: 't' })
  await spawn($, SIMPLE, { parentModel: OPUS, fork: true })
  await spawn($, SIMPLE, { parentModel: OPUS, workflow: { runId: 'wf_1', agentIndex: 1 } })
  expect(ran.map(r => r.routed)).toEqual([undefined, undefined, undefined, undefined, undefined])
  expect(resolved(ran)).toEqual(['haiku', OPUS, OPUS, OPUS, OPUS])
  expect(judged.length).toBe(0)
})

test('P0-2: an explicit Agent model is not capped by the parent policy', async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, NO_EVIDENCE, { parentModel: HAIKU, model: 'opus' })
  expect(ran[0]).toEqual({ routed: 'opus', resolved: 'opus' })
})

test('P0-2: a manual override is not capped by the parent policy', async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await cmd($, 'opus')
  await spawn($, NO_EVIDENCE, { parentModel: HAIKU })
  expect(ran[0]?.resolved).toBe('opus')
})

test('P0-2: complex downgrade protection still holds when Opus is not allowed', async ($, on) => {
  const { ran } = engine(on, { allow: ['haiku', 'sonnet'] })
  await $.session.start(START)
  await spawn($, COMPLEX, { parentModel: SONNET })
  // Opus is not allowed and the fallback (sonnet) is below the complex model:
  // the router refuses to pick a lower model and leaves the engine's choice.
  expect(ran[0]).toEqual({ routed: undefined, resolved: SONNET })
})

test('P0-2: out-of-order tier models turn the cap off and say so', { options: { simpleModel: 'opus', complexModel: 'haiku', useModelClassifier: false } }, async ($, on) => {
  const { ran } = engine(on)
  await $.session.start(START)
  await spawn($, SIMPLE, { parentModel: HAIKU })
  expect(ran[0]?.resolved).toBe('opus') // previous behaviour: the configured tier model
  const status = await cmd($, 'status')
  expect(status.text).toContain('Parent cap: off')
  expect(status.text).toContain('not in rising capability order')
})

// ---------------------------------------------------- the pure pieces directly

describe('spawnSkipReason', () => {
  const dflt = DEFAULT_CONFIG.routeAgentTypes
  test('eligibility table', () => {
    expect(spawnSkipReason({ subagentType: 'general-purpose' }, dflt)).toBe(undefined)
    expect(spawnSkipReason({}, dflt)).toBe(undefined)
    expect(spawnSkipReason({ subagentType: 'Explore' }, dflt)).toContain('not in routeAgentTypes')
    expect(spawnSkipReason({ subagentType: 'Explore' }, ['*'])).toBe(undefined)
    expect(spawnSkipReason({ subagentType: 'general-purpose', isTeammate: true }, ['*'])).toContain('teammates')
    expect(spawnSkipReason({ subagentType: 'general-purpose', workflow: { runId: 'wf_1' } }, ['*'])).toContain('workflow')
    expect(spawnSkipReason({ subagentType: 'general-purpose', fork: true }, ['*'])).toContain('fork')
    expect(spawnSkipReason({ subagentType: 'general-purpose', resume: { agentId: 'x' } }, ['*'])).toContain('resumed')
    expect(spawnSkipReason({ subagentType: 'general-purpose' }, [])).toContain('not in routeAgentTypes')
  })
})

describe('routeAgentTypes config', () => {
  test('default, lists, comma strings, "*" and invalid entries', () => {
    expect(parseConfig({}).config.routeAgentTypes).toEqual(['general-purpose'])
    expect(parseConfig({ routeAgentTypes: ['general-purpose', 'Explore'] }).config.routeAgentTypes).toEqual(['general-purpose', 'Explore'])
    expect(parseConfig({ routeAgentTypes: 'general-purpose, my:helper' }).config.routeAgentTypes).toEqual(['general-purpose', 'my:helper'])
    expect(parseConfig({ routeAgentTypes: ['*'] }).config.routeAgentTypes).toEqual(['*'])
    const bad = parseConfig({ routeAgentTypes: ['general-purpose', 'rm -rf /'] })
    expect(bad.config.routeAgentTypes).toEqual(['general-purpose'])
    expect(bad.warnings.join(' ')).toContain('not an agent type name')
    const wrongType = parseConfig({ routeAgentTypes: 5 as unknown as string })
    expect(wrongType.config.routeAgentTypes).toEqual(['general-purpose'])
    expect(wrongType.warnings.join(' ')).toContain('expected a list')
  })
  test('tier order check', () => {
    expect(tierOrderConsistent({ simple: 'haiku', moderate: 'sonnet', complex: 'opus' })).toBe(true)
    expect(tierOrderConsistent({ simple: 'haiku', moderate: 'opus', complex: 'opus' })).toBe(true)
    expect(tierOrderConsistent({ simple: 'opus', moderate: 'sonnet', complex: 'haiku' })).toBe(false)
    expect(parseConfig({ simpleModel: 'opus', complexModel: 'haiku' }).config.tierOrderConsistent).toBe(false)
  })
})

describe('evidenceTier', () => {
  test('safety defaults are not evidence; real signals are', () => {
    expect(classify(NO_EVIDENCE).tier).toBe('moderate')
    expect(classify(NO_EVIDENCE).evidenceTier).toBe('simple')
    expect(classify(SIMPLE).evidenceTier).toBe('simple')
    expect(classify(MODERATE).evidenceTier).toBe('moderate')
    expect(classify(COMPLEX).evidenceTier).toBe('complex')
    // Near-threshold raise to complex needs a complex signal, so it counts.
    const near = classify('Add a column showing the date to the transactions list page.')
    expect(near.ambiguous).toBe(true)
    expect(near.tier).toBe('complex')
    expect(near.evidenceTier).toBe('complex')
  })
})

describe('route() parent matrix', () => {
  const config = DEFAULT_CONFIG
  const tiers = { simple: SIMPLE, moderate: MODERATE, complex: COMPLEX, none: NO_EVIDENCE } as const
  // [parent, task] → expected model (undefined = stays on the parent)
  const cases: [string, keyof typeof tiers, string | undefined][] = [
    [HAIKU, 'none', undefined],
    [HAIKU, 'simple', 'haiku'],
    [HAIKU, 'moderate', 'sonnet'],
    [HAIKU, 'complex', 'opus'],
    [SONNET, 'none', 'sonnet'], // the tier model equals the parent's: no cap needed
    [SONNET, 'simple', 'haiku'],
    [SONNET, 'moderate', 'sonnet'],
    [SONNET, 'complex', 'opus'],
    [OPUS, 'none', 'sonnet'],
    [OPUS, 'simple', 'haiku'],
    [OPUS, 'moderate', 'sonnet'],
    [OPUS, 'complex', 'opus'],
  ]
  for (const [parent, task, want] of cases) {
    test(`parent ${parent}, ${task} task → ${want ?? 'parent'}`, () => {
      expect(route({ config, classification: classify(tiers[task]), parentModel: parent }).model).toBe(want)
    })
  }
  test('unknown parent model: no comparison, no cap', () => {
    expect(route({ config, classification: classify(NO_EVIDENCE), parentModel: 'some-gateway-model-1' }).model).toBe('sonnet')
  })
  test('Opus parent: a complex task whose tier model is below Opus stays on the parent', () => {
    const cfg = { ...config, models: { ...config.models, complex: 'sonnet' } }
    const d = route({ config: cfg, classification: classify(COMPLEX), parentModel: OPUS })
    expect(d.model).toBe(undefined)
    expect(d.reason).toContain(`kept parent ${OPUS}`)
  })
  test('overrides are not capped or floored by any parent', () => {
    for (const parent of [HAIKU, SONNET, OPUS]) {
      for (const o of ['haiku', 'sonnet', 'opus']) {
        const d = route({ config, classification: classify(COMPLEX), parentModel: parent, override: o })
        expect(d.model).toBe(o)
        expect(d.source).toBe('manual')
      }
    }
  })
  test('no parent given (main session, /route explain): unchanged behaviour', () => {
    expect(route({ config, classification: classify(NO_EVIDENCE) }).model).toBe('sonnet')
  })
})
