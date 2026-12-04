// Task-complexity classifier: a local, deterministic scorer (no model call).
// It weighs risk, scope, uncertainty, reasoning demand and simple-task markers,
// plus structural signals (length, files named, code size, steps), so a single
// keyword never decides alone. Uncertain results are pushed to the safer tier.

import type { Tier } from './config'

export interface Classification {
  tier: Tier
  /** The tier before an ambiguous score was raised for safety. */
  baseTier: Tier
  score: number
  /** Distance from the nearest threshold; small means uncertain. */
  margin: number
  /** True when the score sat near a threshold (the tier was raised for safety). */
  ambiguous: boolean
  /** True when no rule matched at all: the tier is only the safe default. */
  noEvidence: boolean
  /**
   * The highest tier that positive signals support. It leaves out the two
   * safety defaults that are not evidence ("no simple-task evidence →
   * moderate" and the near-threshold raise to moderate), so it can be lower
   * than `tier`. Used to decide whether a subagent may run above its parent.
   */
  evidenceTier: Tier
  signals: string[]
}

interface Rule {
  name: string
  weight: number
  re: RegExp
  /** A category; two or more distinct high-risk categories force COMPLEX. */
  risk?: 'security' | 'concurrency' | 'data' | 'architecture' | 'debugging' | 'algorithm' | 'scope'
}

