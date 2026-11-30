# Automatic Model Router — Independent Technical Audit

**Audited:** commit `7140de7` (v0.1.0), 2026-11-05. **Auditor:** Claude (Opus 5.5), in Claude Code 2.1.318 on Windows 11.
**Scope:** read-only. No source file, no installed copy, no global setting and nothing on GitHub was changed. New files are limited to the four reports and the `audit/` folder (dataset and scripts).

Every claim carries one of three tags:
- **FACT**: verified in this audit from source, the engine's type declarations, or a command executed here.
- **INFERENCE**: a conclusion the evidence supports but does not prove.
- **HYPOTHESIS**: an idea that needs a test before anyone acts on it.

Earlier results in `TESTING_REPORT.md` are cited as **PRIOR** and were not treated as proof.

## Executive summary

**How good is it?** The engineering is solid:
- clean pure/impure split and strict types;
- fail-open hooks and careful cancellation handling;
- no runtime dependencies or dangerous permissions;
- the test suite, type-check and validation all pass (re-run here).

**The routing decision itself is weak.** On a new, independently labelled 80-prompt holdout:
- The shipped hybrid (keyword classifier + gated Haiku judge) picks the right tier **65%** of the time, barely above keywords alone (63%).
- It reaches Haiku for only **21% of simple tasks**.
- With your Sonnet session, it would spend **about 124% of what running every subagent on Sonnet costs** (price-ratio estimate). That is more than having no router.

**Where it fails.**
- **"SIMPLE requires a keyword" combined with "the judge may only raise".** The judge correctly said *simple* on 19 tasks; every one of those verdicts was discarded. The installed copy's own live history shows the same thing.
- **A gate that runs the judge where the regex is unsure.** The regex's dangerous mistakes are confident ones. One probe sent a money-correctness bug to Haiku because it contained the word "typo".
- **A routing step that overwrites models pinned in agent definitions** and ignores the parent model, teammates and workflow agents (the engine provides all of this information).

**Is the architecture optimal? No.** The evidence points to inverting it:
- **The judge already does better on its own.** The shipped judge prompt alone scores 85% (p = 0.0015 vs the hybrid).
- **The alternative design scores 95% (p < 10⁻⁵).** It lets the judge decide, downgrades included, and keeps keywords as a safety floor. Its prompt shares the auditor's labelling rubric, so treat 95% as optimistic.
- **The judge's cost is negligible.** About $0.00003 per call, roughly 4,700× less than one avoided Sonnet-for-Haiku misroute.
- **Its latency tail is not negligible.** 6.7% of calls timed out at 15 s, which is fixable.

**Can it be cost-efficient?** Only if your real subagent mix is simple-heavy:
- Opus costs 2× Sonnet, so even perfect routing on a balanced mix saves about 3%.
- Its dependable value is putting Opus on the tasks that need it. Its *cost* value has to be measured on your real traffic, which the plugin does not yet report.
---

## 1. What was verified in this audit

| Check | Result | Tag |
|---|---|---|
| `claude plugin test .` | 82 pass, 0 fail (0.9 s) | FACT |
| `tsc -p .` | clean | FACT |
| `claude plugin validate .` | passes; 2 warnings (no marketplace description, no icon) | FACT |
| `npm audit` | 0 vulnerabilities; the only dependency is `typescript@5.8.3` (dev) | FACT |
| Installed copy vs repo | `~/.claude/plugins/cache/automatic-model-router-local/automatic-model-router/0.1.0` matches the commit (`gitCommitSha 7140de7`). The only difference is CRLF line endings in `tests/unit.test.ts` in the working tree; git normalizes them | FACT |
| Active config | `routeSubagents true, useModelClassifier true, routeMainLoop false, complexThreshold 4, fallback "default"`, rest default; session model `sonnet`; no `availableModels` | FACT |
| Engine API | `.claude-plugin/types/claude-code/index.d.ts` written by **2.1.318** (the hook comment says 2.1.317). Every event and `$` call the plugin uses exists with the shape it assumes | FACT |
| Live history of the installed copy | One real routed subagent: "Reply PONG test". The judge said **simple**, yet it ran on **Sonnet**, writing **38,817 cache-creation tokens** for a 5-token answer | FACT |

