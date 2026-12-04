# Automatic Model Router

A Claude Code mod (function-hooks plugin) that sends each task to the cheapest Claude model that can handle it:

| Tier | Typical tasks | Default model |
|---|---|---|
| **Simple** | typos, renames, formatting, CSS tweaks, small isolated edits, docs | `haiku` |
| **Moderate** | components, API integrations, tests, ordinary bug fixes, queries, refactors | `sonnet` |
| **Complex** | architecture, hard or intermittent debugging, concurrency, security, migrations, multi-module work | `opus` |

It routes **subagents** by default. It can also route **main-session requests**, which is opt-in. When unsure it picks the higher tier, and it never downgrades a complex task.

> **Measured (Phase 2, [PHASE2_REPORT.md](PHASE2_REPORT.md)).** Judge-first classification was measured on a 168-task held-out set, written by separate model authors and labeled by two blind reviewers (κ 0.89).
> - **Accuracy:** 84% exact, against 53% for the previous keyword+judge hybrid.
> - **Simple recall:** 79%. No complex task went to simple.
> - **Estimated spend:** 93% of running every subagent on Sonnet. The previous hybrid was 118%.
> - **The judge:** about $0.0001 and 1.6 s (median) per routed task.
>
> **Limits.** The task set is synthetic. Whether the cheaper models then *complete* the tasks wasn't measured: check `/route history` in real use.

Built and verified against Claude Code **2.1.317 / 2.1.318**. The Mods API is early access and may change between releases.

---

## Install

### For development (current session only, nothing installed)

```bash
claude --plugin-dir "C:\Users\moham\claude-mods\automatic-model-router"
```

The plugin loads only in that session. Edits to the folder hot-reload in an interactive session. To check it loaded, run `/route status`.

For a session the desktop app starts (where no flag can be given), add the folder to `CLAUDE_CODE_PLUGIN_DIRS` in the `env` block of `~/.claude/settings.json`.

### Permanent install (recommended: from a Git repository)

Claude Code **clones** a Git marketplace into its own folder. The install then keeps working when this development folder is moved or deleted (verified, Phase 3).

A local-folder marketplace is different: Claude Code reads it from the folder itself, and it stops loading if the folder moves (verified, Phase 2).

**1. Publish this folder as a Git repository.** Do this once, with GitHub or any Git host. `.gitignore` and `.gitattributes` (LF line endings) are already here.

```bash
git init -b main
```

```bash
git add -A
```

```bash
git commit -m "Automatic Model Router 0.1.0"
```

```bash
git remote add origin https://github.com/<you>/automatic-model-router.git
```

```bash
git push -u origin main
```

**2. Back up your user settings.** The install edits this file.

```bash
cp ~/.claude/settings.json ~/.claude/settings.json.before-router
```

**3. Add the marketplace and install.**

```bash
claude plugin marketplace add <you>/automatic-model-router
```

```bash
claude plugin install automatic-model-router@automatic-model-router-local
```

Then start a new session and run `/route status`.

**What the install changes.** Steps 3 and 4 were verified in an isolated `CLAUDE_CONFIG_DIR`. In `~/.claude/settings.json` it adds three entries, and changes nothing else:
- `enabledPlugins`: `"automatic-model-router@automatic-model-router-local": true`
- `extraKnownMarketplaces`: `"automatic-model-router-local"` with source `{ "source": "git", "url": … }`
- `pluginConfigs`: `"automatic-model-router@automatic-model-router-local"`, only if you pass `--config` or change an option

It also adds files under `~/.claude/plugins/`:
- `marketplaces/automatic-model-router-local/` (the clone)
- `cache/automatic-model-router-local/` (the installed version)
- the marketplace list (`known_marketplaces.json`)

**4. Options.** The defaults are the tested recommendation: subagent routing on, main-session routing off, judge on, complex threshold 4. Change an option from the `/plugin` menu, or at install time:

```bash
claude plugin install automatic-model-router@automatic-model-router-local --config routeMainLoop=false
```

**Carrying settings over from development.** While loading with `--plugin-dir`, options live under `pluginConfigs."automatic-model-router@inline"`. Once installed, they live under `pluginConfigs."automatic-model-router@automatic-model-router-local"`. Copy any options you set to the new key. Don't load the development folder with `--plugin-dir` in a session that also has the installed copy.

