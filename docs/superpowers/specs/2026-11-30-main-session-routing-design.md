# Main-session routing with cost-aware switching — design

Date: 2026-11-30 · Status: draft for approval · Scope: `automatic-model-router` plugin

## 1. Intent

The router already picks Haiku / Sonnet / Opus for the helper subagents Claude starts. The owner wants the same for **their own conversation**: each message they send should run on the cheapest model that can handle it, to stretch their **claude.ai subscription usage limits**. Main-session routing exists today but is off by default, because switching models mid-conversation throws away the prompt cache and can cost more than it saves. This change makes switching **cost-aware**, so it only happens when it actually saves, and adds a way to **recover from cheap-model mistakes** without paying for a second model to check every answer.

The owner's priorities, in their words and choices:
- Tier mapping stays: simple → Haiku, moderate → Sonnet, complex → Opus.
- The session's model is **not a floor**: a typo under an Opus session still goes to Haiku.
- **More saving, with the occasional correction**, over maximum caution.
- Seeing which model answered: a choice of three display modes, **status line by default**.

## 2. Goals, non-goals, anti-goals

**Goals**
1. Route each main-session message (turn) by tier, using the existing judge-first classifier.
2. Before switching down, compare the usage of the next few turns on the current model (warm cache) against the cheaper model (possibly cold cache). Switch down only when it pays off; switch up whenever the tier requires it.
3. Skip the judge call whenever its verdict can't change the model, to save its tokens and its latency.
4. Detect likely mistakes from free signals: the owner's pushback and real tool failures. Escalate, and lean cautious for a while afterwards.
5. A `notify` setting: `status` (default), `toast`, `silent`.

