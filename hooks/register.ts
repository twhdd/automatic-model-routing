// Automatic Model Router: wiring between Claude Code's events and the pure
// modules in ../src. Every routing hook fails open: on any error the request
// continues exactly as the engine would have run it.
//
// Events used (verified in the 2.1.317 type declarations; agent.spawn's
// subagentType, fork, isTeammate, workflow and parentModel re-checked in 2.1.318):
//   agent.spawn   rewrite `model` of a subagent about to start
//   turn.start    read the main-session prompt; decide once per turn
//   turn.step     rewrite `model` of each main-session request (opt-in)
//   turn.complete record the outcome (end reason, tokens, answering model)
//   session.start / command.run   the /route command

import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, TurnStepChunk } from 'claude-code'

import type { RouterSession } from '../types'
import { applyJudge, classify, safetyFloor, type Classification } from '../src/classifier'
import { isAllowedModel, parseConfig, readAllowlist, type RouterConfig } from '../src/config'
import { judgeError, judgeRequest, parseJudge } from '../src/llm'
import { appendEntry, attachOutcome, formatHistory, historyKey, redact, type RouteLogEntry } from '../src/logger'
import { parseRouteArgs, ROUTE_HELP } from '../src/override'
import { route, sameModel, spawnSkipReason, type Decision } from '../src/router'

const sessionState = atom(
  { plugin: 'automatic-model-router', key: 'session' } as const,
  { paused: false } as RouterSession,
)

// Module memory. A hot reload starts these over: a turn in flight then simply
// passes its remaining requests through unchanged.
const turnModels = new Map<string, string>()
const turnFallbacks = new Map<string, string>()
const loggedRefs = new Set<string>()
// Models this plugin assigned to subagents, and subagents moved to another
// model after their assigned one failed.
const routedModels = new Set<string>()
const agentFallbacks = new Map<string, string>()
const runtime = {
  allowlist: undefined as string[] | undefined,
  lastMainModel: undefined as string | undefined,
  historyKey: historyKey(undefined),
}

type Judged = { c: Classification; judge?: RouteLogEntry['judge'] }

async function classifyTask(
  $: EngineInterface,
  config: RouterConfig,
  text: string,
  opts: { forceJudge?: boolean; skipJudge?: boolean; signal?: AbortSignal; subagentType?: string } = {},
): Promise<Judged> {
  const c = classify(text, config.thresholds)
  // Judge-first: the small model classifies every task whose model is not
  // already decided (override, explicit model), and its tier stands, up or
  // down, raised only to a keyword safety floor. Each task gets its own call,
  // so parallel subagents are judged independently. It is a direct
  // completion, not a turn, so it never re-enters the router. If it fails,
  // times out or answers out of format, the keyword classification stands
  // and the log says so: a fallback never looks like a judge verdict.
  const wanted = opts.forceJudge || (!opts.skipJudge && config.useModelClassifier)
  if (!wanted) return { c }
  const fallback = (error: string): Classification => ({ ...c, signals: [...c.signals, `judge ${error} → keyword tier ${c.tier}`] })
  const req = judgeRequest(text, config.models.simple, { subagentType: opts.subagentType })
  const model = req.model
  const started = Date.now()
  try {
    const r = await $.model.complete(req, opts.signal ? { signal: opts.signal } : undefined)
    const usage = { inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens, latencyMs: Date.now() - started }
    if (!r.isAnswered) {
      const error = judgeError(r.reason, !!opts.signal?.aborted, req.timeoutMs)
      return { c: fallback(error), judge: { model, error, fallback: true, ...usage } }
    }
    const verdict = parseJudge(r.text)
    if (!verdict) return { c: fallback('malformed reply'), judge: { model, error: 'malformed reply', fallback: true, ...usage } }
    const floor = safetyFloor(text)
    const judged = applyJudge(c, verdict.tier, floor, verdict.reason)
    const raised = judged.tier !== verdict.tier ? `${floor.tier} (${floor.rules.join(', ')})` : undefined
    return { c: judged, judge: { model, label: verdict.tier, why: verdict.reason, ...(raised ? { floor: raised } : {}), ...usage } }
  } catch (err) {
    const error = `failed: ${String(err).slice(0, 80)}`
    return { c: fallback(error), judge: { model, error, fallback: true, latencyMs: Date.now() - started } }
  }
}

