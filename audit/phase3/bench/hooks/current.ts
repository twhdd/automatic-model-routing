// GENERATED from src/llm.ts (compiled) - the shipped judge, verbatim
export const CUR_SYSTEM = "You rate how hard a software engineering task is for an AI coding model.\nAnswer with exactly one word: simple, moderate or complex.\nsimple: cosmetic or mechanical, one small isolated edit (typo, rename, formatting, CSS value, text change, docs).\nmoderate: ordinary feature work, tests, a standard bug fix, a query, a local refactor.\ncomplex: needs deep reasoning or carries high risk: architecture or migrations, concurrency or duplicate/lost/cross-user data, distributed systems, security hardening, hard-to-reproduce bugs (hangs, leaks, intermittent), performance or correctness under load, changes across many modules.\nWhen unsure between two levels, answer the higher one."
export function curPrompt(task: string): string {
  const t = task.slice(0, 4000).replace(/<\/?task>/gi, '')
  return `<task>\n${t}\n</task>\nOne word: simple, moderate or complex?`
}
