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
import type { EngineInterface, Register, StreamNext, TurnStepChunk, TurnStepInput, TurnStepResult } from 'claude-code'

import type { RouterSession } from '../types'
import { NO_CAUTION, onCleanTurn, onMiss } from '../src/caution'
import { applyJudge, classify, safetyFloor, type Classification } from '../src/classifier'
import { isAllowedModel, parseConfig, readAllowlist, type RouterConfig, type Tier } from '../src/config'
import { EMPTY_STATS, recordRequest, recordTurnEnd, ttlMsFromSetting, type ConvStats } from '../src/cost'
import { judgeError, judgeRequest, parseJudge } from '../src/llm'
import { appendEntry, attachOutcome, formatHistory, historyKey, redact, type RouteLogEntry } from '../src/logger'
import { afterJudge, canEscalate, escalateMain, planMain, tierOfModel, type MainFacts, type MainOutcome } from '../src/main'
import { parseRouteArgs, ROUTE_HELP } from '../src/override'
import { route, sameModel, spawnSkipReason, type Decision } from '../src/router'
import { breakage, type BreakageState } from '../src/signals'
import { summarizeHistory } from '../src/stats'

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
  /** promptCacheTtl from settings, when set; else cacheTtlMinutes. */
  settingsTtlMs: undefined as number | undefined,
}

// Main-session routing memory (spec §5). A hot reload starts it over: routing
// falls back to tier-only until new usage arrives; caution lives in $.state.
const main = {
  stats: EMPTY_STATS as ConvStats,
  lastText: undefined as string | undefined,
  lastTier: undefined as Tier | undefined,
  /** The model that answered the previous turn. */
  lastModel: undefined as string | undefined,
  /** The previous turn was a pushback: another one moves up instead of retrying. */
  lastPushback: false,
  breakagePending: false,
  // The turn in flight.
  turnId: undefined as string | undefined,
  turnText: undefined as string | undefined,
  turnTier: undefined as Tier | undefined,
  turnModel: undefined as string | undefined,
  turnFacts: undefined as MainFacts | undefined,
  turnRequests: 0,
  turnMiss: false,
  turnPushback: false,
  /** Broke, and no request has run on the escalated model since. */
  brokeUnanswered: false,
  turnEscalated: new Map<string, string>(),
  breakage: {} as BreakageState,
}

function startMainTurn(turnId: string): void {
  main.turnId = turnId
  main.turnText = undefined
  main.turnTier = undefined
  main.turnModel = undefined
  main.turnFacts = undefined
  main.turnRequests = 0
  main.turnMiss = false
  main.turnPushback = false
  main.brokeUnanswered = false
  main.breakage = {}
}

type Judged = { c: Classification; judge?: RouteLogEntry['judge']; pushback?: boolean }

