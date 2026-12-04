// Routing history: redaction, entry shape and formatting. Pure module;
// hooks/register.ts persists entries through `$.store`.

import type { DecisionSource } from './router'
import type { Tier } from './config'

export interface RouteLogEntry {
  /** ISO timestamp. */
  at: string
  scope: 'main' | 'subagent'
  /** Task description, redacted and shortened. */
  task: string
  tier?: Tier
  score?: number
  model?: string
  source: DecisionSource
  reason: string
  /** The turn or agent id the outcome is matched by. */
  ref?: string
  outcome?: {
    reason: string
    /** The model the API reports as having answered. */
    answeredBy?: string
    /** Uncached input tokens, as the API counts them. */
    inputTokens?: number
    outputTokens?: number
    cacheReadTokens?: number
    cacheCreationTokens?: number
    /** Set when the routed model failed and the request ran unchanged. */
    fallback?: string
  }
  /**
   * The small-model judgement, when one was asked for, and what it cost.
   * `fallback` is set when it gave no usable verdict (timeout, failure,
   * malformed reply) and the keyword tier was used instead.
   */
  judge?: { label?: string; why?: string; floor?: string; model: string; inputTokens?: number; outputTokens?: number; latencyMs?: number; error?: string; fallback?: boolean }
  /** Main session: why the judge was not asked (follow-up, pushback, floor, …). */
  skippedJudge?: string
  /** Main session: the turn was escalated after a miss. */
  escalation?: string
  /** Main session: a first pushback reran on the same model instead of moving up. */
  retry?: boolean
  /** Main session: caution level when the decision was made. */
  caution?: number
  followUp?: boolean
  /** Main session: the cost check's note, when it kept the warm model. */
  cost?: string
}

export const HISTORY_KEY = 'history-v1'

/** 32-bit FNV-1a, hex: a short stable id for a project path. */
export function projectId(path: string): string {
  let h = 0x811c9dc5
  const p = path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase()
  for (let i = 0; i < p.length; i++) {
    h ^= p.charCodeAt(i)
    h = Math.imul(h, 0x01000193) >>> 0
  }
  return h.toString(16).padStart(8, '0')
}

/** History is kept per project: the store is shared by every project. */
export function historyKey(project: string | undefined): string {
  return project ? `${HISTORY_KEY}:${projectId(project)}` : HISTORY_KEY
}
export const HISTORY_LIMIT = 200

const SECRET_PATTERNS: RegExp[] = [
  /\bsk-[a-z0-9_-]{12,}/gi, // Anthropic / OpenAI style keys
  /\bgh[pousr]_[a-z0-9]{20,}/gi, // GitHub tokens
  /\bxox[abpr]-[a-z0-9-]{10,}/gi, // Slack tokens
  /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key ids
  /\beyJ[a-z0-9_-]{10,}\.[a-z0-9_-]{10,}\.[a-z0-9_-]{5,}/gi, // JWTs
  /\b(bearer|basic)\s+[a-z0-9._~+/=-]{12,}/gi,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /\b(password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key)\s*[:=]\s*\S+/gi,
  /\b[a-f0-9]{40,}\b/gi, // long hex strings
  /\b[A-Za-z0-9+/]{48,}={0,2}/g, // long base64 blobs
  /\b[\w.+-]+@[\w-]+\.[\w.-]+\b/g, // email addresses
]

/** Removes likely secrets and personal data, collapses whitespace, caps length. */
export function redact(text: string, max = 140): string {
  let t = String(text ?? '')
  for (const re of SECRET_PATTERNS) t = t.replace(re, '[redacted]')
  t = t.replace(/```[\s\S]*?```/g, '[code]').replace(/\s+/g, ' ').trim()
  return t.length > max ? `${t.slice(0, max - 1)}…` : t
}

/** Appends an entry, keeping the newest HISTORY_LIMIT. */
export function appendEntry(history: unknown, entry: RouteLogEntry): RouteLogEntry[] {
  const list = Array.isArray(history) ? (history as RouteLogEntry[]) : []
  return [...list, entry].slice(-HISTORY_LIMIT)
}

/** Attaches an outcome to the newest entry with this ref. */
export function attachOutcome(history: unknown, ref: string, outcome: RouteLogEntry['outcome']): RouteLogEntry[] {
  const list = Array.isArray(history) ? [...(history as RouteLogEntry[])] : []
  for (let i = list.length - 1; i >= 0; i--) {
    const entry = list[i]
    if (entry && entry.ref === ref && !entry.outcome) {
      list[i] = { ...entry, outcome }
      break
    }
  }
  return list
}

export function formatEntry(e: RouteLogEntry): string {
  const time = e.at.replace('T', ' ').slice(0, 19)
  const model = e.model ?? '(unchanged)'
  const tier = e.tier ?? '-'
  const o = e.outcome
  const out = o
    ? ` → ${o.reason}${o.answeredBy ? ` by ${o.answeredBy}` : ''}${
        o.inputTokens !== undefined
          ? `, tokens: ${o.inputTokens} in + ${o.cacheReadTokens ?? 0} cache-read + ${o.cacheCreationTokens ?? 0} cache-write, ${o.outputTokens ?? 0} out`
          : ''
      }${o.fallback ? ` [${o.fallback}]` : ''}`
    : ''
  const j = e.judge
  const verdict = j?.label
    ? `${j.label}${j.why ? ` (${j.why})` : ''}${j.floor ? `, raised to safety floor ${j.floor}` : ''}`
    : `${j?.fallback ? 'FALLBACK to keywords: ' : ''}${j?.error ?? 'no label'}`
  const judge = j ? `\n    judge ${j.model}: ${verdict}${j.inputTokens !== undefined ? ` (${j.inputTokens} in / ${j.outputTokens ?? 0} out tokens${j.latencyMs !== undefined ? `, ${j.latencyMs} ms` : ''})` : ''}` : ''
  const notes = [
    e.skippedJudge ? `judge skipped: ${e.skippedJudge}` : '',
    e.escalation ? `${e.retry ? 'retried' : 'escalated'}: ${e.escalation}` : '',
    e.followUp ? 'follow-up' : '',
    e.caution ? `caution ${e.caution}` : '',
    e.cost ?? '',
  ].filter(Boolean)
  const main = notes.length ? `\n    ${notes.join(' · ')}` : ''
  return `${time}  ${e.scope.padEnd(8)} ${tier.padEnd(8)} ${model.padEnd(10)} [${e.source}] ${e.task}\n    ${e.reason}${out}${judge}${main}`
}

export function formatHistory(history: unknown, count: number): string {
  const list = Array.isArray(history) ? (history as RouteLogEntry[]) : []
  if (list.length === 0) return 'No routing decisions recorded yet.'
  const shown = list.slice(-count)
  const tally: Record<string, number> = {}
  for (const e of list) {
    const k = e.model ?? '(unchanged)'
    tally[k] = (tally[k] ?? 0) + 1
  }
  const summary = Object.entries(tally).map(([m, n]) => `${m}: ${n}`).join(', ')
  return [
    `Routing history (${shown.length} of ${list.length}; by model: ${summary})`,
    'Token counts are as the engine reports them (the turn total for that agent); no dollar cost is estimated.',
    '',
    ...shown.map(formatEntry),
  ].join('\n')
}
