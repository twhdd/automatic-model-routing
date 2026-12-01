// Free signals for main-session routing (spec §5.3, §5.3a, §5.4): follow-ups,
// pushback and tool breakage. Pure; word lists favour precision over recall.

const norm = (t: string) => t.toLowerCase().replace(/[‘’]/g, "'").trim()
const words = (t: string) => norm(t).split(/[^\p{L}\p{N}']+/u).filter(Boolean)

/** Word-set Jaccard on lowercased words, 0..1. */
export function similarity(a: string, b: string): number {
  const A = new Set(words(a)), B = new Set(words(b))
  if (A.size === 0 || B.size === 0) return 0
  let both = 0
  for (const w of A) if (B.has(w)) both++
  return both / (A.size + B.size - both)
}

// Pushback at the start of the message.
const PUSHBACK_START = [
  // A bare "no"/"nope" only counts when it stands alone or turns on the previous answer
  // ("no, ...", "no that...", "no it still..."); "no tests cover X" is a new request.
  /^(no|nope)(?=\s*([,.!;:]|$)|\s+(that|that'?s|thats|it|it'?s|this|you|you'?re|still|not|wrong|incorrect|i|i'?m|same|again|didn'?t|doesn'?t)\b)/,
  /^(wrong|incorrect)\b/,
  /^(that'?s|that is|thats|this is|this isn'?t|that isn'?t) (not|wrong|incorrect)\b/,
  /^try (it )?again\b/,
  /^(still|it'?s still) (broken|failing|wrong|not working)\b/,
]
// Pushback anywhere in a short message.
const PUSHBACK_ANY = [
  /\b(that|it|this|the fix) (didn'?t|did not|doesn'?t|does not|still doesn'?t) work\b/,
  /\bstill (broken|failing|not working)\b/,
  /\byou misunderstood\b/,
  /\bnot what i (asked|meant|wanted)\b/,
]
const SHORT = 20
const REPEAT_MIN_WORDS = 4
const REPEAT = 0.8

export function isPushback(text: string, previous?: string): boolean {
  const t = norm(text)
  if (!t) return false
  if (PUSHBACK_START.some(re => re.test(t))) return true
  const n = words(t).length
  if (n <= SHORT && PUSHBACK_ANY.some(re => re.test(t))) return true
  return previous !== undefined && n >= REPEAT_MIN_WORDS && similarity(t, previous) >= REPEAT
}

// An approval, continuation or choice at the start of the message.
const FOLLOW_UP = new RegExp('^(' + [
  'yes', 'yeah', 'yep', 'yup', 'sure', 'ok', 'okay', 'alright', 'all right',
  'go ahead', 'go for it', 'do it', 'do that', 'proceed', 'continue', 'carry on', 'keep going', 'go on',
  'sounds good', 'looks good', 'lgtm', 'perfect', 'great', 'thanks', 'thank you', 'approved?', 'ship it',
  'option \\d+', '(the )?(first|second|third|fourth|last|other) one', '(number |#)?\\d+(?=\\s*[.!]?\\s*$)',
  'now (do )?(the )?(other|next|rest|remaining)', 'next', 'same for', 'and (the )?(other|next|rest)',
// A phrase ends at the end, a space, a comma etc., or a full stop that ends a
// sentence (so "next.js" is not "next").
].join('|') + ")(?=$|[\\s,!:;']|\\.(\\s|$))")
const MAX_WORDS = 12
const MAX_REST = 6

/** ≤ 12 words and an approval/continuation/choice with little else after it; never pushback. */
export function isFollowUp(text: string): boolean {
  const t = norm(text)
  const n = words(t).length
  if (n === 0 || n > MAX_WORDS || isPushback(t)) return false
  const m = FOLLOW_UP.exec(t)
  if (!m) return false
  return words(t.slice(m[0].length)).length <= MAX_REST
}

const TEST_FAILURE = [
  /\b[1-9]\d*\s+(tests?\s+)?(failed|failures?)\b/i,
  /^\s*[1-9]\d* (fail|failing)\s*$/m, // bun / mocha summary lines, not "fix 2 failing tests"
  /^\s*FAIL(ED)?\s+\S/m,
  /\bAssertionError\b/,
  /(?<!\b(no|0)\s+)\btests? failed\b/i,
]

/** Test-runner failure phrasing only; a bare "error" is not enough. */
export function isTestFailure(toolText: string): boolean {
  return TEST_FAILURE.some(re => re.test(toolText))
}

export interface ToolOutcome { tool: string; isError: boolean; text: string; interrupted: boolean; denied: boolean }
export interface BreakageState { lastErrorTool?: string }

const COUNTED = new Set(['Edit', 'Write', 'NotebookEdit', 'Bash', 'PowerShell'])
const SHELLS = new Set(['Bash', 'PowerShell'])

/** Breakage = a shell test failure, or the same editing/command tool erroring twice in a row.
 *  Interrupts, denials and uncounted (read-only) tools leave the state unchanged. */
export function breakage(state: BreakageState, o: ToolOutcome): { state: BreakageState; broke: boolean } {
  if (o.interrupted || o.denied || !COUNTED.has(o.tool)) return { state, broke: false }
  if (SHELLS.has(o.tool) && isTestFailure(o.text)) return { state: {}, broke: true }
  if (!o.isError) return { state: {}, broke: false }
  if (state.lastErrorTool === o.tool) return { state: {}, broke: true }
  return { state: { lastErrorTool: o.tool }, broke: false }
}