async function classifyTask(
  $: EngineInterface,
  config: RouterConfig,
  text: string,
  opts: { forceJudge?: boolean; skipJudge?: boolean; signal?: AbortSignal; subagentType?: string; previous?: string; main?: boolean } = {},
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
  const req = judgeRequest(text, config.models.simple, { subagentType: opts.subagentType, previous: opts.previous, main: opts.main })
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
    return { c: judged, pushback: verdict.pushback, judge: { model, label: verdict.tier, why: verdict.reason, ...(raised ? { floor: raised } : {}), ...usage } }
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

/** Main session (spec §5.6): `notify` picks status / toast on a switch / silent. */
function announceMain($: EngineInterface, config: RouterConfig, d: Decision, previous: string | undefined, escalation?: string, retry = false): void {
  if (config.notify !== 'silent') $.ui.status(`⇢ ${d.model ?? 'unchanged'}${d.tier ? ` (${d.tier})` : ''}`)
  const switched = d.model !== undefined && previous !== undefined && !sameModel(previous, d.model) && !sameModel(d.model, previous)
  if (config.notify === 'toast' && switched) {
    const why = escalation === 'pushback' ? 'you pushed back' : escalation === 'breakage' ? 'tests or tools failed' : d.reason
    $.ui.toast(`${escalation && !retry ? '↑' : '→'} ${d.model}: ${why}`)
  }
  if (config.logLevel === 'debug') $.ui.toast(`model router (main): ⇢ ${d.model ?? 'unchanged'} — ${d.reason}`)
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

// The routed request, guarded against an unavailable model (re-run once,
// only before output, never after an interrupt).
async function* guardedStep(
  $: EngineInterface,
  config: RouterConfig,
  e: TurnStepInput,
  next: StreamNext<'turn.step'>,
): AsyncGenerator<TurnStepChunk, TurnStepResult> {
  // Which requests are guarded: a main-session request this plugin routed,
  // and a subagent request on a model this plugin assigned at spawn.
  let model: string | undefined
  let fallbackTo: string | undefined // undefined: re-run as the engine had it
  if (e.agentId === undefined) {
    model = main.turnEscalated.get(e.turnId) ?? turnModels.get(e.turnId)
    // Already on that model (an alias names the full id): nothing to rewrite.
    if (model && sameModel(e.model, model)) model = undefined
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
    // An escalated model that failed is not tried again this turn.
    main.turnEscalated.delete(e.turnId)
    runtime.lastMainModel = undefined
    turnFallbacks.set(e.turnId, note)
  } else {
    agentFallbacks.set(e.agentId, to)
    turnFallbacks.set(e.agentId, note)
  }
  if (config.logLevel !== 'off') $.ui.toast(`model router: ${model} failed, request re-ran on ${to}`)
  return yield* next(fallbackTo ? { ...e, model: fallbackTo } : e)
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
      const settings = await $.settings.read()
      runtime.allowlist = readAllowlist(settings)
      runtime.settingsTtlMs = ttlMsFromSetting((settings as Record<string, unknown> | undefined)?.promptCacheTtl)
    } catch {
      runtime.allowlist = undefined
      runtime.settingsTtlMs = undefined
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
        // Like /route auto, this also clears main-session caution (spec §5.5).
        await update($, sessionState, s => ({ ...s, paused: false, caution: undefined }))
        return { text: 'Routing resumed.' }
      case 'history':
        return { text: formatHistory(await $.store.get(runtime.historyKey), cmd.count) }
      case 'stats': {
        let baseline = cmd.baseline
        if (!baseline) {
          try { baseline = await $.session.model() } catch { baseline = undefined }
        }
        try {
          return { text: summarizeHistory(await $.store.get(runtime.historyKey), config.prices, baseline) }
        } catch {
          return { text: 'Could not read the routing history to estimate spend.' }
        }
      }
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
            `Main session: notify: ${config.notify}; cost-aware switching: ${config.costAwareSwitching ? 'on' : 'off'} (horizon ${config.switchHorizon} turns, cache TTL ${runtime.settingsTtlMs !== undefined ? `${runtime.settingsTtlMs / 60_000} min from promptCacheTtl` : `${config.cacheTtlMinutes} min`}); caution: ${s.caution?.level ? `on (${s.caution.cleanTurns}/${config.cautionCleanTurns} clean turns)` : 'none'}`,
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
        startMainTurn(e.turnId)
        if (e.text.trim() === '') {
          // A continuation (no new prompt) keeps the last decision.
          if (runtime.lastMainModel) turnModels.set(e.turnId, runtime.lastMainModel)
          main.turnModel = runtime.lastMainModel
        } else {
          const session = await $.session.model()
          const f: MainFacts = {
            text: e.text,
            previousText: main.lastText,
            previousTier: main.lastTier,
            previousModel: main.lastModel,
            previousPushback: main.lastPushback,
            breakagePending: main.breakagePending,
            caution: s.caution ?? NO_CAUTION,
            currentModel: main.lastModel ?? session,
            override: s.override,
            config,
            allowlist: runtime.allowlist,
            stats: main.stats,
            nowMs: Date.now(),
            ttlMs: runtime.settingsTtlMs ?? config.cacheTtlMinutes * 60_000,
          }
          main.breakagePending = false
          const plan = planMain(f)
          let o: MainOutcome
          let judged: Judged | undefined
          if (plan.judge) {
            judged = await classifyTask($, config, e.text, { signal: next.signal, previous: f.previousText, main: true })
            o = afterJudge(f, judged.c.tier, !!judged.pushback)
          } else {
            o = plan.outcome
          }
          const d = o.decision
          if (o.escalation) main.turnMiss = true
          main.turnPushback = o.escalation === 'pushback'
          main.turnText = e.text
          main.turnTier = o.tier
          main.turnModel = d.model ?? f.currentModel
          // An override is authoritative: breakage never escalates it mid-turn.
          main.turnFacts = o.skipped === 'override' ? undefined : f
          runtime.lastMainModel = d.model
          if (d.model) turnModels.set(e.turnId, d.model)
          announceMain($, config, d, f.currentModel, o.escalation, o.retry)
          await writeLog($, config, {
            at: new Date().toISOString(),
            scope: 'main',
            task: redact(e.text),
            tier: d.tier,
            score: judged?.c.score,
            model: d.model,
            source: d.source,
            reason: d.reason,
            ref: e.turnId,
            judge: judged?.judge,
            ...(o.skipped ? { skippedJudge: o.skipped } : {}),
            ...(o.escalation ? { escalation: o.escalation } : {}),
            ...(o.retry ? { retry: true } : {}),
            ...(f.caution.level ? { caution: f.caution.level } : {}),
            ...(o.followUp ? { followUp: true } : {}),
            ...(/switching costs more/.test(d.reason) ? { cost: 'kept the warm model: switching costs more' } : {}),
          })
        }
      }
    } catch {
      turnModels.delete(e.turnId)
    }
    return next(e)
  })

  on('turn.step', async function* ($, e, next) {
    const r = yield* guardedStep($, config, e, next)
    // Main session: per-request usage feeds the cost check (spec §5.2).
    if (e.agentId === undefined && config.routeMainLoop) {
      try {
        if (r.usage) {
          main.stats = recordRequest(main.stats, r.usage.model, r.usage, Date.now())
          if (main.turnId === e.turnId) {
            main.turnRequests++
            if (main.turnEscalated.has(e.turnId)) main.brokeUnanswered = false
          }
        }
      } catch {
        // Stats are best-effort; the request already ran.
      }
    }
    return r
  })

  // Breakage observer (spec §5.4): reads main-session tool results, never
  // changes them. Any error in the analysis leaves the result as it was.
  on('tool.call', async ($, e, next) => {
    const r = await next(e)
    if (e.agentId !== undefined || !config.enabled || !config.routeMainLoop || main.turnId === undefined) return r
    try {
      const b = breakage(main.breakage, {
        tool: e.tool,
        isError: r.isError === true,
        text: String(r.text ?? ''),
        interrupted: next.signal.aborted,
        denied: r.deny !== undefined,
      })
      main.breakage = b.state
      if (b.broke) {
        const turnId = main.turnId
        main.turnMiss = true
        main.brokeUnanswered = true
        const f = main.turnFacts
        if (f && !main.turnEscalated.has(turnId)) {
          const g = { ...f, previousModel: main.turnModel }
          if (canEscalate(g)) {
            const o = escalateMain(g, 'breakage')
            if (o.decision.model) {
              main.turnEscalated.set(turnId, o.decision.model)
              main.turnTier = o.tier
              announceMain($, config, o.decision, main.turnModel, 'breakage')
            }
          }
        }
      }
    } catch {
      // fail open: the result goes back untouched
    }
    return r
  })

  on('turn.complete', async ($, e, next) => {
    const ref = e.agentId ?? e.turnId
    const fallback = turnFallbacks.get(ref)
    turnFallbacks.delete(ref)
    if (e.agentId === undefined) turnModels.delete(e.turnId)
    if (e.agentId === undefined && main.turnId === e.turnId) {
      try {
        main.stats = recordTurnEnd(main.stats, main.turnRequests)
        const miss = main.turnMiss
        await update($, sessionState, s => ({
          ...s,
          caution: miss ? onMiss(s.caution ?? NO_CAUTION) : onCleanTurn(s.caution ?? NO_CAUTION, config.cautionCleanTurns),
        }))
        if (main.turnText !== undefined) main.lastText = main.turnText
        if (main.turnTier !== undefined) main.lastTier = main.turnTier
        // Only a turn that evaluated a message decides the streak; a continuation keeps it.
        if (main.turnText !== undefined) main.lastPushback = main.turnPushback
        main.lastModel = e.usage?.model ?? main.turnEscalated.get(e.turnId) ?? main.turnModel ?? main.lastModel
        // A break the escalated model never got to answer carries to the next turn.
        main.breakagePending = main.brokeUnanswered
      } catch {
        // best-effort
      }
      main.turnEscalated.delete(e.turnId)
      main.turnId = undefined
    }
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