---

## 2. Architecture

### 2.1 How Claude Code loads and calls the plugin (FACT)

- `.claude-plugin/plugin.json` declares 12 `userConfig` options and a state type (`types/index.d.ts`). `hooks/hooks.json` names one module, `hooks/register.ts`. Claude Code compiles that module and calls `register(on, options)` once per load, passing the options from `pluginConfigs` in `~/.claude/settings.json`.
- `parseConfig(options)` (`src/config.ts:116`) builds the config once, in the `register` closure. It never throws; bad values become defaults plus a warning. A config change therefore needs a plugin reload or a new session.
- Six hooks are registered (the validator lists them): `session.start`, `command.run{route}`, `agent.spawn` (with a fail-open `.catch`), `turn.start`, `turn.step` (a streaming generator), and `turn.complete`.
- Per-session state (`override`, `paused`) is a host-kept atom (`sessionState`). Other state is **module memory**:
  - `turnModels`, `turnFallbacks`, `loggedRefs`, `routedModels` and `agentFallbacks`.
  - `runtime.allowlist`, `runtime.historyKey` and `runtime.lastMainModel`.
- History persists through `$.store` (on disk at `~/.claude/plugins/store/automatic-model-router_<marketplace>-<hash>.json`), keyed `history-v1:<FNV-1a of project root>`, capped at 200 entries.

### 2.2 Components

| File | Role | Pure? |
|---|---|---|
| `src/classifier.ts` | Regex scorer: 10 "complex" rules (weights 2.5–4, with risk categories), 6 "moderate" rules (+1.5), 7 "simple" rules (−1 to −2.5). Structural signals: word count, file names, code-block lines, list steps and uncertainty words. Then caps, guards, an ambiguity raise, and a `noEvidence` flag | yes |
| `src/llm.ts` | The judge's system prompt, the `<task>` wrapper (4,000-character cap) and a one-word reply parser | yes |
| `src/router.ts` | `route()`: disabled → override → explicit model → tier model → allowlist / fallback → complex-downgrade guard → no-op if the model is already in use | yes |
| `src/config.ts` | Defaults, validation, model-name syntax and allowlist matching | yes |
| `src/override.ts` | Parses `/route` arguments | yes |
| `src/logger.ts` | Redaction, history entries and formatting | yes |
| `hooks/register.ts` | All engine I/O: the hooks, the judge call, history writes, the no-response fallback | no |

The pure/impure split is clean, and it is why 82 tests can run in under a second.

### 2.3 Lifecycle of one subagent request (FACT, traced in code)

1. **Detection.** The main model calls the Agent tool. The engine raises `agent.spawn` with `AgentSpawnInput`: `prompt`, `description`, `subagentType`, `model?`, `parentModel`, `fork`, `resume?`, `workflow?`, `isTeammate?` and more.
2. **Skip conditions** (`register.ts:223`): routing disabled, `routeSubagents` off, a resumed run, or `subagentType === 'fork'`. Then the session atom is read; if paused, the request passes through.
3. **Classification** (`classifyTask`, `register.ts:45`): `classify(description + "\n" + prompt)`. The function is synchronous and fast (median 15 µs measured).
4. **Judge** (only if `useModelClassifier`, no override and no explicit `model`, **and** the keyword result is `ambiguous || noEvidence`):
   - The call is `$.model.complete({ model: <simple-tier model>, system: JUDGE_SYSTEM, prompt, maxTokens: 5, timeoutMs: 15000 }, { signal })`.
   - The result is `maxTier(baseTier, judgeLabel)`, so the judge can only raise the tier.
   - Errors and unreadable replies keep the keyword tier.
