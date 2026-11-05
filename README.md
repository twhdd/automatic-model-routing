# Automatic Model Router

A Claude Code mod (function-hooks plugin) that sends each task to the cheapest Claude model that can handle it:

| Tier | Typical tasks | Default model |
|---|---|---|
| **Simple** | typos, renames, formatting, CSS tweaks, small isolated edits, docs | `haiku` |
| **Moderate** | components, API integrations, tests, ordinary bug fixes, queries, refactors | `sonnet` |
| **Complex** | architecture, hard or intermittent debugging, concurrency, security, migrations, multi-module work | `opus` |

It routes **subagents** by default. It can also route **main-session requests**, which is opt-in. When unsure it picks the higher tier, and it never downgrades a complex task.

> **Measured limits.** The keyword classifier alone missed most plain-language complex tasks in testing (50% exact on held-out prompts), so the small-model judge (`useModelClassifier`) is on by default (67% with it). Because tier models are absolute, in a **Haiku** session the router can send tasks *up* to Sonnet and cost more. See [TESTING_REPORT.md](TESTING_REPORT.md).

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
| `/route status` | Mode, override, tiers, thresholds, allowlist and any config problems |
| `/route opus` (or `haiku`, `sonnet`, a full id) | Manual override: always use that model (validated first) |
| `/route auto` | Clear the override and go back to automatic routing |
| `/route off` / `/route on` | Pause or resume routing for this session |
| `/route explain [--judge] <task>` | Show how a task would be routed and why, without running it. `--judge` also asks the small model (one Haiku call). |
| `/route history [n]` | Last *n* decisions **in this project** (default 15): tier, routed model, automatic or manual, reason, the model that actually answered, tokens, any fallback |
| `/route clear-history` | Delete this project's stored history |

When a main-session request is routed, the status line shows the choice, e.g. `⇢ haiku (simple)`.

---

## Configuration

Every option appears as a row in the config menu. It can also be set in `~/.claude/settings.json` under `pluginConfigs` (see [config/router.example.json](config/router.example.json)). Use the key `automatic-model-router@inline` while loading with `--plugin-dir`, or `automatic-model-router@automatic-model-router-local` once installed. Project-level settings are **not** read for plugin options.

| Option | Default | Meaning |
|---|---|---|
| `enabled` | `true` | Master switch |
| `routeSubagents` | `true` | Choose the model for subagents started without an explicit model |
| `routeMainLoop` | `false` | Choose the model for each main-session request (see cost note below) |
| `simpleModel` / `moderateModel` / `complexModel` | `haiku` / `sonnet` / `opus` | Alias or full model id per tier |
| `defaultModel` | `sonnet` | Fallback when a tier's model is invalid or not allowed |
| `moderateThreshold` / `complexThreshold` | `1` / `4` | Classifier score thresholds (complex must be above moderate) |
| `useModelClassifier` | `true` | When the keyword score is ambiguous **or has no evidence at all**, ask the simple-tier model (one ~280-token call, ~1.5 s) for a label. It can raise the tier, never lower it below the heuristic's base tier. Measured on held-out prompts: see [TESTING_REPORT.md](TESTING_REPORT.md). |
| `logLevel` | `info` | `off`: nothing. `info`: status line and history. `debug`: also a toast per decision. |
| `fallback` | `default` | `default`: use `defaultModel`. `passthrough`: leave the engine's own choice. |

Every value is validated. A bad value is replaced by its default and reported in `/route status`. Model names must look like a model name; anything else, such as shell syntax, is rejected. If your settings define an `availableModels` allowlist, the router uses only models on it.

Model identifiers are **aliases by default** (`haiku`, `sonnet`, `opus`). The engine resolves each alias to the current model id, so nothing goes stale.

> **Cost note on `routeMainLoop`.** Switching models partway through a conversation means the new model re-reads the whole context without the prompt cache. On long conversations, frequent switches can cost more than they save. That's why main-session routing is off by default. The router keeps one model per turn, never switching inside a turn.

---

## How it works

```
                     ┌──────────────┐   tier    ┌──────────┐  model / passthrough
 task text ────────▶ │ classifier   │ ────────▶ │ router   │ ─────────────────────▶ hook rewrites `model`
                     │ (local score)│           │ (rules)  │
                     └──────────────┘           └──────────┘
                            ▲ optional: ambiguous / no evidence ▲ config · override · allowlist
                            └ $.model.complete (simple model)   │
```

| Module | File | Role |
|---|---|---|
| classifier | [src/classifier.ts](src/classifier.ts) | Weighted, deterministic score. No model call. |
| router | [src/router.ts](src/router.ts) | Tier → model, overrides, fallbacks, no-downgrade rules |
| config | [src/config.ts](src/config.ts) | Defaults, validation, model-name and allowlist checks |
| override | [src/override.ts](src/override.ts) | `/route` argument parsing |
| logger | [src/logger.ts](src/logger.ts) | Redaction and history format |
| hooks | [hooks/register.ts](hooks/register.ts) | Engine wiring only |

**What the classifier looks at.** It combines several kinds of signal, so no single keyword decides:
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

**Routing rules, in order:**
1. Disabled or paused → unchanged.
2. Manual override (`/route <model>`) → that model, if valid and allowed.
3. The caller named a model explicitly (the Agent tool's `model`) → kept.
4. Tier model. If it's invalid or not allowed, use `defaultModel`. If that also fails, leave the request unchanged.
5. A complex task is never moved below the complex-tier model, or below the model already in use.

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

**Simulated (automated, 82 tests).** The engine beneath the plugin is stubbed; no model is called.
- `tests/unit.test.ts`: classifier, config validation, router, `/route` parsing, redaction, history format.
- `tests/integration.test.ts`: the real hooks module under Claude Code's own test host: subagent routing per tier, explicit model and forks left alone, override, off/on, history, opt-in main-session routing, invalid config, disabled config.
- `tests/regression.test.ts`: one test per bug found in QA, the tuning corpus (`tests/corpus.ts`), and the Phase 1 held-out set (`tests/holdout.ts`).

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