### Update

1. Bump `version` in `.claude-plugin/plugin.json`. The update check compares versions.
2. Commit and push.
3. Run these:

```bash
claude plugin marketplace update automatic-model-router-local
```

```bash
claude plugin update automatic-model-router@automatic-model-router-local
```

4. Restart Claude Code.

Options in `pluginConfigs` are kept across updates (verified: 0.1.0 → 0.1.1).

### Uninstall and rollback

**Uninstalling deletes the plugin's `pluginConfigs` entry.** Copy your options first if you plan to reinstall.

```bash
claude plugin uninstall automatic-model-router@automatic-model-router-local
```

```bash
claude plugin marketplace remove automatic-model-router-local
```

Both commands were verified. They leave `settings.json` with empty `enabledPlugins`, `extraKnownMarketplaces` and `pluginConfigs` objects for this plugin. One folder stays behind, `~/.claude/plugins/cache/automatic-model-router-local/`, which you can delete by hand.

For a full rollback of settings, restore the backup from step 2. Only do this if you changed no other settings since:

```bash
cp ~/.claude/settings.json.before-router ~/.claude/settings.json
```

---

## Usage

Once loaded it works on its own. The `/route` command controls it for the current session:

| Command | Effect |
|---|---|
| `/route status` | Mode, override, tiers, thresholds, main-session options (notify, cost-aware switching, caution), allowlist and any config problems |
| `/route opus` (or `haiku`, `sonnet`, a full id) | Manual override: always use that model (validated first) |
| `/route auto` | Clear the override and go back to automatic routing |
| `/route off` / `/route on` | Pause or resume routing for this session (`on` and `auto` also clear main-session caution) |
| `/route explain [--judge] <task>` | Show how a task would be routed and why, without running it. `--judge` also asks the small model (one Haiku call). |
| `/route history [n]` | Last *n* decisions **in this project** (default 15): tier, routed model, automatic or manual, reason, the model that actually answered, tokens, any fallback |
| `/route stats [model]` | Estimated spend from this project's stored history (up to the newest 200 decisions), by model plus the judge, compared with the same tokens all on *model* (default: the session model, which may itself be a routed one; name `opus` or similar to be sure). An estimate: list prices, no cache-lifetime effects, no 100k-token tier. |
| `/route clear-history` | Delete this project's stored history |

When main-session routing is on, the status line shows the current model and tier, e.g. `⇢ haiku (simple)`. The `notify` option changes this: `toast` also shows a short note whenever the model switches (`→ haiku: …`, `↑ sonnet: you pushed back`), and `silent` shows nothing (everything is still in `/route history`).

---

## Configuration

Every option appears as a row in the config menu. It can also be set in `~/.claude/settings.json` under `pluginConfigs` (see [config/router.example.json](config/router.example.json)). Use the key `automatic-model-router@inline` while loading with `--plugin-dir`, or `automatic-model-router@automatic-model-router-local` once installed. Project-level settings are **not** read for plugin options.