5. **Abort check:** if `next.signal.aborted`, the spawn is handed back untouched and nothing is logged.
6. **Routing** (`route()`, `src/router.ts:43`):
   1. A valid `/route <model>` override wins.
   2. An explicit Agent `model` is kept.
   3. Otherwise the tier's model is used, if the allowlist permits it.
   4. Otherwise `defaultModel` (`fallback: default`), or the engine's own choice (`passthrough`).
   5. A complex task is never placed below `models.complex` or below `currentModel`.
7. **Dispatch:** `next({ ...e, model })`. If that throws (and was not aborted), `next(e)` is called again unchanged. PRIOR evidence says the engine refuses a second `next`, so this path cannot actually re-run the spawn.
8. **Logging:** a history entry is appended through a promise queue (`queued`) that serializes read-modify-write on the store key.
9. **Execution guard** (`turn.step`, `register.ts:307`): every request of a subagent whose model `sameModel()`-matches any model the plugin has ever assigned is wrapped.
   - Leading `engine` chunks are held back.
   - If the request ends with `stopReason === null && usage === null`, nothing has streamed and the turn was not aborted, it is re-run **once** on `$.session.model()`.
   - That agent is then pinned to the fallback for its remaining steps (`agentFallbacks`).
10. **Outcome** (`turn.complete`): the end reason, the answering model and the token counts are attached to the history entry whose `ref` is the agent id.

The main session takes the same path through `turn.start` (decide once per turn) and `turn.step` (apply the decision to each request), but only when `routeMainLoop` is on. It is off in your configuration.

### 2.4 How specific behaviours work

| Topic | Mechanism | Assessment |
|---|---|---|
| Complexity score | Sum of rule weights. Rules on cosmetic tasks are halved; some moderate rules are skipped on cosmetic tasks. Then thresholds (1, 4), "complex needs a complex hit", "two risk categories → complex", "sensitive area → at least moderate", "no simple evidence → moderate", and a near-threshold raise | Logically consistent as written, but the "no simple evidence → moderate" default makes SIMPLE require a keyword hit (see §3.1) |
| Judge | Haiku, one word, about 300 input tokens, raise-only, gated by the keyword classifier's own uncertainty | The gate is the weak point (see §3.2) |
| Manual override | `/route <model>` in a session atom. It beats even an explicit Agent `model` | Works (FACT in tests; PRIOR real evidence) |
| Explicit model | The Agent tool's `model` parameter is kept | **Partial:** a model pinned in an *agent definition* is overwritten (§3.3) |
| Fallback | Config-level: invalid or disallowed tier model → `defaultModel`. Runtime: a no-response request is re-run on the session model | Works for the verified 404 shape. Also fires on any other no-response end (§3.4) |
| Cancellation | `next.signal` is threaded into the judge; abort checks run before any retry | Sound (PRIOR real evidence; code reviewed here) |
| Parallel subagents | Each spawn is judged independently; history writes are serialized | Sound in one process. Cross-process writes are not serialized (§3.4) |
| Usage and latency | Judge tokens and latency, and per-agent turn tokens including cache read/write, are logged | Good raw data. No aggregate view and no dollar estimate |
| Config | `userConfig` from user settings only, validated, warnings surfaced in `/route status` | Good. Tier ordering is not checked (§3.6) |

---

## 3. Code audit findings

### 3.1 Classification accuracy (keyword classifier)

