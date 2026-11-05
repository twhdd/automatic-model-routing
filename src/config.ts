// Configuration: defaults, validation and model-identifier checks.
// Pure module: no engine calls, so it is unit-testable.

export type Tier = 'simple' | 'moderate' | 'complex'
export type LogLevel = 'off' | 'info' | 'debug'
export type FallbackMode = 'default' | 'passthrough'

export interface RouterConfig {
  enabled: boolean
  routeSubagents: boolean
  routeMainLoop: boolean
  models: Record<Tier, string>
  defaultModel: string
  thresholds: { moderate: number; complex: number }
  useModelClassifier: boolean
  logLevel: LogLevel
  fallback: FallbackMode
}

export const DEFAULT_CONFIG: RouterConfig = {
  enabled: true,
  routeSubagents: true,
  routeMainLoop: false,
  models: { simple: 'haiku', moderate: 'sonnet', complex: 'opus' },
  defaultModel: 'sonnet',
  thresholds: { moderate: 1, complex: 4 },
  useModelClassifier: true,
  logLevel: 'info',
  fallback: 'default',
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
  const config: RouterConfig = {
    enabled: bool(options.enabled, d.enabled, 'enabled', w),
    routeSubagents: bool(options.routeSubagents, d.routeSubagents, 'routeSubagents', w),
    routeMainLoop: bool(options.routeMainLoop, d.routeMainLoop, 'routeMainLoop', w),
    models: {
      simple: model(options.simpleModel, d.models.simple, 'simpleModel', w),
      moderate: model(options.moderateModel, d.models.moderate, 'moderateModel', w),
      complex: model(options.complexModel, d.models.complex, 'complexModel', w),
    },
    defaultModel: model(options.defaultModel, d.defaultModel, 'defaultModel', w),
    thresholds,
    useModelClassifier: bool(options.useModelClassifier, d.useModelClassifier, 'useModelClassifier', w),
    logLevel: oneOf(options.logLevel, ['off', 'info', 'debug'] as const, d.logLevel, 'logLevel', w),
    fallback: oneOf(options.fallback, ['default', 'passthrough'] as const, d.fallback, 'fallback', w),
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