// Weight 4 (= the default complex threshold) marks an intrinsically hard
// domain: one clear mention is enough for COMPLEX, however short the prompt.
// Weight 3 marks a risky area that needs a second signal (or the near-threshold
// safety raise) to reach COMPLEX.
const COMPLEX: Rule[] = [
  { name: 'architecture', weight: 4, risk: 'architecture', re: /\b(architect(ure|ing)?|system design|design (the|a|an) (system|service|platform|schema)|re-?architect|event[- ]driven|microservices?|split (the |a )?monolith|scalab(le|ility)|trade-?offs?)\b/i },
  { name: 'concurrency', weight: 4, risk: 'concurrency', re: /\b(race conditions?|deadlocks?|livelocks?|concurren(t|cy)|thread[- ]safe(ty)?|mutex(es)?|semaphores?|lock[- ]free|lock contention|atomic(ity|ally)?|parallel(ism)?|async ordering|at the same time|simultaneous(ly)?|under load)\b/i },
  { name: 'concurrency-pattern', weight: 3, risk: 'concurrency', re: /\btwo (users|workers|requests|processes|threads|jobs|clients|replicas|nodes)\b.{0,60}\b(same|both|twice|duplicate)\b|\b(same|duplicate) \w+ (twice|two times)\b|\bprocessed twice\b/i },
  { name: 'distributed', weight: 4, risk: 'concurrency', re: /\b(distributed (lock(s|ing)?|systems?|transactions?|cache)|leader election|consensus|raft|paxos|shard(s|ing)?|partition(ing)? (key|strategy|scheme)|replica(s|tion)?|exactly[- ]once|at[- ]least[- ]once|idempoten(t|cy)|eventual(ly)? consisten(t|cy)|split[- ]brain|clock skew|cache invalidation|two[- ]phase commit)\b/i },
  { name: 'security-critical', weight: 4, risk: 'security', re: /\b(auth(entication|orization)? bypass|bypass(es|ing)?|vulnerab\w*|(sql |command |code )?injection|xss|csrf|ssrf|rce|privilege escalation|path traversal|alg\s*=\s*none|security (boundar(y|ies)|model|review|audit))\b/i },
  { name: 'security', weight: 3, risk: 'security', re: /\b(security|auth(entication|orization|z|n)?|oauth|jwt|crypto\w*|encrypt\w*|secrets?|credentials?|passwords?|api[ _-]?keys?|access tokens?|sessions? tokens?|signing keys?|permissions?|sandbox\w*|privilege)\b/i },
  { name: 'data-integrity', weight: 4, risk: 'data', re: /\b(data loss|lost (writes|updates)|((data|transaction(al)?|eventual|strong|read|write|causal) )consisten(cy|t)|consistency (model|guarantee|issue|bug|problem)|inconsistent (data|state|reads|writes)|transaction (isolation|boundar(y|ies)|rollback)|isolation level|dirty reads?|phantom reads?|corrupt(ed|ion)?)\b/i },
  { name: 'data-risk', weight: 3, risk: 'data', re: /\b(migrat(e|es|ed|ing|ions?)|schema changes?|new schema|backfill|production (db|database|data)|prod (db|database|data)|rollback|transactions?)\b/i },
  { name: 'hard-debugging', weight: 4, risk: 'debugging', re: /\b(intermittent(ly)?|flaky|heisenbug|memory (leaks?|grows|growth)|leak(s|ing)?|oom(-killed)?|out of memory|root cause|only (fails )?(in|on) (prod|ci|production)|sometimes (fails|crashes|hangs)|segfault|non-?deterministic)\b/i },
  { name: 'algorithmic', weight: 2.5, risk: 'algorithm', re: /\b(algorithm\w*|big-?o|o\(n|time complexity|dynamic programming|graph (search|traversal)|optimi[sz]e (the )?(performance|algorithm|query plan)|proof|invariant)\b/i },
  { name: 'multi-module', weight: 3, risk: 'scope', re: /\b(across (the )?(whole |entire )?(codebase|repo(sitory)?|modules|services|packages|files)|multi[- ]module|entire (codebase|repo|app(lication)?)|whole (codebase|repo|app(lication)?)|every (module|service|package)|cross-cutting|monorepo-wide)\b/i },
]

const MODERATE: Rule[] = [
  { name: 'build-feature', weight: 1.5, re: /\b(implement|build|create|add|write)\b.{0,40}\b(component|endpoint|feature|page|screen|form|api|service|handler|module|class|function|hook|cli|command)\b/i },
  { name: 'integration', weight: 1.5, re: /\b(api|integrat\w*|endpoint|webhook|sdk|client library|third[- ]party|rest|graphql)\b/i },
  { name: 'tests', weight: 1.5, re: /\b(unit tests?|integration tests?|write tests?|test (suite|cases?|coverage)|e2e)\b/i },
  { name: 'bugfix', weight: 1.5, re: /\b(fix|debug|resolve|investigate)\b.{0,30}\b(bug|error|exception|crash|failing|failure|issue|regression)\b/i },
  { name: 'database', weight: 1.5, re: /\b(sql|query|queries|database|orm|index(es)?|join|tables?|schema)\b/i },
  { name: 'refactor', weight: 1.5, re: /\b(refactor\w*|restructur\w*|extract (a |the )?(function|method|class|module))\b/i },
]

const SIMPLE: Rule[] = [
  { name: 'typo', weight: -2.5, re: /\b(typos?|spelling|misspell\w*|grammar)\b/i },
  { name: 'rename', weight: -2, re: /\brenam(e|ing)\b/i },
  { name: 'formatting', weight: -2, re: /\b(format(ting)?|prettier|lint(ing)?|indent(ation)?|whitespace|trailing (comma|space)s?|sort (the )?imports)\b/i },
  { name: 'comment-docs', weight: -1.5, re: /\b((add|update|fix|improve|write) (a |the )?comments?|docstrings?|update (the )?(readme|docs|documentation|changelog)|fix (the )?wording|change (the )?(\w+ )?(text|label|title|wording|copy)|copy change)\b/i },
  { name: 'css-tweak', weight: -2, re: /\b(colou?r|margin|padding|font[- ]size|border[- ]radius|background|spacing)\b/i },
  { name: 'tiny-scope', weight: -1.5, re: /\b(one[- ]line|single line|small (change|tweak|edit)|quick (fix|change|tweak)|just (change|rename|update|replace)|bump (the )?version|(remove|delete) (the |a |all )?(unused|console\.log|print|dead code|commented[- ]out))\b/i },
  { name: 'repetitive', weight: -1, re: /\b(replace all|find and replace|search and replace|everywhere replace)\b/i },
]

const UNCERTAINTY = /\b(not sure|unclear|no idea|figure out|investigate|why (does|is|do|would)|mysterious|unexpected(ly)?|weird|sometimes)\b/i

// A cosmetic edit (text, comments, docs): risky words there name the place
// being edited, not the work. Fixing a typo in an auth message is not auth work.
const COSMETIC = /\b(typos?|spelling|misspell\w*|grammar|comments?|docstrings?|readme|docs|documentation|changelog|wording|copy change|error message text)\b/i
// ...unless the task also names an actual vulnerability.
const COSMETIC_OVERRIDE = /\b(bypass\w*|vulnerab\w*|injection|xss|csrf|ssrf)\b/i
// Moderate rules a cosmetic edit commonly trips by accident ("fix the typo in
// the error ...", "add a comment explaining this function").
const COSMETIC_SKIPS = new Set(['bugfix', 'build-feature'])
const FILE_REF = /(?:[\w.-]+\/)*[\w.-]+\.(?:tsx?|jsx?|mjs|cjs|py|go|rs|java|kt|swift|rb|php|cs|cpp|cc|c|h|hpp|sql|css|scss|html|vue|svelte|ya?ml|json|toml|md)\b/gi

export interface Thresholds {
  moderate: number
  complex: number
}

/** Classifies a task description. Pure and synchronous. */
export function classify(text: string, thresholds: Thresholds = { moderate: 1, complex: 4 }): Classification {
  const raw = (text ?? '').slice(0, 20_000)
  // Keywords are matched with file names masked out (`index.ts` is not a
  // database index); file names are still counted for scope below.
  const t = raw.replace(FILE_REF, ' FILE ')
  const signals: string[] = []
  let score = 0
  const risks = new Set<string>()
  let simpleHits = 0
  let complexHits = 0

  const cosmetic = COSMETIC.test(t) && !COSMETIC_OVERRIDE.test(t)
  if (cosmetic) signals.push('cosmetic edit: risk words halved, risk guards off')

  for (const r of COMPLEX) {
    if (!r.re.test(t)) continue
    const w = cosmetic ? r.weight / 2 : r.weight
    score += w
    signals.push(`+${w} ${r.name}`)
    if (!cosmetic) { complexHits++; if (r.risk) risks.add(r.risk) }
  }
  for (const r of MODERATE) {
    if (cosmetic && COSMETIC_SKIPS.has(r.name)) continue
    if (r.re.test(t)) { score += r.weight; signals.push(`+${r.weight} ${r.name}`) }
  }
  for (const r of SIMPLE) if (r.re.test(t)) { score += r.weight; simpleHits++; signals.push(`${r.weight} ${r.name}`) }

  // Structural signals: scope and size, independent of vocabulary.
  const words = t.split(/\s+/).filter(Boolean).length
  if (words > 400) { score += 2; signals.push('+2 long-task') } else if (words > 150) { score += 1; signals.push('+1 medium-length') }

  const files = new Set((raw.match(FILE_REF) ?? []).map(f => f.toLowerCase())).size
  if (files >= 6) { score += 4; signals.push(`+4 ${files}-files`); risks.add('scope') } else if (files >= 3) { score += 1.5; signals.push(`+1.5 ${files}-files`) }

  const codeLines = (raw.match(/```[\s\S]*?```/g) ?? []).reduce((n, b) => n + b.split('\n').length, 0)
  if (codeLines > 60) { score += 1.5; signals.push('+1.5 large-code-block') } else if (codeLines > 20) { score += 0.5; signals.push('+0.5 code-block') }

  const steps = (raw.match(/^\s*(\d+[.)]|[-*])\s+\S/gm) ?? []).length
  if (steps >= 6) { score += 1.5; signals.push(`+1.5 ${steps}-steps`) } else if (steps >= 3) { score += 0.5; signals.push(`+0.5 ${steps}-steps`) }

  if (UNCERTAINTY.test(t)) { score += 1; signals.push('+1 uncertainty') }

  score = Math.round(score * 10) / 10

  let tier: Tier = score >= thresholds.complex ? 'complex' : score >= thresholds.moderate ? 'moderate' : 'simple'

  // COMPLEX needs complex evidence: stacked moderate signals ("write
  // integration tests for the API") are still moderate work.
  if (tier === 'complex' && complexHits === 0 && !risks.has('scope') && words <= 150) {
    tier = 'moderate'
    signals.push('no complex signal → capped at moderate')
  }

  // Guards: risk can only raise the tier.
  if (risks.size >= 2 && tier !== 'complex') { tier = 'complex'; signals.push('risk: 2+ high-risk categories → complex') }
  if ((risks.has('security') || risks.has('concurrency') || risks.has('data')) && tier === 'simple') {
    tier = 'moderate'
    signals.push('risk: sensitive area → at least moderate')
  }
  // A complex signal is evidence for at least moderate.
  let evidenceTier: Tier = tier === 'simple' && complexHits > 0 ? 'moderate' : tier
  // SIMPLE needs positive evidence; with no signal at all, take the safer middle tier.
  // (A safety default, not evidence: evidenceTier stays simple.)
  if (tier === 'simple' && simpleHits === 0) { tier = 'moderate'; signals.push('no simple-task evidence → moderate') }
  if (tier === 'simple' && complexHits > 0) { tier = 'moderate'; signals.push('complex signal present → moderate') }

  const margin = Math.min(Math.abs(score - thresholds.moderate), Math.abs(score - thresholds.complex))
  let ambiguous = false
  const baseTier = tier
  // Near a threshold, below it: raise one tier for safety. Toward COMPLEX the
  // band is 1 point and needs a complex signal; toward MODERATE it is half a
  // point, so a clear simple task (net negative score) stays simple.
  if (tier === 'moderate' && score < thresholds.complex && thresholds.complex - score <= 1 && complexHits > 0) {
    tier = 'complex'; ambiguous = true; signals.push('near complex threshold → complex')
    evidenceTier = 'complex' // this raise requires a complex signal
  } else if (tier === 'simple' && thresholds.moderate - score < 0.5) {
    tier = 'moderate'; ambiguous = true; signals.push('near moderate threshold → moderate')
  }

  // No signal of any kind: the tier is a default, not a judgement.
  const noEvidence = complexHits === 0 && simpleHits === 0 && !cosmetic && signals.every(s => s.startsWith('no simple'))
  return { tier, baseTier, score, margin: Math.round(margin * 10) / 10, ambiguous, noEvidence, evidenceTier, signals }
}

