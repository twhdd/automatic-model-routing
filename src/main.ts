// Main-session routing decision (spec §5.1). Pure: register.ts gathers the
// facts, calls the judge when planMain asks for it, and applies the outcome.

import { applyCaution, type Caution } from './caution'
import { safetyFloor, type Classification } from './classifier'
import { isAllowedModel, modelRank, type RouterConfig, type Tier } from './config'
import { cheaperToSwitch, familyOf, type ConvStats } from './cost'
import { route, sameModel, type Decision } from './router'
import { isFollowUp, isPushback } from './signals'

export type SkipReason = 'override' | 'follow-up' | 'pushback' | 'breakage' | 'floor' | 'converged'

export interface MainFacts {
  text: string
  previousText?: string
  previousTier?: Tier
  /** The model that answered the previous turn. */
  previousModel?: string
  /** The previous turn was itself a pushback (retry or escalation): another one moves up a tier. */
  previousPushback?: boolean
  breakagePending: boolean
  caution: Caution
  /** The model that answered the last main request, else the session model: the warm cache is there. */
  currentModel: string
  override?: string
  config: RouterConfig
  allowlist?: readonly string[]
  stats: ConvStats
  nowMs: number
  ttlMs: number
}

export interface MainOutcome {
  decision: Decision
  tier: Tier
  skipped?: SkipReason
  escalation?: 'pushback' | 'breakage'
  /** A first pushback reruns on the model that answered, rather than moving up. */
  retry?: boolean
  followUp: boolean
}

const TIERS: readonly Tier[] = ['simple', 'moderate', 'complex']

const below = (a: string | undefined, b: string): boolean => {
  if (!a) return false
  const ra = modelRank(a), rb = modelRank(b)
  return ra !== undefined && rb !== undefined && ra < rb
}

/** The tier whose configured model is this model (same alias or family). */
export function tierOfModel(model: string | undefined, config: RouterConfig): Tier | undefined {
  if (!model) return undefined
  const fam = familyOf(model)
  return TIERS.find(t => {
    const m = config.models[t]
    return sameModel(model, m) || sameModel(m, model) || (fam !== undefined && familyOf(m) === fam)
  })
}

function classification(tier: Tier): Classification {
  return { tier, baseTier: tier, score: 0, margin: 0, ambiguous: false, noEvidence: false, evidenceTier: tier, signals: [] }
}

/** Route a tier for the main session. The session model is not a floor, so
 *  route() gets no currentModel and always names a model; the cost check
 *  then decides whether moving down from the warm model pays off. */
function routeTier(f: MainFacts, tier: Tier, costCheck: boolean): Decision {
  const d = route({ classification: classification(tier), config: f.config, allowlist: f.allowlist })
  const reason = d.reason.replace(/ \(score 0\)/, '')
  if (costCheck && d.model && f.config.costAwareSwitching && below(d.model, f.currentModel)
    && !cheaperToSwitch(f.currentModel, d.model, f.stats, f.nowMs, f.ttlMs, f.config.switchHorizon, f.config.prices)) {
    return { ...d, model: f.currentModel, reason: `${reason}; kept ${f.currentModel}: switching costs more` }
  }
  return { ...d, reason }
}

/** `tier` is the judge verdict with floors applied, or the keyword fallback tier. */
export function resolveMain(f: MainFacts, tier: Tier): MainOutcome {
  const t = applyCaution(tier, f.caution)
  const decision = routeTier(f, t, true)
  if (t !== tier) decision.reason = `${decision.reason}; caution: ${tier} → ${t}`
  return { decision, tier: t, followUp: false }
}

/** One tier above the model that answered the previous turn, capped at complex. Moving up is never cost-checked. */
export function escalateMain(f: MainFacts, why: 'pushback' | 'breakage'): MainOutcome {
  const prev = tierOfModel(f.previousModel, f.config) ?? 'simple'
  const tier = TIERS[Math.min(TIERS.indexOf(prev) + 1, TIERS.length - 1)] ?? 'complex'
  const decision = routeTier(f, tier, false)
  decision.reason = `${decision.reason}; escalated: ${why === 'pushback' ? 'you pushed back' : 'tools broke'} after ${f.previousModel}`
  return { decision, tier, skipped: why, escalation: why, followUp: false }
}

/** Whether a miss on the previous turn can be escalated (it ran below the complex model). */
export function canEscalate(f: MainFacts): boolean {
  return below(f.previousModel, f.config.models.complex)
}

/** Same-tier retry: a first pushback reruns on the tier of the model that
 *  answered (its cache is warm, so no cost check and no caution). A second
 *  pushback in a row escalates one tier. */
export function pushbackMain(f: MainFacts): MainOutcome {
  if (f.previousPushback) return escalateMain(f, 'pushback')
  const tier = tierOfModel(f.previousModel, f.config) ?? f.previousTier ?? 'simple'
  const decision = routeTier(f, tier, false)
  decision.reason = `${decision.reason}; retried: you pushed back after ${f.previousModel}`
  return { decision, tier, skipped: 'pushback', escalation: 'pushback', retry: true, followUp: false }
}

/** The judge ran: a judge-reported pushback is handled like a word-matched one. */
export function afterJudge(f: MainFacts, tier: Tier, pushback: boolean): MainOutcome {
  if (!pushback || !canEscalate(f)) return resolveMain(f, tier)
  return retryable(f) ? pushbackMain(f) : escalateMain(f, 'pushback')
}

/** A same-tier retry is only for a plain pushback: if tools also broke, the previous model failed and goes up. */
function retryable(f: MainFacts): boolean {
  return !f.breakagePending
}

export function planMain(f: MainFacts): { judge: false; outcome: MainOutcome } | { judge: true } {
  // 1. A valid override wins (an invalid one is ignored, as in route()).
  if (f.override && isAllowedModel(f.override, f.allowlist)) {
    const decision = route({ config: f.config, override: f.override, allowlist: f.allowlist })
    const tier = tierOfModel(f.override, f.config) ?? f.previousTier ?? 'moderate'
    return { judge: false, outcome: { decision, tier, skipped: 'override', followUp: false } }
  }

  // 2. A complex safety floor binds before anything else lowers or caps the tier
  //    (floors only raise). A miss alongside it is still recorded as one.
  const pushback = isPushback(f.text, f.previousText)
  const miss = (pushback || f.breakagePending) && canEscalate(f)
  if (safetyFloor(f.text).tier === 'complex') {
    const o = resolveMain(f, 'complex')
    return { judge: false, outcome: { ...o, skipped: 'floor', ...(miss ? { escalation: pushback ? 'pushback' : 'breakage' } : {}) } }
  }

  // 3. Pushback (same-tier retry, then up) or pending breakage (up), when the
  //    previous turn ran below the complex model.
  if (miss) {
    const outcome = pushback && retryable(f) ? pushbackMain(f) : escalateMain(f, pushback ? 'pushback' : 'breakage')
    return { judge: false, outcome }
  }

  // 4. A follow-up inherits the previous turn's tier.
  if (f.previousTier && isFollowUp(f.text)) {
    const o = resolveMain(f, f.previousTier)
    return { judge: false, outcome: { ...o, skipped: 'follow-up', followUp: true } }
  }

  // 5. Every verdict leads to the same model: the judge can't change anything.
  const all = TIERS.map(t => resolveMain(f, t))
  const first = all[0]?.decision.model
  if (first !== undefined && all.every(o => o.decision.model === first)) {
    const o = all[1] ?? all[0]!
    return { judge: false, outcome: { ...o, skipped: 'converged' } }
  }

  return { judge: true }
}