| Option | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch |
| `routeSubagents` | `true` | Choose the model for subagents started without an explicit model |
| `routeAgentTypes` | `["general-purpose"]` | Agent types (`subagent_type`) the router may route. Other types keep the model their definition pins, or the parent's. `"*"` routes every type; see the limitation below. Teammates, workflow agents, forks and resumed agents are never routed |
| `routeMainLoop` | `false` | Route each of your own messages by tier, with cost-aware switching (see [Main-session routing](#main-session-routing)) |
| `simpleModel` / `moderateModel` / `complexModel` | `haiku` / `sonnet` / `opus` | Alias or full model id per tier |
| `defaultModel` | `sonnet` | Fallback when a tier's model is invalid or not allowed |
| `moderateThreshold` / `complexThreshold` | `1` / `4` | Classifier score thresholds (complex must be above moderate) |
| `useModelClassifier` | `true` | **Judge-first.** The simple-tier model classifies every routed task: one call of about 700 input and 50 output tokens, about 1.7 s median, `effort: low`, 5 s timeout (8 s for main-session messages). Its tier stands, up or down, above the keyword safety floors. On failure, timeout or a malformed reply, the keyword classifier decides. `false`: keywords only. Measured in [PHASE2_REPORT.md](PHASE2_REPORT.md). |
| `logLevel` | `info` | `off`: nothing. `info`: status line and history. `debug`: also a toast per decision. |
| `fallback` | `default` | `default`: use `defaultModel`. `passthrough`: leave the engine's own choice. |
| `notify` | `status` | Main session. `status`: the status line shows the current model. `toast`: also a note on each switch. `silent`: nothing on screen, history only. Independent of `logLevel`. |
| `costAwareSwitching` | `true` | Main session. Move down a tier only when the estimated cost over the next few turns, prompt-cache re-read included, is lower. Moving up always happens. `false`: route by tier alone. |
| `switchHorizon` | `3` | Turns ahead the cost check counts (1–10). |
| `cacheTtlMinutes` | `60` | How long a model's prompt cache is assumed to stay warm (1–1440): 60 for claude.ai subscriptions, 5 for the API default. A `promptCacheTtl` setting (`5m`/`1h`) wins when present. |
| `cautionCleanTurns` | `5` | After a miss (pushback or breakage), simple messages go to the moderate model until this many clean turns pass (1–50). |
| `priceWeights` | built-in | Optional JSON price table in $/MTok, merged over the built-in prices, e.g. `{"prices":{"haiku":{"input":0.1,"output":0.5}},"cacheWrite":1.25,"cacheRead":0.05}`. |

Every value is validated. A bad value is replaced by its default and reported in `/route status`. Model names must look like a model name; anything else, such as shell syntax, is rejected. If your settings define an `availableModels` allowlist, the router uses only models on it.

Model identifiers are **aliases by default** (`haiku`, `sonnet`, `opus`). The engine resolves each alias to the current model id, so nothing goes stale.

The three tier models should rise in capability (`simpleModel` ≤ `moderateModel` ≤ `complexModel`). If they don't, `/route status` warns and the parent-model cap (below) is switched off, because it relies on that order.

> **Agent types and pinned models.** Claude Code does not tell plugins whether an agent's definition pins a model (an agent file with `model: opus`, for example). A model the router sets always wins over the definition's. So the router routes only the types in `routeAgentTypes`. The built-in `general-purpose` agent does not pin a model, and an Agent call with no `subagent_type` uses it. Add a type only if its definition does not pin a model. With `"*"`, a pinned definition **is** overridden.

> **Cost note on `routeMainLoop`.** Prompt caches are per model: switching models means the new model re-reads the whole context without the cache. The cost check (see [Main-session routing](#main-session-routing)) only moves down when that pays off. Main-session routing stays off by default: its chat-message benchmark passed only narrowly (80.3% tier accuracy against an 80% bar, after two failed runs; see [audit/phase3/README.md](audit/phase3/README.md)), and its use on real work hasn't been measured.

---

## How it works

```
                     ┌────────────────────┐  tier  ┌──────────┐  model / passthrough
 task text ────────▶ │ judge (Haiku, JSON)│ ─────▶ │ router   │ ─────────────────────▶ hook rewrites `model`
                     │ ≥ keyword floor    │        │ (rules)  │
                     └────────────────────┘        └──────────┘
                      on failure / timeout /           ▲ config · override · allowlist · parent
                      malformed: keyword classifier    │
```

| Module | File | Role |
|---|---|---|
| judge | [src/llm.ts](src/llm.ts) | The judge's prompt, request settings and strict JSON parsing |
| classifier | [src/classifier.ts](src/classifier.ts) | Keyword safety floors, judge + floor combination, and the deterministic keyword classifier used as the fallback |
| router | [src/router.ts](src/router.ts) | Tier → model, overrides, fallbacks, no-downgrade rules |
| config | [src/config.ts](src/config.ts) | Defaults, validation, model-name and allowlist checks |
| override | [src/override.ts](src/override.ts) | `/route` argument parsing |
| logger | [src/logger.ts](src/logger.ts) | Redaction and history format |
| main | [src/main.ts](src/main.ts) | Main session: the per-message decision (override, escalation, follow-up, floor, convergence, judge) |
| cost | [src/cost.ts](src/cost.ts) | Main session: cache-aware switching estimate and usage statistics |
| signals | [src/signals.ts](src/signals.ts) | Main session: follow-up, pushback and breakage detection |
| caution | [src/caution.ts](src/caution.ts) | Main session: leaning up a tier after a miss |
| hooks | [hooks/register.ts](hooks/register.ts) | Engine wiring only |

**Judge-first classification (default, `useModelClassifier: true`).** Every routed subagent task whose model isn't already decided goes to the simple-tier model (Haiku) once. Tasks are skipped when a `/route` override or an explicit Agent `model` already decides. A main-session message goes to the judge unless a follow-up, an escalation, a complex floor, or a converged decision already settles its model; the skip is logged with its reason. The judge sees the task text as quoted data, plus the agent type. For a main-session message it also sees your previous message (first 1,000 characters), quoted as context only, so a short reply such as "yes, do that but keep the ordering" is judged as the work it continues; subagent requests are unchanged. It is told to classify the *work*, not the wording:
- Length doesn't decide, and neither do alarming words inside a mechanical edit.
- Read-only analysis can still be moderate or complex.
- An explicit request for a model is followed.

It answers strict JSON, `{"tier": "...", "reason": "...", "pushback": false}`. `pushback` is true only when the task says the previous answer was wrong; only main-session routing uses it, and a missing value reads as false. The request uses `effort: "low"`, at most 80 output tokens and a 5-second timeout (8 seconds for a main-session message).
- **Its tier stands, up or down.** A task with no simple-task keywords can still be simple.
- **Safety floors.** A few high-precision phrases can raise the judge's tier, never lower it. A **complex** floor comes from severe security work (auth bypass, privilege escalation, remote code execution, security review or audit), races, deadlocks and livelocks, data loss or corruption and double charges, and exactly-once, split-brain, distributed locks or transactions and leader election. A vulnerability class named on its own (SQL or command injection, XSS/CSRF/SSRF, path traversal, vulnerabilities) sets only a **moderate** floor: it keeps the task off the cheapest tier, and the judge chooses moderate or complex. Broad words such as "auth", "parallel" or "database" are not floors; the judge reads them in context. A floor word inside a cosmetic edit (a typo in the deadlock docs) doesn't bind.
- **Fallback.** If the judge times out, fails, or answers out of format, the keyword classifier below decides. History marks it `FALLBACK to keywords: <why>`, so a fallback never looks like a judge verdict.

**What the keyword classifier looks at** (fallback, or the only classifier with `useModelClassifier: false`). It combines several kinds of signal, so no single keyword decides:
- **risk areas:** security, concurrency, data/migrations
- **reasoning demand:** architecture, algorithms
- **uncertainty:** intermittent, "why does…", investigate
- **scope:** across the codebase, number of files named
- **size:** prompt length, code-block size, number of steps
- **simple-task markers:** typo, rename, formatting, CSS

On top of the score, guard rules apply:
- Two or more high-risk areas → complex.
- Any security, concurrency or data risk → at least moderate.
- **Simple needs positive evidence.** With no signals the task is moderate.
- A score within a point under the complex threshold, with some complex evidence, is raised to complex.
- A cosmetic edit (typo, wording, comments, docs) halves risk words, so "fix the typo in the auth error message" stays simple.

**Which subagents are routed.** Only a spawn whose agent type is in `routeAgentTypes` (a spawn with no type counts as `general-purpose`), and never a resumed agent, a fork (the engine's `fork` flag), a teammate (`isTeammate`) or a workflow agent (`workflow`). Every other spawn goes on untouched and is not classified, so it costs no judge call.

**Routing rules, in order:**
1. Disabled or paused → unchanged.
2. Manual override (`/route <model>`) → that model, if valid and allowed (for routed agent types). Authoritative under any parent model: never capped or raised.
3. The caller named a model explicitly (the Agent tool's `model`) → kept.
4. Tier model. If it's invalid or not allowed, use `defaultModel`. If that also fails, leave the request unchanged.
5. A complex task is never moved below the complex-tier model, below the model already in use, or below a subagent's parent model.
6. **Parent cap (subagents).** A subagent goes above its parent's model only as far as *positive evidence* supports. Positive evidence is the classifier's rule hits, or the judge's label. The two safety defaults don't count: "no evidence → moderate" and the half-point raise to moderate.
   - With no evidence, the subagent stays on its parent's model. "No evidence" means the judge gave no verdict (it timed out, failed or answered out of format) *and* no keyword signal matched. In a Haiku session, "Reply with OK" then stays on Haiku instead of moving up to Sonnet. When the judge answers, its verdict is the evidence: "simple" sends the task to Haiku under any parent.
   - With moderate evidence, it can go up to the moderate tier's model.
   - With complex evidence, Opus.

   The cap never applies to overrides or explicit models. It is skipped when the parent's model family is unknown, or the tier models are out of order.

**Cost policy.** The router's purpose is to cut API cost. It does that by running each routed subagent on the cheapest tier its task supports. The parent's model is not a floor: an Opus session still sends simple work to Haiku and moderate work to Sonnet. Only genuinely complex work stays on Opus, and rule 5 makes sure it is never moved below Opus or below the parent's model. Default tiers, routed `general-purpose` subagent:

| Parent model | Simple task | Moderate task | Complex task | No positive evidence (no judge verdict, no keyword signal) |
|---|---|---|---|---|
| Haiku | Haiku | Sonnet | Opus | stays Haiku (rule 6) |
| Sonnet | Haiku | Sonnet | Opus | Sonnet |
| Opus | Haiku | Sonnet | Opus | Sonnet |

A `/route haiku`, `/route sonnet` or `/route opus` override replaces every cell. A model the Agent call names explicitly is kept, and agent types the router doesn't route keep their definition's or parent's model.

### Main-session routing

Off by default (`routeMainLoop`). When on, each of your own messages is routed once, at the start of its turn; every request in that turn uses that model unless tools break (below). The first check that applies decides the tier:

```
 message
   ├─ /route override ................................ that model (never escalated)
   ├─ complex safety floor ........................... complex
   ├─ pushback ....................................... the model that answered last (a retry);
   │                                                   a second pushback in a row: one tier above it
   ├─ tools broke last turn .......................... one tier above the model that answered last
   ├─ follow-up ("yes, do it", "option 2") ........... the previous turn's tier
   ├─ every tier ends on the same model .............. that model (no judge call)
   └─ otherwise ...................................... the judge's tier
        tier ─▶ caution (simple → moderate) ─▶ cost check (down only if cheaper) ─▶ model
```

- **Cost check.** Moving up a tier always happens. Moving down happens only when the estimated cost of the next `switchHorizon` turns on the lower model, including re-reading the context into its cold cache, is strictly lower than staying on the warm model. The estimate uses the last request's context size, running averages of requests and output per turn, and each model's warm/cold cache state (`cacheTtlMinutes`). With no usage yet (first message, after a reload), it routes by tier. At 80K tokens of context, for example, warm Sonnet → Haiku switches, while warm Opus → Sonnet stays (a tie over 3 turns).
- **Follow-ups** (short approvals, continuations and choices such as "yes, do it", "option 2", "the second one") keep the previous turn's tier, with no judge call.
- **Pushback** ("no, that's wrong", "that didn't work", "try again", a repeated question, or the judge's `pushback` flag) reruns the next turn on the model that answered the previous one (same-tier retry: its cache is warm, so no cost check and no caution). A second pushback straight after it moves one tier above that model. A clean turn in between starts the count over. Pushback after the complex model is not a miss; the message is routed normally.
- **Breakage.** A test-runner failure in Bash/PowerShell output, or the same editing or command tool erroring twice in a row, moves the rest of that turn up one tier, once per turn. If the higher model never got to run, the next turn starts there. Interrupts, permission denials and read-only tools never count, and the observer never changes a tool result.
- **Caution.** After any miss, simple messages go to the moderate model until `cautionCleanTurns` turns pass without one. Caution is kept per session and survives a reload; `/route auto` and `/route on` clear it.
- History lines show `judge skipped: <why>`, `escalated: <why>`, `retried: pushback`, `follow-up`, `caution 1` and cost-check notes.

**Fail-open.** If any routing hook throws, the request continues exactly as Claude Code would have run it.

**Unavailable model fallback (verified in real sessions).** Claude Code does not throw when a model doesn't exist: the request streams only engine-internal chunks and ends with no response, then Claude Code prints "There's an issue with the selected model". The router holds those leading chunks back. If a routed request ends with no response, and the person didn't interrupt, it discards them and re-runs that request once:
- **main session:** on the model Claude Code would have used, and routing stops for the rest of that turn;
- **subagent:** on the session model, and that subagent stays on it.

Once any output has streamed, nothing is re-run, so output is never duplicated. History records the requested model and the model that actually answered separately, with a `[… failed before output → re-ran on …]` note.

---

## Supported and unsupported capabilities

Checked against the 2.1.317 type declarations and confirmed where noted.

| Capability | Status | Mechanism |
|---|---|---|
| Choose the model for subagents | ✅ Supported, **confirmed in a real run** | `agent.spawn`, rewrite `model` |
| Choose the model for main-session requests | ✅ Supported, opt-in, **confirmed in a real run** | `turn.start` (decide) + `turn.step` (rewrite `model` per request) |
| Respect an explicit model in an Agent call | ✅ | `agent.spawn` passes `model` through when set |
| Respect a model pinned in an agent definition | ✅ for types outside `routeAgentTypes` (the default lists only `general-purpose`) | Those spawns go on with `model` unset, so the engine applies the definition's model, then the parent's |
| Detect whether an agent definition pins a model | ❌ No API | `agent.spawn` carries only the Agent call's `model`; `agent.offer` and `agent.list` carry no model |
| Keep subagents at or below the parent model without evidence | ✅ | `agent.spawn`'s `parentModel` (checked in the 2.1.318 types) |
| Route teammates and workflow agents | ❌ by design | `isTeammate` / `workflow` spawns are left alone |
| Manual override, pause | ✅ | `/route` via `$.command.register` + `command.run`; state in `$.state` |
| Settings in the config menu | ✅ | `userConfig` in `plugin.json` |
| History across sessions, outcome and tokens | ✅ | `$.store`; `turn.complete` reports end reason, answering model and tokens |
| Change the session's model *setting* (what `/model` sets) | ❌ Not exposed to mods | The router changes individual requests instead, and `/model` is untouched |
| Route forked subagents | ❌ | Forks always inherit the parent's model |
| Beat a session-wide forced subagent model | ❌ | The engine's forced model outranks hooks |
| Route a resumed agent | ❌ by design | A resumed run keeps its model |
| Enumerate available models at runtime | ❌ No API | Uses aliases, plus the `availableModels` allowlist when set |
| Measure dollar cost per decision | ❌ Not claimed | Only token counts the engine reports are logged. `claude -p --output-format json` gives Claude Code's own cost figure per session |
| Detect an unavailable model before using it | ❌ No API | Detected on the first failed request, then re-run (see above) |
| See the full scope of a task before it runs | ❌ | Classification sees only the prompt text |

---

## Testing and Verification

```bash
npm install
```

```bash
claude plugin validate .
```

```bash
claude plugin test .
```

```bash
npx tsc -p .
```

`npx tsc -p .` needs `.claude-plugin/types/`, which the engine writes the first time it loads the mod from this folder.

**Simulated (automated, 257 tests).** The engine beneath the plugin is stubbed; no model is called.
- `tests/unit.test.ts`: classifier, config validation, router, `/route` parsing, redaction, history format.
- `tests/p0.test.ts`: which agent types are routed (default, allowlisted, `"*"`, teammates, workflow agents, forks, definitions pinned to Opus or Haiku, overrides) and the parent-model cap (Haiku, Sonnet and Opus parents with and without evidence, explicit models and overrides not capped, downgrade protection, out-of-order tiers), and the cost policy: every parent model (Haiku, Sonnet, Opus) × every task level (simple, moderate, complex), no-evidence tasks, no downgrade of complex work when Opus is unavailable, `/route haiku|sonnet|opus` authoritative under every parent, explicit Agent models and excluded spawns left alone. The stub engine resolves a spawn's model the way Claude Code documents it: the hook's model, else the definition's, else the parent's.
- `tests/integration.test.ts`: the real hooks module under Claude Code's own test host: subagent routing per tier, explicit model and forks left alone, override, off/on, history, opt-in main-session routing, invalid config, disabled config.
- `tests/regression.test.ts`: one test per bug found in QA, the tuning corpus (`tests/corpus.ts`), and the Phase 1 held-out set (`tests/holdout.ts`).
- `tests/judge-first.test.ts`: Phase 2 judge-first behaviour through the real hooks: the judge places tasks in all three tiers and can lower or raise the keyword tier; safety floors (and their cosmetic-edit exception); explicit models, overrides and unrouted types skip the judge; timeout, failure, malformed and unknown-tier replies fall back to keywords and are logged as a fallback; the request settings; the parent policy; parallel and concurrent spawns judged independently.
- `tests/stats.test.ts`: `/route stats` pricing: per-model spend from stored tokens, judge calls, the baseline comparison (saved or cost more), unpriced models, malformed entries.
- `tests/main-session.test.ts`: the main-session modules: the cost estimate against the design's worked examples, config options, follow-up/pushback/breakage word lists, caution, and the per-message decision.
- `tests/main-session-integration.test.ts`: main-session routing through the real hooks: per-message tiers, the cost check keeping warm Opus, follow-ups without a judge call, the judge seeing the previous message, word-matched and judge-reported pushback (same-tier retry, then up a tier), breakage mid-turn and carried to the next turn, one tier per turn, denials and read-only tools, caution surviving a restart and relaxing, the three `notify` modes, and history fields.
- `audit/phase2/`: the Phase 2 benchmark (dataset, blind labels, judge-variant runner, evaluator, raw results). Real model calls; see [PHASE2_REPORT.md](PHASE2_REPORT.md).

`tests/holdout2.ts` is a second held-out set. It is used only for measurement and must never be tuned on.

**Real sessions (verified 2026-11-04, CLI 2.1.318).** Every result, with model identities, token counts and costs, is in [TESTING_REPORT.md](TESTING_REPORT.md). In short:

| Check | Result |
|---|---|
| Overrides `haiku` / `opus` / `sonnet` / `auto`, `gpt-4` refused | Answered by `claude-haiku-5-5` / `claude-opus-5-5` / `claude-sonnet-5-5` / back to Haiku; refusal shown |
| Unavailable model (`claude-nonexistent-0-0`), main session and subagent | Re-ran once on a working model, one answer, no duplicate; history shows requested vs actual model |
| Classifier on 30 fresh held-out prompts | Keywords alone 50%; with the Haiku judge (as shipped) 67%; judge on every prompt 80%, none under-routed |
| Cost, Sonnet session | Main-session routing −48% (with one task answered wrongly by Haiku twice); subagent routing −25%, same answers |
| Cost, Haiku session | Higher: unclassified tasks are routed **up** to Sonnet |
| Two separate projects | Both load and route; each sees only its own history |
| Windows `[adopt] … ENOENT` warning | Also appears with the plugin not loaded: it comes from Claude Code |
| Cancellation (Phase 3, headless interrupts) | No re-run or retry after an interrupt: before output, after partial output (text kept), during a fallback re-run, during the judge call, in subagents. One bug fixed (a cancelled spawn was retried) |
| Interactive TUI (Phase 3) | Simple → Haiku, moderate → Sonnet, `/route haiku`, `/route opus`, `/route auto`, `explain`, `clear-history` all as expected; all 18 main-session requests stayed on Sonnet |
| Git install (Phase 3, isolated config) | Installs, updates, survives deleting the source repository, uninstalls cleanly |

Three kinds of evidence are kept apart in the report: **simulated** (engine stubbed), **headless real** (`claude -p`, real model calls) and **interactive real** (the TUI in a pseudo-terminal). The scripts for the real ones are in [tests/real/](tests/real/README.md).

How to run real checks yourself (each costs real tokens):

```bash
MSYS_NO_PATHCONV=1 claude -p --plugin-dir . --model haiku "/route explain --judge Fix the double-charge bug."
```

For several messages in one session, use `--input-format stream-json --output-format stream-json --verbose` and send each message after the previous `result` line. On Windows Git Bash, set `MSYS_NO_PATHCONV=1`, or the shell rewrites `/route` into a file path.

---

## Security

- No shell commands, network calls or file writes. The only persistent data is the routing history in the plugin's own `$.store`.
- Permission settings and Claude Code's permission prompts are not touched. The mod only chooses models.
- Task text is redacted before it's logged: API keys, tokens, JWTs, private keys, `password=…`, long hex or base64 strings, and email addresses are removed, and the text is capped at 140 characters.
- Config values are type- and range-checked. Model names must match a strict identifier pattern.
- Like every mod, this code runs with your user's access. Only install mods you have read.

## Known interactions

Other plugins that hook `agent.spawn` or `turn.step` (for example a token optimizer) run in the same chain. If one of them sets a model too, the plugin running later wins. Check `/route history` against the "answered by" model to see what actually ran.

## License

MIT