- **SIMPLE needs a keyword (FACT).** `classifier.ts:145`: `tier === 'simple' && simpleHits === 0 → moderate`. A task with no listed simple keyword can never be simple, however trivial. This applies to "Reply with OK", "List the test files", "What version of React is this?", and "Find where X is defined". This is the root cause of historical finding #3, and it still applies (benchmark §4).
- **The vocabulary is cosmetic-edit oriented (INFERENCE).** The SIMPLE rules cover typos, renames, formatting, CSS, docs, one-liners and find/replace. They do not cover read-only work: search, list, count, read, summarise, report, run tests and report. That work is the most common kind of subagent task Claude Code delegates (Explore-style).
- **Keyword collisions (FACT, `audit/probe-collisions.cjs`, 19 of 21 targeted probes misrouted).** Weight-4 rules fire on everyday words: `parallel`, `atomic`, `at the same time` (concurrency); `scalable`, `trade-offs` (architecture); `leak`, `root cause` (hard debugging). The weight-3 rules: `migrate`, `transactions`, `rollback` (data risk) and `permissions`, `password` (security). The probes are constructed to isolate each regex, so they show that the collisions exist, not how often they happen. The benchmark measures frequency.
- **Simple rules can mask real risk (FACT).** "Fix the typo in the isolation level that lets two transfers overdraw the same account" → **simple** (score −0.5). The word *typo* switches on "cosmetic" mode, which halves the risk weights and turns the risk guards off. The task is never flagged ambiguous, so the judge is never asked. A money-correctness bug goes to Haiku. "Rename the email column in the production users table and migrate existing rows without downtime" → moderate.
- **Generic words subtract (FACT).** `format`, `background` and `color` push real work to simple: "Fix the bug where ISO timestamps … fail to parse in the date format helper" → simple.
- **Structure misfires on subagent briefs (FACT).** Six or more file names give +4 and the scope risk, which means complex. An orchestrator's brief that lists eight files for a mechanical import update goes to **Opus**. Briefs over 150 words get +1 regardless of content.
- **File-name masking has side effects (FACT).** `Next.js` and `Vue.js` count as files. "docs site" triggers cosmetic mode.
- **Scoring consistency.** The rule order is coherent, and every guard raises rather than lowers (except the cosmetic halving). The weights are hand-set and tuned to `tests/corpus.ts`; `regression.test.ts:18` asserts ≥95% on that same tuning corpus. That assertion is a self-consistency check, not evidence of accuracy (INFERENCE).

### 3.2 The Haiku judge

- **The gate selects the wrong cases (FACT and INFERENCE).** The judge runs only when the keyword classifier says it is unsure (`ambiguous || noEvidence`). The classifier's dangerous mistakes are *confident*: every collision above scores at or past a threshold, or uses `typo`, so the judge never sees them. Uncertainty from a regex sum is not calibrated.
- **It can only raise (FACT, `register.ts:71`).** `maxTier(c.baseTier, label)`. Combined with "SIMPLE needs a keyword", the judge's *simple* verdicts on no-evidence tasks are discarded. That is exactly what happened in the installed copy's only real routed subagent ("Reply PONG test" → judge simple → Sonnet).
- **The prompt biases upward (FACT).** "When unsure between two levels, answer the higher one." With raise-only combination, the bias compounds.
- **Context (FACT).** The judge sees `description + prompt` (4,000 characters), not `subagentType`, `parentModel`, or the fact that the text is an agent brief. Effort is not set, so Haiku 5.5's default (`medium`) applies; `maxTokens: 5` still produced answers in 240/240 calls (§4).
- **Cost and latency (FACT, measured in §4).** The prompt sits below the minimum cacheable prefix, so caching cannot help.

### 3.3 Routing decisions