// History updates are read-modify-write on one store key; parallel subagents
// would lose entries, so each update waits for the previous one.
let storeQueue: Promise<void> = Promise.resolve()
function queued(task: () => Promise<void>): Promise<void> {
  const run = storeQueue.then(task, task)
  storeQueue = run.catch(() => undefined)
  return run
}

async function writeLog($: EngineInterface, config: RouterConfig, entry: RouteLogEntry): Promise<void> {
  if (config.logLevel === 'off') return
  const key = runtime.historyKey
  if (entry.ref) loggedRefs.add(entry.ref)
  try {
    await queued(async () => {
      await $.store.set(key, appendEntry(await $.store.get(key), entry))
    })
  } catch {
    // History is best-effort; routing never depends on it.
  }
}

function announce($: EngineInterface, config: RouterConfig, scope: 'main' | 'subagent', d: Decision): void {
  if (config.logLevel === 'off') return
  const label = `⇢ ${d.model ?? 'unchanged'}${d.tier ? ` (${d.tier})` : ''}`
  if (scope === 'main') $.ui.status(label)
  if (config.logLevel === 'debug') $.ui.toast(`model router (${scope}): ${label} — ${d.reason}`)
}

async function recordOutcome($: EngineInterface, ref: string, outcome: RouteLogEntry['outcome']): Promise<void> {
  const key = runtime.historyKey
  try {
    await queued(async () => {
      await $.store.set(key, attachOutcome(await $.store.get(key), ref, outcome))
    })
  } catch {
    // best-effort
  }
}

async function projectRoot($: EngineInterface): Promise<string | undefined> {
  try {
    return (await $.session.root()) || (await $.session.cwd())
  } catch {
    try {
      return await $.session.cwd()
    } catch {
      return undefined
    }
  }
}

