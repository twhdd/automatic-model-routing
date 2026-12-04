// The small-model judge. Judge-first: it classifies every eligible task (the
// model is not already decided), and its tier stands, up or down, except where
// a keyword safety floor (classifier.ts) requires more. Pure: builds the
// request and parses the reply; hooks/register.ts makes the call with
// $.model.complete, and the audit benchmark sends the very same request.

import type { Tier } from './config'

export const JUDGE_SYSTEM = [
  'You choose which Claude model a coding agent should use for one task: the cheapest one that will very likely get it right on the first attempt.',
  'simple = Haiku: work that follows a clear procedure with little judgement, where a mistake is obvious and cheap. Finding, listing, counting or reading something and reporting it; running a command and reporting the result; edits whose content is already specified (a typo, rename, constant, config value, import, version, doc text), even across several files.',
  'moderate = Sonnet: ordinary engineering judgement in a bounded area. Implementing a contained feature or endpoint; writing tests; fixing a bug whose cause can be found from the evidence; a local refactor; explaining how one component works; reviewing a bounded change; comparing options.',
  'complex = Opus: deep or open-ended reasoning, or a subtle mistake would be costly. Architecture and system design; concurrency, races, duplicate or lost data; consistency across services; security flaws, auth logic or a security review; migrating or repairing production data; intermittent, unreproducible or slowly worsening bugs; changes across a whole codebase; auditing a whole system.',
  'Judge the work, not the wording. Length and detail do not make a task harder, and a short request can be hard. Alarming words inside a mechanical edit (a typo in an auth error message) do not make it risky. Reading without editing is still moderate or complex when it needs real analysis.',
  'If the task asks for a specific model (Haiku, Sonnet or Opus) or for the cheapest or strongest model, choose that tier.',
  'pushback = true only when the task says the previous answer was wrong, did not work, or repeats a request that was not met.',
  'Reply with JSON only, no other text: {"tier":"simple|moderate|complex","reason":"at most 12 words","pushback":false}',
].join('\n')

/** Judge call settings. Measured in audit/phase2 (see PHASE2_REPORT.md). */
export const JUDGE_MAX_TOKENS = 80
export const JUDGE_EFFORT = 'low' as const
export const JUDGE_TIMEOUT_MS = 5000
/** Main session only: 9c had 7 of 50 calls time out at 5 s (p90 5.0 s). A late verdict beats a keyword fallback. */
export const MAIN_JUDGE_TIMEOUT_MS = 8000

export interface JudgeContext {
  /** The Agent call's subagent type, when the task is a subagent's. */
  subagentType?: string
  /** Main session: your previous message, so a short reply ("yes, do that")
   *  is judged as the work it continues. Never set for subagents. */
  previous?: string
  /** The request is a main-session message: it gets the longer timeout. */
  main?: boolean
}

const PREVIOUS_MAX = 1000
/** Phase 2 stripping, kept as is so subagent prompts stay byte-identical. */
const stripTaskTags = (s: string): string => s.replace(/<\/?task>/gi, '')
const TAG = /<\s*\/?\s*(task|previous)\b[^>]*>/gi
/** Repeats until stable, so removing a tag can't leave a new one behind (`<ta<task>sk>`). */
function stripTags(s: string): string {
  let cur = s
  for (let next = cur.replace(TAG, ''); next !== cur; next = cur.replace(TAG, '')) cur = next
  return cur
}

/** The task, quoted as data so instructions inside it are not followed.
 *  Without `previous` the prompt is byte-identical to the Phase 2 one. */
export function judgePrompt(task: string, ctx: JudgeContext = {}): string {
  const who = ctx.subagentType ? `Agent type: ${ctx.subagentType.slice(0, 60)}\n` : ''
  const prev = stripTags((ctx.previous ?? '').slice(0, PREVIOUS_MAX)).trim()
  if (!prev) return `${who}<task>\n${stripTaskTags(task.slice(0, 4000))}\n</task>\nClassify the work. JSON only.`
  const t = stripTags(task.slice(0, 4000))
  return `${who}<previous>\n${prev}\n</previous>\n<task>\n${t}\n</task>\n`
    + 'The previous message is context only: classify the work the task asks for now. A short reply that approves or continues the previous request is that work. '
    + 'A small tweak to finished work (rename, adjust a value, change wording) or a short question about whether it is safe or correct is usually simple or moderate. '
    + 'pushback is true only when the task rejects the previous answer; a new issue, a new request, or a negative word inside a request is not pushback. JSON only.'
}

/** The whole request, so the hook and the benchmark send the same thing. */
export function judgeRequest(task: string, model: string, ctx: JudgeContext = {}) {
  return {
    model,
    system: JUDGE_SYSTEM,
    prompt: judgePrompt(task, ctx),
    maxTokens: JUDGE_MAX_TOKENS,
    effort: JUDGE_EFFORT,
    timeoutMs: ctx.main ? MAIN_JUDGE_TIMEOUT_MS : JUDGE_TIMEOUT_MS,
  }
}

/**
 * Why a judge call gave no answer, for the log. `aborted` is the engine's
 * word both for our own timeout and for the person cancelling; only the
 * caller's signal tells them apart. A cancelled spawn is never routed or
 * logged (hooks/register.ts), so this only names what is recorded.
 */
export function judgeError(reason: string, cancelled: boolean, timeoutMs: number): string {
  if (reason === 'aborted') return cancelled ? 'cancelled' : `timed out (${timeoutMs} ms)`
  return `no answer (${reason})`
}

export interface JudgeVerdict {
  tier: Tier
  reason: string
  /** The task says the previous answer was wrong (main session, spec §5.3). */
  pushback: boolean
}

/**
 * Reads the judge's JSON reply. Strict: one JSON object whose `tier` is one
 * of the three tiers (a code fence around it is tolerated). Anything else is
 * malformed and returns undefined, so the caller falls back to keywords.
 */
export function parseJudge(reply: string): JudgeVerdict | undefined {
  const s = (reply ?? '').trim()
  const a = s.indexOf('{')
  const b = s.lastIndexOf('}')
  if (a < 0 || b <= a) return undefined
  const outside = (s.slice(0, a) + s.slice(b + 1)).replace(/```(json)?/gi, '').trim()
  if (outside) return undefined
  let v: unknown
  try {
    v = JSON.parse(s.slice(a, b + 1))
  } catch {
    return undefined
  }
  if (!v || typeof v !== 'object') return undefined
  const tier = (v as { tier?: unknown }).tier
  if (tier !== 'simple' && tier !== 'moderate' && tier !== 'complex') return undefined
  const reason = (v as { reason?: unknown }).reason
  const pushback = (v as { pushback?: unknown }).pushback === true
  return { tier, reason: typeof reason === 'string' ? reason.replace(/\s+/g, ' ').slice(0, 120) : '', pushback }
}
