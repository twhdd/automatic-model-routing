// Per-session caution after a cheap-model miss (spec §5.5). Pure; the state
// itself lives in $.state so it survives hot reloads.

import type { Tier } from './config'

export interface Caution { level: 0 | 1; cleanTurns: number }

export const NO_CAUTION: Caution = { level: 0, cleanTurns: 0 }

/** A miss (pushback or breakage): lean up and restart the clean-turn count. */
export function onMiss(_c: Caution): Caution {
  return { level: 1, cleanTurns: 0 }
}

/** A routed turn with no miss; caution ends after `relaxAfter` of them. */
export function onCleanTurn(c: Caution, relaxAfter: number): Caution {
  if (c.level === 0) return c
  const cleanTurns = c.cleanTurns + 1
  return cleanTurns >= relaxAfter ? NO_CAUTION : { level: 1, cleanTurns }
}

/** While cautious, a simple verdict is treated as moderate. */
export function applyCaution(t: Tier, c: Caution): Tier {
  return c.level === 1 && t === 'simple' ? 'moderate' : t
}
