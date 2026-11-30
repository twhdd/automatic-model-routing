// Configuration: defaults, validation and model-identifier checks.
// Pure module: no engine calls, so it is unit-testable.

import { DEFAULT_PRICES, parsePriceWeights, type PriceTable } from './cost'

export type Tier = 'simple' | 'moderate' | 'complex'
export type LogLevel = 'off' | 'info' | 'debug'
export type FallbackMode = 'default' | 'passthrough'
export type NotifyMode = 'status' | 'toast' | 'silent'

export interface RouterConfig {
  enabled: boolean
  routeSubagents: boolean
  /**
   * Agent types (`agent.spawn`'s `subagentType`) whose model the router may
   * choose; `*` means every eligible type. Types outside it keep the model
   * their definition or the parent gives them.
   */
  routeAgentTypes: readonly string[]
  routeMainLoop: boolean
  models: Record<Tier, string>
  /**
   * Whether the tier models rise in capability (simple ≤ moderate ≤ complex).
   * The parent-model cap relies on that order and is skipped when it fails.
   */
  tierOrderConsistent: boolean
  defaultModel: string
  thresholds: { moderate: number; complex: number }
  useModelClassifier: boolean
  logLevel: LogLevel
  fallback: FallbackMode
  /** How main-session model switches are shown (spec §5.6). */
  notify: NotifyMode
  /** Main session: move down a tier only when the cache cost pays off (§5.2). */
  costAwareSwitching: boolean
  /** Turns ahead the cost check looks (1–10). */
  switchHorizon: number
  /** Prompt-cache lifetime assumed by the cost check, minutes (1–1440). */
  cacheTtlMinutes: number
  /** Clean turns before caution relaxes (1–50). */
  cautionCleanTurns: number
  prices: PriceTable
}

export const DEFAULT_CONFIG: RouterConfig = {
  enabled: true,
  routeSubagents: true,
  routeAgentTypes: ['general-purpose'],
  routeMainLoop: false,
  models: { simple: 'haiku', moderate: 'sonnet', complex: 'opus' },
  tierOrderConsistent: true,
  defaultModel: 'sonnet',
  thresholds: { moderate: 1, complex: 4 },
  useModelClassifier: true,
  logLevel: 'info',
  fallback: 'default',
  notify: 'status',
  costAwareSwitching: true,
  switchHorizon: 3,
  cacheTtlMinutes: 60,
  cautionCleanTurns: 5,
  prices: DEFAULT_PRICES,
}

/** The aliases this Claude Code build's types declare for model selection. */
export const KNOWN_ALIASES = ['haiku', 'sonnet', 'opus', 'fable'] as const

/**
 * Relative capability rank of a model, used only to refuse downgrades.
 * Unknown ids return undefined: the router never treats them as "lower".
 */
export function modelRank(model: string): number | undefined {
  const m = model.toLowerCase()
  if (m === 'haiku' || m.includes('haiku')) return 1
  if (m === 'sonnet' || m.includes('sonnet')) return 2
  if (m === 'opus' || m.includes('opus')) return 3
  if (m === 'fable' || m.includes('fable')) return 4
  return undefined
}

// An alias, or a full id: `claude-sonnet-5-5`, `claude-opus-5-5[1m]`,
// Bedrock `us.anthropic.claude-…:0`, Vertex `claude-…@20260101`.
const MODEL_ID = /^[a-z0-9][a-z0-9._:@-]{1,99}(\[[a-z0-9]{1,8}\])?$/i

/**
 * Whether a name can be a Claude model: a known alias, or an id that names
 * Claude. Rejects shell syntax and other vendors' or made-up names
 * (`gpt-4`, `foo-bar`) before they reach a request. The engine still
 * resolves and allowlist-checks what passes.
 */
export function isWellFormedModel(model: unknown): model is string {
  if (typeof model !== 'string') return false
  const m = model.trim()
  if (!MODEL_ID.test(m)) return false
  // A full id names Claude and carries a version (`claude-…-5-5`); a bare
  // `claude` or `claude-foo` is not a model.
  return (KNOWN_ALIASES as readonly string[]).includes(m.toLowerCase()) || (/claude/i.test(m) && /\d/.test(m))
}

/**
 * Whether a model may be used: well formed, and on the `availableModels`
 * allowlist when the settings define one (matched by alias or by id).
 */
export function isAllowedModel(model: string, allowlist?: readonly string[]): boolean {
  if (!isWellFormedModel(model)) return false
  if (!allowlist || allowlist.length === 0) return true
  const m = model.trim().toLowerCase()
  return allowlist.some(a => {
    const x = a.toLowerCase()
    return x === m || m.includes(x) || x.includes(m)
  })
}

export interface ParsedConfig {
  config: RouterConfig
  warnings: string[]
}

function bool(v: unknown, d: boolean, key: string, w: string[]): boolean {
  if (v === undefined) return d
  if (typeof v === 'boolean') return v
  w.push(`${key}: expected true/false, using ${d}`)
  return d
}

function num(v: unknown, d: number, key: string, w: string[]): number {
  if (v === undefined) return d
  const n = typeof v === 'number' ? v : Number(v)
  if (Number.isFinite(n) && n >= -20 && n <= 50) return n
  w.push(`${key}: expected a number between -20 and 50, using ${d}`)
  return d
}

function intIn(v: unknown, d: number, min: number, max: number, key: string, w: string[]): number {
  if (v === undefined) return d
  const n = typeof v === 'number' ? v : Number(v)
  if (Number.isInteger(n) && n >= min && n <= max) return n
  w.push(`${key}: expected a whole number from ${min} to ${max}, using ${d}`)
  return d
}