- **P0: models pinned by agent definitions are overwritten (FACT from the engine's API contract).** `AgentSpawnInput.model` is documented as "undefined lets the agent's own model, then the parent's, decide", and a hook that sets `model` outranks the definition. The router sets `model` whenever the *Agent call* named none (`router.ts:57`), so it replaces:
  - a plugin's or user's agent defined with `model: opus` (a reviewer, a planner);
  - a cheap agent defined with `model: haiku`;
  - built-in agent types that carry their own model.

  The router never reads `subagentType`. The README's promise that explicit selections are respected holds only for the Agent call's own `model` parameter. *Impact depends on which agent types a session uses; not measured in a live session (INFERENCE).*
- **Teammates and workflow agents are routed (FACT).** No check on `isTeammate` or `workflow`. For a workflow agent whose prompt is "a fixed placeholder" (types, `AgentSpawnInput.prompt`), the router classifies the placeholder.
- **`parentModel` is ignored (FACT).** `agent.spawn` never passes `currentModel`, so:
  - the complex-downgrade guard against the parent does not apply to subagents;
  - the router sends tasks above the parent's model (a Haiku session gets Sonnet subagents: PRIOR T4 measured 5–13× the cost).

  The value is available as `e.parentModel`.
- **Tier economics are asymmetric (FACT, current prices).** Haiku 5.5 is $0.10 / $0.50 per MTok, Sonnet 5.5 $2 / $10, Opus 5.5 $4 / $20. Sonnet costs **20×** Haiku; Opus costs **2×** Sonnet. Almost all of the money is in the simple/moderate boundary. Over-routing moderate → complex is cheap; failing to reach simple is expensive. The current design is conservative toward *moderate*, which is the costly direction.
- **Manual overrides (FACT):** always respected when valid, including over an explicit Agent `model` (documented). Invalid overrides are refused at `/route` and ignored with a reason in `route()`.

### 3.4 Reliability

| Area | Finding | Tag |
|---|---|---|
| Empty responses / unavailable models | Handled in `turn.step` by the null-stopReason, null-usage shape verified on 2.1.318. It depends on an undocumented failure shape; a Claude Code change could silently disable it | FACT (code) + PRIOR (real) |
| Over-broad fallback trigger | *Any* no-response end of a routed request is re-run on the session model, not only an unknown model: usage limits (PRIOR noted) and other errors that end without a response. For a subagent the switch is then **permanent** for that agent (`agentFallbacks`). A complex task routed to Opus that hits one such failure finishes on Sonnet (toast shown) | FACT (code) |
| Guard scope | The `turn.step` guard wraps any subagent whose model matches *any* model the plugin ever assigned, including subagents the caller explicitly put on that model. They inherit the re-run-on-session-model behaviour, and their retry indicator is held back | FACT (code) |
| Spawn retry | `agent.spawn` retries `next(e)` after a throw. PRIOR says the engine refuses the second call, so this path is effectively dead. The `.catch` handler also calls `next(e)` without checking `next.called` (the API docs' pattern is `next.called ? next(e) : …`) | FACT (code), INFERENCE (effect) |
| Duplicate execution | No path found that runs a subagent twice. The streaming re-run happens only before any non-engine chunk | FACT (code) |
| Cancellation | Signal passed to the judge; abort checks before both retries | FACT (code), PRIOR (real) |
| Timeouts | Judge 15 s; a hung judge delays the spawn up to 15 s | FACT |
| Concurrent history | Serialized within one module instance. Two Claude Code processes in the same project write the same store key without coordination. Whether the store itself merges is not documented | HYPOTHESIS (lost entries across processes) |
| Module-global state | `runtime.historyKey`, `allowlist` and `lastMainModel` are per module, not per session. If one plugin instance ever serves several sessions (the desktop app runs many), the last-started session's project key would be used for all of them. The API docs do not say whether instances are per session | Unresolved question |
| Malformed config | Validated, with defaults and warnings | FACT |
| Unexpected payloads | Every hook fails open (passthrough) | FACT |

### 3.5 Performance and cost (structure; numbers in §4)

- Keyword classification: microseconds. The judge: about 1–2.5 s of added spawn latency and about $0.00003–0.00005 per call (§4). That is negligible beside a subagent's fixed context cost.
- The real cost driver is that each subagent writes its own context to cache. In the live entry: 38,817 cache-creation tokens. At 1-hour-TTL cache-write prices that is about $0.155 on Sonnet versus about $0.008 on Haiku (2× input price; INFERENCE from the published prices). One correct Haiku routing saves about **4,000×** what one judge call costs. Judge cost is irrelevant; misrouting is everything.
- Cache locality: subagents on the same model can read each other's cached prefix (PRIOR history shows about 25k cache reads on the second same-model subagent). Spreading a session's subagents over three models forfeits some of that reuse. Not quantified (HYPOTHESIS).

### 3.6 Maintainability and security

- **Types (FACT):** `strict` and `noUncheckedIndexedAccess`; tsc clean. A few `as` casts in the history readers.
- **Error handling (FACT):** fail-open everywhere. Judge errors are recorded in history. Store errors are swallowed silently (best-effort by design).
- **Config gaps (FACT):**
  - Tier models are not checked for order: `simpleModel: opus` with `complexModel: haiku` is accepted. The downgrade guard compares against `models.complex`, so an inverted config defeats it.
  - The judge model is always `models.simple`. Setting `simpleModel: sonnet` silently makes the judge Sonnet.
  - Allowlist matching is substring-based both ways (`x.includes(m)`). The allowlist entry `claude-opus-4-8` admits the alias `opus`, which resolves to Opus 5.5 → refused at request time → fallback path.
- **Logs (FACT):** task text is redacted (keys, tokens, JWTs, emails, long hex/base64) and capped at 140 characters, which is good. The judge receives up to 4,000 characters of the unredacted prompt, sent to the same provider and account. The store is a plaintext JSON file in the user profile.
- **Permissions (FACT, validator):** the plugin uses no shell, file or network access, only `$.model.complete`, `$.store`, `$.settings.read`, `$.session.*`, `$.ui.*` and `$.command.register`. Low attack surface.
- **Windows (FACT):** history keys normalize `\` and case. The only Windows issue found is a harness one (Git Bash rewrites `/route`), documented in `tests/real/README.md`.
- **Compatibility (FACT):** the types are marked "EARLY ACCESS: this surface may change between releases without notice". The no-response shape and the `agent.spawn` semantics are the two dependencies most likely to break.
- **Dependencies (FACT):** none at runtime.

---

## 4. Benchmark results (summary; full detail in `BENCHMARK_REPORT.md`)

- **Dataset.** 120 new prompts, labelled before any run (SHA-256 recorded): 40 dev, 80 holdout. Half are orchestrator-style briefs, which is what the router actually sees.
- **Judge calls.** Real, through `$.model.complete`, 240 calls, about $0.01 in total.

Holdout (n = 80):

| | Accuracy | Weighted error | Simple recall | Complex recall | Spend vs no router (all-Sonnet) |
|---|---|---|---|---|---|
| A keyword only | 63% | 0.525 | 21% | 71% | 114% |
| **C shipped hybrid** | **65%** | **0.356** | **21%** | 95% | **124%** |
| B shipped judge prompt alone | 85% | 0.175 | 79% | 95% | 101% |
| E alternative judge alone | 95% | 0.150 | 100% | 100% | 87% |

The headline findings:

1. **The shipped hybrid is no better than keywords at choosing the tier, and it spends more (FACT).** The judge fixes complex recall (71% → 95%), but simple recall stays at 21%. Of its 28 holdout misses, 22 are simple tasks sent to Sonnet.
2. **The combination rule is the problem, not the judge (FACT).** The *shipped* judge prompt alone beats the shipped hybrid: 85% vs 65%, McNemar p = 0.0015. This comparison does not depend on the auditor's alternative prompt. Keyword-first, raise-only discards the judge's correct *simple* verdicts: 19 of 19 such verdicts were discarded.
3. **A judge-first design with downgrades allowed is far better on this data (FACT, with a bias caveat).** E: 95% vs 65%, p = 8×10⁻⁶. Caveat: E's prompt encodes the auditor's labelling rubric. Its 4 errors are all moderate → simple under-routes of analysis briefs, the costly direction.
4. **The judge's self-reported confidence did not help (FACT).** The pre-registered dev choice (G: raise on low confidence) was worse than E on the holdout (p = 0.004).
5. **Judge latency tail (FACT).** 6.7% of calls hit the 15 s timeout; p90 4.7 s. Output tokens exceed `maxTokens` (thinking).
6. **Routing barely saves money on a balanced mix (INFERENCE).** Even perfect routing spends 96.7% of all-Sonnet on this dataset's mix, because Opus costs 2× Sonnet. Savings require a simple-heavy real mix. That mix is unmeasured.

### Historical findings re-checked

| # | Historical finding | Status now |
|---|---|---|
| 1 | Keyword classifier struggles on unseen and ambiguous prompts | **Still applies.** 63% holdout; 21% simple recall |
| 2 | Judge can only escalate | **Still applies** (`register.ts:71`), and it is the main cause of misrouting (19 discarded *simple* verdicts) |
| 3 | Very simple subagent tasks go to Sonnet | **Still applies.** 22/29 holdout simple tasks; also in the installed copy's live history |
| 4 | Routing through Haiku can raise cost | **Still applies, and is broader.** The parent model is ignored (B4). Even in a Sonnet session the shipped router spends ≈124% on this mix |
| 5 | Main-session routing degrades quality | Not re-tested (PRIOR, small sample). The design reasons stand: cache rewrites on each switch, Haiku on main-session prompts |
| 6 | Unavailable model → empty response, not an exception | Code handles the 2.1.318 shape. It relies on an undocumented shape (R1) and over-triggers (B6) |
| 7 | Cancellation, retry, parallel and concurrent history fixes | Code reviewed: sound within one process. Cross-process writes unverified (R3) |
| 8 | Windows and git marketplace install | Install verified as matching the commit. No Windows-specific defect found |
| 9 | 82 tests, tsc and validation pass | **Re-run: still pass.** But the accuracy test asserts on the tuning corpus (R5) |

---

## 5. Identified weaknesses (ranked)

1. **Architecture.** Keyword-first, raise-only. The weaker signal (regex) holds a veto over the stronger one (LLM). It runs the judge on the wrong half of tasks: the ones the regex knows it doesn't know, not the ones it gets confidently wrong.
2. **Simple tier unreachable without a keyword.** This removes almost all of the cost benefit.
3. **Agent-definition models overwritten.** A correctness bug against a stated guarantee.
4. **Parent model, agent type, teammate and workflow ignored.** The router acts without the context the engine hands it.
5. **Latency tail of the judge.** Timeouts plus unbounded thinking.
6. **No outcome feedback.** Usage is logged, but nothing evaluates routing quality or reports savings. The project cannot tell whether it is helping.
7. **Tests prove self-consistency, not accuracy.**

---

## 6. Recommendations

The full prioritized list, with dependencies and acceptance criteria, is in `IMPROVEMENT_ROADMAP.md`. In brief:

- **P0:**
  - Stop overwriting agent-definition models: route only allowlisted agent types, default `general-purpose`; skip teammates and workflow agents.
  - Use `parentModel` so the router never routes above the parent without positive evidence.
- **P1:**
  - Replace keyword-first/raise-only with **judge-first, downgrade allowed**, keeping keywords only as a high-precision safety floor and as the offline fallback.
  - Set judge `effort: 'low'` and a shorter timeout.
  - Revise the judge prompt: drop "answer the higher one", describe read-only work, add explicit-model requests, and guard analysis/audit briefs against Haiku.
- **P2:**
  - Narrow the no-response fallback.
  - Add `/route stats` with a measured spend estimate and judge agreement.
  - Replace the tuning-corpus assertion with a frozen holdout gate.
  - Validate tier ordering.
- **P3:**
  - Effort-based routing as an alternative lever.
  - Learn from logged outcomes.

**Do not implement:**
- More regex rules.
- A trained local ML classifier.
- Multi-judge ensembles.
- Re-enabling main-loop routing by default.
- Confidence-gated escalation based on the judge's self-reported confidence (measured: no help).