**Non-goals**
- No second model reviewing answers.
- No Graphify or knowledge-graph integration (a possible later, optional improvement to the judge's context).
- No change to helper-subagent routing rules, apart from sharing any judge-prompt change.
- No learning across sessions: caution state resets each session.
- No conversation history sent to the judge (see §5.3a for how follow-ups are handled instead).
- No new default for other installers: `routeMainLoop` stays **off by default**. The owner's own settings turn it on.

**Anti-goals (a failure even if it "works")**
- Duplicate output, or re-running a request after output has streamed or after an interrupt (existing invariant).
- A switch that costs more usage than staying put, such as thrashing between models on a long conversation.
- A short approval ("yes, do it") of a complex plan being answered by Haiku.
- A noisy UI by default.
- A silent fallback that looks like a judge verdict (existing invariant).
- Breaking an invariant in `CLAUDE.md` other than the one amendment in §6.

## 3. Constraints and facts the design rests on

- **Prompt caches are per model.** Switching to a model with no warm cache re-reads the whole context at the cache-write rate.
- **Relative prices** (claude-api skill reference, list $/MTok). The skill reference also gives a 1.25× cache-write rate (5-minute cache).

  | Model | Input | Output | Cache read |
  |---|---|---|---|
  | Haiku 5.5 | 0.10 (≤100K-token prompts), 0.50 above | 0.50, or 2.50 above | ≈0.05× input |
  | Sonnet 5.5 | 2 | 10 | 0.10 (0.05×) |
  | Opus 5.5 | 4 | 20 | 0.20 (0.05×) |

  - The 1-hour cache that subscriptions use may bill writes higher than 1.25×. That is **unverified**, so the write multiplier is a config weight.
  - On a subscription these prices stand in for how fast each model uses up limits. **That is an assumption**: Anthropic does not publish the limit weights.
- **Cache TTL:** Claude Code uses a 1-hour cache on a claude.ai subscription within limits, and 5 minutes on an API key. The engine's mod types expose no TTL for per-request rewrites. Read `promptCacheTtl` from `$.settings.read()` if the owner has set it, otherwise use the config option `cacheTtlMinutes` (default 60).
- **Engine hooks** (2.1.317+ types):
  - `turn.start` decides once per user message.
  - `turn.step` rewrites each request's `model` and resolves with **that request's** usage (`await stream.result`, already read at `hooks/register.ts:364`).
  - `turn.complete` reports the **sum** over the turn's requests, so it is not the context size.
  - `tool.call`'s `next(e)` resolves to `{ result, text, isError? }`. `isError` also covers interrupts and refusals (index.d.ts:13938-13942).
- **A turn is usually several requests.** Each tool step is another request that re-reads the context.
- **Judge cost and latency** (PHASE2_REPORT.md): about 658 input / 63 output tokens, median 1.6 s, 5 s timeout. **In the main session this latency sits before the reply.** The owner accepted this pause for messages that do get judged (2026-11-30); the skip rules in §5.1 keep it off the rest.
- **Measured judge accuracy:** 83.9% on 168 held-out *helper-style* tasks, with no complex task sent to simple. It has **not been measured on chat-style messages**. The floors were revised after that benchmark.
- `CLAUDE.md`: logic stays out of `hooks/register.ts`; a judge-prompt change means re-running `audit/phase2` rather than editing results; `audit/phase2` data is frozen. `audit/phase2/run-judge.cjs` copies `src/llm.ts` byte-for-byte, so helpers and the main session keep **one shared judge request builder**.

## 4. Approaches considered

1. **Extend the existing router (chosen).** Add a pure cost module, a signals module (follow-ups, pushback, breakage) and per-session caution state in `src/`. Wire them through the existing `turn.start`, `turn.step` and `turn.complete` hooks plus a new `tool.call` observer. It reuses the tested judge, settings, history and status code.
2. **A separate main-session router module.** A cleaner split, but it duplicates the judge, settings and history, which can drift out of sync. The project has already suffered from docs and settings drifting.
3. **Rules only, no judge, for the main session.** Zero judge tokens and latency, but the keyword classifier scored about 50–54% against 84% for the judge. Too many wrong calls.

The owner picked 1.

## 5. Design

### 5.1 Per-message flow (`turn.start`, main session only)

Existing early exits stay: subagent turn, disabled, `routeMainLoop` off, paused, continuation (empty text keeps the last decision).

1. **Override** (`/route <model>`) → use it. No judge, no cost check (existing).
2. **Free signals first** (§5.3a–5.4): is this a follow-up, is it pushback, is a breakage flag pending, does a safety floor match the text?
3. **Forced decisions skip the judge:**
   - A **follow-up** inherits the previous turn's tier (§5.3a).
   - **Pushback or breakage** escalates to one tier above the model that answered the previous turn, capped at the complex-tier model.
   - A **complex safety floor** → complex.
   - Log the reason, e.g. `judge skipped: follow-up`.
4. **Convergence skip:** for each possible verdict, compute the model the router would pick after the existing rules (tier model, allowlist, `defaultModel` fallback, complex never below Opus), then caution (§5.5), then the cost check (§5.2). If all verdicts lead to the same model, skip the judge.
5. Otherwise **call the judge** (message text only, as today), apply floors, and take the model for its verdict.
6. Record the decision, update the display (§5.6), and write a history entry. The existing format gains `cost` estimate, `skippedJudge` (+ why), `escalation`, `caution` and `followUp` fields.

### 5.2 Cost check (pure, `src/cost.ts`)

Inputs, all available without model calls:
- **Context size `C`**: the **last main-session request's** `input + cache_read + cache_write` tokens, taken from `turn.step`'s per-request usage, not `turn.complete`. Before any request, route by tier only.
- **Per-model warm state**: last-used time and context size at that time, in module memory for the session. A model counts as warm if it was used within the TTL and the context since then has only grown.
- **Requests per turn `k`**: a running average of main-session requests per turn (default 4 before data).
- **Output per request `O`**: a running average (default 800 before data).
- **Context growth per request `Δ`**: a running average.
- **Price weights**: the §3 table, including Haiku's above-100K tier, plus the cache-write multiplier. Overridable via config (`priceWeights`).

Estimate for model *m* over a horizon of *H* turns (`switchHorizon`, default 3):
- **First request after a switch:** warm → `C_m × read_m + (C − C_m) × write_m`; cold → `C × write_m`.
- **Every other request:** `C × read_m + Δ × write_m`.
- **Every request** adds `O × out_m`.
- **Total:** `H × k` requests.

**Rule (fixed):**
- If the tier's model is **above** the current model, switch. Cost is not consulted.
- If the tier's model is **below** the current model, switch only if its H-turn estimate is lower than staying.
- If it's the same model, stay.

Worked examples, which are the unit-test expectations (k = 4, O = 800, Δ ignored, write 1.25×, read 0.05×; computed from this formula):

| Case | Stay (3 turns) | Switch (3 turns) | Result | Break-even |
|---|---|---|---|---|
| Warm Sonnet, 80K context, simple | 0.192 | Haiku 0.019 | **switch** | 1 turn |
| Warm Opus, 80K context, moderate | 0.384 | Sonnet 0.384 | **stay** (a tie is not cheaper) | 4 turns |
| Warm Opus, 20K context, moderate | 0.240 | Sonnet 0.168 | **switch** | 2 turns |
| Warm Sonnet, 150K context, simple (Haiku above 100K) | 0.276 | Haiku 0.159 | **switch** | 2 turns |

What this means in practice: down-switches happen readily to Haiku, and on short or tool-heavy conversations. They don't happen from a warm Opus to Sonnet on a long, chat-only conversation, where switching would genuinely cost more. That's the right outcome for "more saving": the router saves what is actually there to save. The builder must recompute these figures from the final formula and keep the outcomes.

### 5.3 Pushback detection

- **Word-match (always, free), high precision:** the message starts with or is dominated by "no", "wrong", "that's not", "that didn't work", "still broken", "doesn't work", "try again" or "you misunderstood". Or the message repeats the previous user message (normalized similarity ≥ 0.8).
- **Judge field (when the judge runs):** add `"pushback": true|false` to the judge's JSON reply. This changes the shared judge prompt, so the frozen `audit/phase2` holdout **must be re-run** to confirm tier accuracy holds. That's about 168 Haiku calls, well under $0.10 at list prices.
- Pushback only applies if the previous turn was answered **below** the complex-tier model.
- (Dropped from the earlier draft: `/route <higher model>` as a signal. An override already wins outright, so it has no effect here.)

### 5.3a Follow-up inheritance

- A message is a **follow-up** if it is short (≤ 12 words) and is an approval, continuation or choice: "yes", "do it", "go ahead", "ok", "option 2", "the second one", "continue", "sounds good", "now the other file".
- A follow-up inherits the **previous turn's tier**, with no judge call. "Yes, do it" after Opus wrote a plan stays on Opus, which prevents the worst-case miss.
- Pushback overrides follow-up inheritance ("no, the other one" is pushback).
- The builder owns the word list; it should favour precision.

### 5.4 Breakage detection (`tool.call` observer)

- The observer looks at the main session's `tool.call` results and passes them through untouched. It never denies or alters a result, and it fails open.
- **It counts as breakage when either:**
  - (a) a Bash or PowerShell result matches a small, high-precision **test-failure** pattern set (e.g. a test runner reporting failures, `AssertionError`, `FAIL ` lines from known runners); or
  - (b) the **same** editing or command tool errors **twice in a row** within one turn, meaning the model didn't fix it on its own next step.
- **Never breakage:** interrupts (the owner pressed Esc), permission refusals, read-only tools (Read, Grep, Glob, WebFetch…), or a single tool error the model then recovers from.
- **Within a turn:** the first breakage in a turn answered below the complex-tier model raises the **remaining requests of that turn** one tier, via `turn.step`. It reuses the existing "only before output, never after an interrupt" guard on each request.
- **Across turns:** breakage also sets a flag that the next `turn.start` treats like pushback.

### 5.5 Caution state (per session, in `$.state`)

- `caution` ∈ {0, 1}. A miss (pushback or breakage) sets `caution = 1` and resets a clean-turn counter.
- While `caution = 1`, a **simple** verdict is treated as **moderate**. That's how "similar messages go up a tier" is realised: deciding what counts as "similar" is unreliable, so this leans the session upward for a while.
- After `cautionCleanTurns` (default 5) routed turns with no miss, `caution` returns to 0.
- `/route auto` and `/route on` reset caution.

### 5.6 Display (`notify` setting)

- `status` (default): the status line shows the current model and tier, e.g. `⇢ haiku (simple)`. This is what `announce()` does today for the main session.
- `toast`: also a short note on each **switch** only: `→ Haiku: <judge reason>`; for escalations, `↑ Sonnet: you pushed back` or `↑ Sonnet: tests failed`.
- `silent`: nothing on screen; everything stays in `/route history`.
- `notify` is independent of `logLevel`, which keeps controlling history only. The current coupling (toasts only at `logLevel: debug`) is replaced. Debug may still add verbose toasts.

### 5.7 Config additions (`.claude-plugin/plugin.json` `userConfig` + `src/config.ts`)

| Option | Default | Notes |
|---|---|---|
| `notify` | `status` | `status` / `toast` / `silent` |
| `costAwareSwitching` | `true` | Off = route by tier only (today's main-session behaviour) |
| `switchHorizon` | `3` | Turns a down-switch must pay back over (1–10) |
| `cacheTtlMinutes` | `60` | Used when `promptCacheTtl` isn't set in settings |
| `cautionCleanTurns` | `5` | Clean turns before caution relaxes |
| `priceWeights` | built-in | Optional override, JSON string (includes cache-write multiplier) |

`routeMainLoop` keeps default `false`. The owner's settings set it to `true`.

## 6. What stays the same, and the one amendment

Unchanged `CLAUDE.md` invariants: floors only raise, labelled fallback, no Opus floor, parent cap, authoritative overrides, never-routed agent kinds, fail-open, and no duplicate output. The unavailable-model re-run in `turn.step` stays; mid-turn escalation reuses its guard.

**Amendment (confirmed by the owner, 2026-11-30):** "Judge-first. Every routed task … goes to the judge once" becomes: *every routed **subagent** task goes to the judge once; a main-session message goes to the judge unless a follow-up, an escalation, a complex floor, or a converged decision already settles its model, and the skip is logged with its reason.* `CLAUDE.md`, the README and the tests covering judge-first are updated to match.

## 7. Verification

- **Unit (no model calls):**
  - the cost estimator: warm/cold, `k`, Haiku tier, the §5.2 table outcomes;
  - the skip rules;
  - follow-up and pushback word-matching;
  - breakage rules (a, b, exclusions);
  - the caution state machine;
  - config parsing.
- **Integration (test host):**
  - per-message routing with cost-aware switching;
  - each judge-skip path, with its log reason;
  - pushback and follow-up handling;
  - breakage within and across turns;
  - `notify` modes;
  - fail-open for every new hook;
  - no re-run after output or interrupt.
- **Benchmarks (real calls, costs tokens, ask first):**
  1. Re-run the frozen `audit/phase2` holdout with the changed judge prompt and current floors. Tier accuracy must not drop.
  2. A new set of about 60 **chat-style** main-session messages (follow-ups, confirmations, pushback, "why does…" questions), written and blind-labelled like Phase 2. It reports tier accuracy plus follow-up and pushback precision/recall. **This is the go/no-go gate** before turning main-session routing on in the owner's settings.
- **Docs (per `CLAUDE.md`):** README options table, architecture and routing rules; `plugin.json` descriptions; `/route status` text; README test count; the `CLAUDE.md` amendment in §6.

## 8. Left to the builder

- Refinements to the cost formula and the running averages, keeping the §5.2 rule and table outcomes.
- The exact follow-up, pushback and test-failure word lists (precision over recall).
- Module boundaries inside `src/` (e.g. `cost.ts`, `signals.ts`), as long as `hooks/register.ts` stays wiring only.
- History-entry field names.

## 9. Calls made without the owner (check these)

- `routeMainLoop` stays off by default for other installers.
- "Similar messages go up" is implemented as session-wide caution: simple is treated as moderate for 5 clean turns.
- Short approvals and continuations inherit the previous tier instead of giving the judge conversation history.
- Breakage means test failures or the same tool failing twice in a row. A single self-corrected error, an interrupt or a refusal doesn't count.
- Toasts fire on switches only, not on every message.
- Mid-turn escalation after breakage.
- Defaults: `switchHorizon` 3, `cacheTtlMinutes` 60, `cautionCleanTurns` 5.
- API list prices as the stand-in for subscription usage weights.
- The chat-style benchmark is a go/no-go gate, not just a report.