// ------------------------------------------------------------ judge-first

/**
 * Safety floors: a few high-precision phrases that name clearly high-risk
 * work. With the judge in charge, these are the only keyword rules that still
 * bind: the judge may choose any tier at or above the floor, never below it.
 * Broad words ("auth", "parallel", "database") are not floors: they name a
 * place far more often than a risk, and the judge reads them in context.
 *
 * Two levels. A vulnerability class named in passing (a port that keeps "the
 * CSRF handling", a grep for injection-prone queries) is often ordinary work,
 * so it only keeps the task off the cheapest tier; moderate vs complex is the
 * judge's call. A severe failure mode, or an explicit security review, sets a
 * complex floor.
 */
const FLOORS: { name: string; tier: Tier; re: RegExp }[] = [
  { name: 'security-severe', tier: 'complex', re: /\b(auth(entication|orization)? bypass|privilege escalation|remote code execution|security (audit|review))\b/i },
  { name: 'vulnerability-class', tier: 'moderate', re: /\b((sql|command|code|template) injection|xss|csrf|ssrf|path traversal|vulnerabilit(y|ies))\b/i },
  { name: 'race', tier: 'complex', re: /\b(race conditions?|data races?|deadlocks?|livelocks?)\b/i },
  { name: 'data-loss', tier: 'complex', re: /\b(data loss|lost (writes|updates)|(data|database|index) corruption|corrupt(ed|s)? (data|records|rows|state)|double[- ](charg|spend|book)\w*)\b/i },
  { name: 'distributed', tier: 'complex', re: /\b(split[- ]brain|exactly[- ]once|distributed (locks?|transactions?)|leader election)\b/i },
]