export const register: Register = (on, options) => {
  const { config, warnings } = parseConfig(options)

  on('session.start', async ($, e, next) => {
    try {
      await $.command.register({
        name: 'route',
        description: 'Automatic model router: status, override (haiku/sonnet/opus/auto), off/on, explain, history',
        argumentHint: 'status | auto | <model> | off | on | explain <task> | history [n]',
      })
    } catch {
      // A missing command does not stop routing.
    }
    try {
      runtime.allowlist = readAllowlist(await $.settings.read())
    } catch {
      runtime.allowlist = undefined
    }
    runtime.historyKey = historyKey((await projectRoot($)) ?? e.cwd)
    if (warnings.length > 0) $.ui.toast(`automatic-model-router: ${warnings.length} config issue(s), see /route status`)
    return next(e)
  })

  on('command.run', { command: 'route' }, async ($, e) => {
    const cmd = parseRouteArgs(e.args)
    switch (cmd.kind) {
      case 'set': {
        if (!isAllowedModel(cmd.model, runtime.allowlist)) {
          return { text: `Override refused: ${cmd.model} is not in this environment's availableModels (${runtime.allowlist?.join(', ')}). Routing is unchanged.` }
        }
        await update($, sessionState, s => ({ ...s, override: cmd.model }))
        return {
          text: `Model override: ${cmd.model} for subagents of the routed agent types (${config.routeAgentTypes.join(', ') || 'none'})${config.routeMainLoop ? ' and main-session requests' : ' (main-session routing is off in config)'}. It replaces automatic routing, including a model an Agent call names. /route auto to undo.`,
        }
      }
      case 'auto':
        await update($, sessionState, s => ({ paused: s.paused }))
        return { text: 'Automatic routing restored.' }
      case 'off':
        await update($, sessionState, s => ({ ...s, paused: true }))
        $.ui.status(undefined)
        return { text: 'Routing paused for this session. /route on to resume.' }
      case 'on':
        await update($, sessionState, s => ({ ...s, paused: false }))
        return { text: 'Routing resumed.' }
      case 'history':
        return { text: formatHistory(await $.store.get(runtime.historyKey), cmd.count) }
      case 'clear-history':
        await $.store.delete(runtime.historyKey)
        return { text: 'Routing history for this project cleared.' }
      case 'explain': {
        const s = await read($, sessionState)
        const { c, judge } = await classifyTask($, config, cmd.text, { forceJudge: cmd.forceJudge, skipJudge: !!s.override })
        const d = route({ classification: c, config, override: s.override, allowlist: runtime.allowlist })
        return {
          text: [
            `Task: ${redact(cmd.text, 200)}`,
            `Tier: ${c.tier} (base ${c.baseTier}, score ${c.score}${c.ambiguous ? ', ambiguous' : ''}${c.noEvidence ? ', no evidence' : ''})`,
            `Model: ${d.model ?? '(unchanged)'} [${d.source}]: ${d.reason}`,
            `Signals: ${c.signals.join('; ') || 'none'}`,
            judge
              ? `Judge (${judge.model}): ${judge.label ?? judge.error}${judge.inputTokens !== undefined ? `, ${judge.inputTokens} in / ${judge.outputTokens} out tokens` : ''}${judge.latencyMs !== undefined ? `, ${judge.latencyMs} ms` : ''}`
              : 'Judge: not consulted',
          ].join('\n'),
        }
      }
      case 'help':
        return { text: ROUTE_HELP }
      case 'error':
        return { text: `${cmd.message}\n\n${ROUTE_HELP}` }
      case 'status': {
        const s = await read($, sessionState)
        const m = config.models
        return {
          text: [
            `Automatic model router: ${!config.enabled ? 'DISABLED in config' : s.paused ? 'PAUSED (/route on)' : 'active'}`,
            `Mode: ${s.override ? `manual override → ${s.override}` : 'automatic'}`,
            `Scope: subagents ${config.routeSubagents ? 'on' : 'off'}, main session ${config.routeMainLoop ? 'on (per request)' : 'off'}`,
            `Agent types routed: ${config.routeAgentTypes.length ? config.routeAgentTypes.join(', ') : 'none'} (others, teammates and workflow agents keep their own or the parent's model)`,
            `Parent cap: ${config.tierOrderConsistent ? 'on (no subagent above its parent without evidence)' : 'off (tier models out of order)'}`,
            `Tiers: simple → ${m.simple}, moderate → ${m.moderate}, complex → ${m.complex}; fallback ${config.defaultModel} (${config.fallback})`,
            `Thresholds: moderate ≥ ${config.thresholds.moderate}, complex ≥ ${config.thresholds.complex}; judge ${config.useModelClassifier ? 'on (judge-first: every routed task, keyword floors, keyword fallback)' : 'off (keywords only)'}; logging ${config.logLevel}`,
            `Allowlist (availableModels): ${runtime.allowlist ? runtime.allowlist.join(', ') : 'none set'}`,
            ...(warnings.length ? ['Config issues:', ...warnings.map(w => `  - ${w}`)] : []),
          ].join('\n'),
        }
      }
    }
  })

  on('agent.spawn', async ($, e, next) => {
    if (!config.enabled || !config.routeSubagents) return next(e)
    // Resumed runs, forks, teammates, workflow agents and agent types outside
    // routeAgentTypes keep the model their definition or parent gives them:
    // the spawn goes on untouched (`model` stays as the call left it).
    if (spawnSkipReason(e, config.routeAgentTypes)) return next(e)
    const s = await read($, sessionState)
    if (s.paused) return next(e)

    const { c, judge } = await classifyTask($, config, `${e.description}\n${e.prompt}`, {
      skipJudge: !!s.override || !!e.model,
      signal: next.signal,
      subagentType: e.subagentType || 'general-purpose',
    })
    // Interrupted while classifying: hand the spawn back untouched, no log.
    if (next.signal.aborted) return next(e)
    const d = route({
      classification: c,
      config,
      override: s.override,
      requestedModel: e.model,
      parentModel: e.parentModel,
      allowlist: runtime.allowlist,
    })
    announce($, config, 'subagent', d)

    let reason = d.reason
    if (d.model && d.source !== 'explicit') routedModels.add(d.model)
    let result
    let failed = false
    if (d.model) {
      try {
        result = await next({ ...e, model: d.model })
      } catch (err) {
        // A cancelled spawn is never retried or reported as a model failure.
        if (next.signal.aborted) throw err
        // The engine refused the routed model: run the spawn unchanged.
        failed = true
        reason += `; ${d.model} FAILED (${String(err).slice(0, 80)}) → ran unchanged`
        if (config.logLevel !== 'off') $.ui.toast(`model router: ${d.model} unavailable, subagent ran on its default model`)
        result = await next(e)
      }
    } else {
      result = await next(e)
    }

    await writeLog($, config, {
      at: new Date().toISOString(),
      scope: 'subagent',
      task: redact(e.description || e.prompt),
      tier: d.tier,
      score: c.score,
      // What actually runs: the engine's resolved model, never the failed one.
      model: result.model ?? (failed ? undefined : d.model),
      source: failed ? 'fallback' : d.source,
      reason,
      ref: result.agentId,
      judge,
    })
    return result
  }).catch(($, e, next) => next(e)) // fail open: the spawn as the caller asked

  on('turn.start', async ($, e, next) => {
    if (e.agentId !== undefined || !config.enabled || !config.routeMainLoop) return next(e)
    try {
      const s = await read($, sessionState)
      if (!s.paused) {
        if (e.text.trim() === '') {
          // A continuation (no new prompt) keeps the last decision.
          if (runtime.lastMainModel) turnModels.set(e.turnId, runtime.lastMainModel)
        } else {
          const { c, judge } = await classifyTask($, config, e.text, { skipJudge: !!s.override, signal: next.signal })
          const current = await $.session.model()
          const d = route({ classification: c, config, override: s.override, currentModel: current, allowlist: runtime.allowlist })
          runtime.lastMainModel = d.model
          if (d.model) turnModels.set(e.turnId, d.model)
          announce($, config, 'main', d)
          await writeLog($, config, {
            at: new Date().toISOString(),
            scope: 'main',
            task: redact(e.text),
            tier: d.tier,
            score: c.score,
            model: d.model,
            source: d.source,
            reason: d.reason,
            ref: e.turnId,
            judge,
          })
        }
      }
    } catch {
      turnModels.delete(e.turnId)
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    // Which requests are guarded: a main-session request this plugin routed,
    // and a subagent request on a model this plugin assigned at spawn.
    let model: string | undefined
    let fallbackTo: string | undefined // undefined: re-run as the engine had it
    if (e.agentId === undefined) {
      model = turnModels.get(e.turnId)
    } else {
      const fixed = agentFallbacks.get(e.agentId)
      if (fixed) return yield* next({ ...e, model: fixed })
      if ([...routedModels].some(m => sameModel(e.model, m))) {
        model = e.model
        fallbackTo = await $.session.model()
      }
    }
    if (!model) return yield* next(e)

    // Verified on 2.1.318: an unknown or unavailable model does not throw
    // here. The request yields only `engine` chunks and resolves with no
    // response (stopReason and usage null); the engine then shows an error.
    // Those leading engine chunks are held back until real output arrives, so
    // a failed request leaves nothing behind when it is re-run once. Once
    // output has streamed, or the person interrupted, nothing is re-run.
    const stream = next({ ...e, model })
    const held: TurnStepChunk[] = []
    let streamed = false
    let failure: string
    try {
      for await (const chunk of stream) {
        if (!streamed && chunk.kind === 'engine') {
          held.push(chunk)
          continue
        }
        if (!streamed) {
          streamed = true
          yield* held
          held.length = 0
        }
        yield chunk
      }
      const r = await stream.result
      if (streamed || r.stopReason !== null || r.usage !== null || next.signal.aborted) {
        yield* held
        return r
      }
      failure = 'no response'
    } catch (err) {
      if (streamed || next.signal.aborted) throw err
      failure = String(err).slice(0, 80)
    }

    const to = fallbackTo ?? e.model
    const note = `${model} failed before output (${failure}) → re-ran on ${to}`
    if (e.agentId === undefined) {
      turnModels.delete(e.turnId)
      runtime.lastMainModel = undefined
      turnFallbacks.set(e.turnId, note)
    } else {
      agentFallbacks.set(e.agentId, to)
      turnFallbacks.set(e.agentId, note)
    }
    if (config.logLevel !== 'off') $.ui.toast(`model router: ${model} failed, request re-ran on ${to}`)
    return yield* next(fallbackTo ? { ...e, model: fallbackTo } : e)
  })

  on('turn.complete', async ($, e, next) => {
    const ref = e.agentId ?? e.turnId
    const fallback = turnFallbacks.get(ref)
    turnFallbacks.delete(ref)
    if (e.agentId === undefined) turnModels.delete(e.turnId)
    if (loggedRefs.has(ref)) {
      loggedRefs.delete(ref)
      await recordOutcome($, ref, {
        reason: e.reason,
        answeredBy: e.usage?.model,
        inputTokens: e.usage?.input_tokens,
        outputTokens: e.usage?.output_tokens,
        cacheReadTokens: e.usage?.cache_read_input_tokens,
        cacheCreationTokens: e.usage?.cache_creation_input_tokens,
        fallback,
      })
    }
    return next(e)
  })
}
