// Router: maps a classification (plus overrides, config and the parent
// model) to a model, and decides which subagent spawns may be routed at all.
// Pure module. Returning `model: undefined` means "pass through unchanged":
// the engine's own choice (the agent's model, the parent's, the session's).

import type { Classification } from './classifier'
import { isAllowedModel, KNOWN_ALIASES, modelRank, type RouterConfig, type Tier } from './config'

export type DecisionSource = 'auto' | 'manual' | 'explicit' | 'fallback' | 'disabled' | 'passthrough'

export interface Decision {
  model: string | undefined
  tier: Tier | undefined
  source: DecisionSource
  reason: string
}

export interface RouteInput {
  classification?: Classification
  config: RouterConfig
  /** `/route <model>` for this session, if set. */
  override?: string
  /** A model the caller named explicitly (the Agent tool's `model`). */
  requestedModel?: string
  /** The model the engine would otherwise use (main session: the step's model). */
  currentModel?: string
  /**
   * A subagent's parent model (`agent.spawn`'s `parentModel`). A complex task
   * never goes below it, and nothing goes above it without positive evidence.
   * Below it is fine for simple and moderate tasks: that is the cost saving.
   */
  parentModel?: string
  /** The settings' `availableModels`, when defined. */
  allowlist?: readonly string[]
}

function lower(a: string, b: string): boolean {
  const ra = modelRank(a)
  const rb = modelRank(b)
  return ra !== undefined && rb !== undefined && ra < rb
}

/** What `agent.spawn` reveals about an agent, for the eligibility check. */
export interface SpawnFacts {
  subagentType?: string
  fork?: boolean
  isTeammate?: boolean
  workflow?: unknown
  resume?: unknown
}

/** The Agent tool's own default when a call names no type. */
export const DEFAULT_AGENT_TYPE = 'general-purpose'

/**
 * Why the router must leave a spawn alone, or undefined when it may route it.
 * The engine does not tell hooks whether an agent's definition pins a model,
 * so only listed agent types are routed: every other type keeps the model its
 * definition or its parent gives it.
 */
export function spawnSkipReason(e: SpawnFacts, routeAgentTypes: readonly string[]): string | undefined {
  if (e.resume) return 'resumed agent keeps its model'
  // `fork` is the engine's flag; the type name is checked too, defensively.
  if (e.fork === true || e.subagentType === 'fork') return 'forks inherit the parent model'
  if (e.isTeammate) return 'teammates are not routed'
  if (e.workflow) return 'workflow agents are not routed'
  const type = e.subagentType || DEFAULT_AGENT_TYPE
  if (routeAgentTypes.includes('*') || routeAgentTypes.includes(type)) return undefined
  return `agent type "${type}" is not in routeAgentTypes`
}

export function sameModel(current: string, target: string): boolean {
  const c = current.toLowerCase()
  const t = target.toLowerCase()
  if (c === t) return true
  return (KNOWN_ALIASES as readonly string[]).includes(t) && c.includes(t)
}

export function route(input: RouteInput): Decision {
  const { config, classification: c, allowlist } = input

  if (!config.enabled) return { model: undefined, tier: c?.tier, source: 'disabled', reason: 'routing disabled' }

  // 1. A manual override for the session wins (still validated).
  if (input.override) {
    if (isAllowedModel(input.override, allowlist)) {
      return { model: input.override, tier: c?.tier, source: 'manual', reason: `manual override /route ${input.override}` }
    }
    // Invalid override: fall through to automatic routing, and say so.
  }

  // 2. A model the caller asked for explicitly is respected, never rewritten.
  if (input.requestedModel) {
    return { model: undefined, tier: c?.tier, source: 'explicit', reason: `caller asked for ${input.requestedModel}; kept` }
  }

  if (!c) return { model: undefined, tier: undefined, source: 'passthrough', reason: 'nothing to classify' }

  const note = input.override ? ` (override "${input.override}" is not a valid or allowed model; ignored)` : ''
  const target = config.models[c.tier]
  const why = `${c.tier} (score ${c.score}${c.ambiguous ? ', ambiguous → raised' : ''})${note}`

  let model: string | undefined
  let source: DecisionSource = 'auto'
  let reason = why

  if (isAllowedModel(target, allowlist)) {
    model = target
  } else if (config.fallback === 'default' && isAllowedModel(config.defaultModel, allowlist)) {
    model = config.defaultModel
    source = 'fallback'
    reason = `${why}; ${target} unavailable → fallback ${config.defaultModel}`
  } else {
    return { model: undefined, tier: c.tier, source: 'passthrough', reason: `${why}; no valid model → engine default` }
  }

  // 3. Never silently downgrade a complex task: below the complex model,
  //    or below what the engine (or the parent) would have used anyway.
  if (c.tier === 'complex') {
    if (lower(model, config.models.complex)) {
      return { model: undefined, tier: c.tier, source: 'passthrough', reason: `${reason}; refused to downgrade a complex task → engine default` }
    }
    if (input.currentModel && lower(model, input.currentModel)) {
      return { model: undefined, tier: c.tier, source: 'passthrough', reason: `${reason}; kept ${input.currentModel} (higher than ${model})` }
    }
    if (input.parentModel && lower(model, input.parentModel)) {
      return { model: undefined, tier: c.tier, source: 'passthrough', reason: `${reason}; kept parent ${input.parentModel} (higher than ${model})` }
    }
  }

  // 4. Parent cap: a subagent goes above its parent's model only as far as
  //    positive evidence (keywords or the judge) supports. Skipped when the
  //    parent's rank is unknown or the tier models are out of order.
  const parent = input.parentModel
  if (parent && config.tierOrderConsistent && lower(parent, model)) {
    const evidence = c.evidenceTier
    const justified = config.models[evidence]
    if (lower(justified, model)) {
      // The proposal outruns the evidence. Use the evidence tier's model if
      // that is still above the parent; otherwise stay on the parent.
      const ev = `${reason}; only ${evidence} evidence`
      if (lower(parent, justified) && isAllowedModel(justified, allowlist)) {
        model = justified
        reason = `${ev} → capped at ${justified}`
      } else {
        return { model: undefined, tier: c.tier, source: 'passthrough', reason: `${ev} → kept parent ${parent}` }
      }
    }
  }

  // Nothing to change when the engine already uses that model (an alias
  // such as `opus` matches the full id it names, e.g. `claude-opus-5-5`).
  if (input.currentModel && sameModel(input.currentModel, model)) {
    return { model: undefined, tier: c.tier, source, reason: `${reason}; already ${model}` }
  }

  return { model, tier: c.tier, source, reason }
}