export interface Floor {
  tier: Tier
  rules: string[]
}

/** The lowest tier the task may get, whatever the judge says. */
export function safetyFloor(text: string): Floor {
  const t = (text ?? '').slice(0, 20_000).replace(FILE_REF, ' FILE ')
  // A cosmetic edit names the place, not the work (a typo in a deadlock doc).
  if (COSMETIC.test(t) && !COSMETIC_OVERRIDE.test(t)) return { tier: 'simple', rules: [] }
  let tier: Tier = 'simple'
  const rules: string[] = []
  for (const f of FLOORS) {
    if (!f.re.test(t)) continue
    rules.push(f.name)
    tier = maxTier(tier, f.tier)
  }
  return { tier, rules }
}

/**
 * Judge-first: the judge's tier stands, up or down from the keyword tier,
 * raised only to the safety floor. The result is positive evidence for its
 * own tier (the parent cap reads `evidenceTier`).
 */
export function applyJudge(c: Classification, judged: Tier, floor: Floor, why = ''): Classification {
  const tier = maxTier(judged, floor.tier)
  const note = floor.tier !== 'simple' && tier !== judged ? `; floor ${floor.tier} (${floor.rules.join(', ')})` : ''
  return {
    ...c,
    tier,
    baseTier: tier,
    ambiguous: false,
    noEvidence: false,
    evidenceTier: tier,
    signals: [...c.signals, `judge: ${judged}${why ? ` (${why})` : ''}${note} → ${tier}`],
  }
}

const ORDER: Tier[] = ['simple', 'moderate', 'complex']

/** The higher of two tiers. */
export function maxTier(a: Tier, b: Tier): Tier {
  return ORDER.indexOf(a) >= ORDER.indexOf(b) ? a : b
}

export function isTier(v: unknown): v is Tier {
  return v === 'simple' || v === 'moderate' || v === 'complex'
}
