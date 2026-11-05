// Router: maps a classification (plus overrides and config) to a model.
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
  /** The settings' `availableModels`, when defined. */
  allowlist?: readonly string[]
}

function lower(a: string, b: string): boolean {
  const ra = modelRank(a)
  const rb = modelRank(b)
  return ra !== undefined && rb !== undefined && ra < rb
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
  //    or below what the engine would have used anyway.
  if (c.tier === 'complex') {
    if (lower(model, config.models.complex)) {
      return { model: undefined, tier: c.tier, source: 'passthrough', reason: `${reason}; refused to downgrade a complex task → engine default` }
    }
    if (input.currentModel && lower(model, input.currentModel)) {
      return { model: undefined, tier: c.tier, source: 'passthrough', reason: `${reason}; kept ${input.currentModel} (higher than ${model})` }
    }
  }

  // Nothing to change when the engine already uses that model (an alias
  // such as `opus` matches the full id it names, e.g. `claude-opus-5-5`).
  if (input.currentModel && sameModel(input.currentModel, model)) {
    return { model: undefined, tier: c.tier, source, reason: `${reason}; already ${model}` }
  }

  return { model, tier: c.tier, source, reason }
}
