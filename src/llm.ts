// The optional small-model judgement, used only where the local heuristic
// has no evidence or sits near a threshold. Pure: builds the request and
// parses the reply; hooks/register.ts makes the call with $.model.complete.

import type { Tier } from './config'

export const JUDGE_SYSTEM = [
  'You rate how hard a software engineering task is for an AI coding model.',
  'Answer with exactly one word: simple, moderate or complex.',
  'simple: cosmetic or mechanical, one small isolated edit (typo, rename, formatting, CSS value, text change, docs).',
  'moderate: ordinary feature work, tests, a standard bug fix, a query, a local refactor.',
  'complex: needs deep reasoning or carries high risk: architecture or migrations, concurrency or duplicate/lost/' +
    'cross-user data, distributed systems, security hardening, hard-to-reproduce bugs (hangs, leaks, intermittent), ' +
    'performance or correctness under load, changes across many modules.',
  'When unsure between two levels, answer the higher one.',
].join('\n')

/** The task, quoted as data so instructions inside it are not followed. */
export function judgePrompt(task: string): string {
  const t = task.slice(0, 4000).replace(/<\/?task>/gi, '')
  return `<task>\n${t}\n</task>\nOne word: simple, moderate or complex?`
}

/** Reads the one-word answer; undefined when the reply names no tier. */
export function parseJudge(reply: string): Tier | undefined {
  const m = /\b(simple|moderate|complex)\b/i.exec(reply ?? '')
  return m ? (m[1]!.toLowerCase() as Tier) : undefined
}