function prices(v: unknown, d: PriceTable, key: string, w: string[]): PriceTable {
  if (v === undefined || v === '') return d
  const p = parsePriceWeights(v)
  if (p) return p
  w.push(`${key}: expected price JSON ({prices, cacheWrite, cacheRead}), using the built-in prices`)
  return d
}

function oneOf<T extends string>(v: unknown, allowed: readonly T[], d: T, key: string, w: string[]): T {
  if (v === undefined) return d
  if (typeof v === 'string' && (allowed as readonly string[]).includes(v)) return v as T
  w.push(`${key}: expected one of ${allowed.join(', ')}, using ${d}`)
  return d
}

function model(v: unknown, d: string, key: string, w: string[]): string {
  if (v === undefined || v === '') return d
  if (isWellFormedModel(v)) return v.trim()
  w.push(`${key}: "${String(v).slice(0, 40)}" is not a valid model name, using ${d}`)
  return d
}

// An agent type as `subagentType` spells it (`general-purpose`, `Explore`,
// `plugin:agent`), or `*`.
const AGENT_TYPE = /^(\*|[A-Za-z0-9][\w.:-]{0,127})$/

function agentTypes(v: unknown, d: readonly string[], key: string, w: string[]): readonly string[] {
  if (v === undefined) return d
  // A list, or one comma-separated string (as a hand-edited setting may hold it).
  const raw = Array.isArray(v) ? v : typeof v === 'string' ? v.split(',') : undefined
  if (!raw) {
    w.push(`${key}: expected a list of agent types, using ${d.join(', ')}`)
    return d
  }
  const list: string[] = []
  for (const x of raw) {
    const s = typeof x === 'string' ? x.trim() : ''
    if (s === '' && typeof x === 'string') continue
    if (AGENT_TYPE.test(s)) {
      if (!list.includes(s)) list.push(s)
    } else {
      w.push(`${key}: "${String(x).slice(0, 40)}" is not an agent type name; ignored`)
    }
  }
  return list
}

/**
 * Whether the tier models rise in capability. Unknown ids (no family name)
 * can't be compared and don't count against the order.
 */
export function tierOrderConsistent(models: Record<Tier, string>): boolean {
  const ranks = [models.simple, models.moderate, models.complex].map(modelRank)
  for (let i = 1; i < ranks.length; i++) {
    const a = ranks[i - 1]
    const b = ranks[i]
    if (a !== undefined && b !== undefined && a > b) return false
  }
  return true
}

/** Builds a validated config from the plugin's userConfig options. Never throws. */
export function parseConfig(options: Readonly<Record<string, unknown>> = {}): ParsedConfig {
  const w: string[] = []
  const d = DEFAULT_CONFIG
  const thresholds = {
    moderate: num(options.moderateThreshold, d.thresholds.moderate, 'moderateThreshold', w),
    complex: num(options.complexThreshold, d.thresholds.complex, 'complexThreshold', w),
  }
  if (thresholds.complex <= thresholds.moderate) {
    w.push('complexThreshold must be above moderateThreshold; using the defaults')
    thresholds.moderate = d.thresholds.moderate
    thresholds.complex = d.thresholds.complex
  }
  const models = {
    simple: model(options.simpleModel, d.models.simple, 'simpleModel', w),
    moderate: model(options.moderateModel, d.models.moderate, 'moderateModel', w),
    complex: model(options.complexModel, d.models.complex, 'complexModel', w),
  }
  const ordered = tierOrderConsistent(models)
  if (!ordered) {
    w.push('simpleModel / moderateModel / complexModel are not in rising capability order; the parent-model cap is off')
  }
  const config: RouterConfig = {
    enabled: bool(options.enabled, d.enabled, 'enabled', w),
    routeSubagents: bool(options.routeSubagents, d.routeSubagents, 'routeSubagents', w),
    routeAgentTypes: agentTypes(options.routeAgentTypes, d.routeAgentTypes, 'routeAgentTypes', w),
    routeMainLoop: bool(options.routeMainLoop, d.routeMainLoop, 'routeMainLoop', w),
    models,
    tierOrderConsistent: ordered,
    defaultModel: model(options.defaultModel, d.defaultModel, 'defaultModel', w),
    thresholds,
    useModelClassifier: bool(options.useModelClassifier, d.useModelClassifier, 'useModelClassifier', w),
    logLevel: oneOf(options.logLevel, ['off', 'info', 'debug'] as const, d.logLevel, 'logLevel', w),
    fallback: oneOf(options.fallback, ['default', 'passthrough'] as const, d.fallback, 'fallback', w),
    notify: oneOf(options.notify, ['status', 'toast', 'silent'] as const, d.notify, 'notify', w),
    costAwareSwitching: bool(options.costAwareSwitching, d.costAwareSwitching, 'costAwareSwitching', w),
    switchHorizon: intIn(options.switchHorizon, d.switchHorizon, 1, 10, 'switchHorizon', w),
    cacheTtlMinutes: intIn(options.cacheTtlMinutes, d.cacheTtlMinutes, 1, 1440, 'cacheTtlMinutes', w),
    cautionCleanTurns: intIn(options.cautionCleanTurns, d.cautionCleanTurns, 1, 50, 'cautionCleanTurns', w),
    prices: prices(options.priceWeights, d.prices, 'priceWeights', w),
  }
  return { config, warnings: w }
}

/** Reads `availableModels` from merged settings, if it is a list of strings. */
export function readAllowlist(settings: unknown): string[] | undefined {
  if (!settings || typeof settings !== 'object') return undefined
  const v = (settings as Record<string, unknown>).availableModels
  if (!Array.isArray(v)) return undefined
  const list = v.filter((x): x is string => typeof x === 'string' && x.length > 0)
  return list.length > 0 ? list : undefined
}
