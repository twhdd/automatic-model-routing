# Automatic Model Router: Testing Report

**Phase 1** (simulated QA and fixes), **Phase 2** (headless real-session verification) and **Phase 3** (cancellation, interactive sessions, audit, install), all 2026-11-04. Phase 3 is reported first; earlier phases follow unchanged.

**Environment:**
- Windows 11, Node 24.19, TypeScript 5.8.3
- Claude Code CLI 2.1.318 (Mods types from 2.1.317)
- Real sessions ran headless through `claude -p --input-format stream-json --output-format stream-json`, driven one message at a time (`drive.cjs`, a scratch script), with `--debug-file` logs.
- Model identities are the `message.model` values the API returned. Token counts are the API's `usage` / `modelUsage`. Costs are Claude Code's own `total_cost_usd`, cross-checked against published prices (below).

**Automated suite: 82/82 pass** (Phase 3) (`claude plugin test .`). `tsc` is clean and `claude plugin validate .` passes. The automated tests are **simulated** (the engine beneath the plugin is stubbed). Only the rows marked **REAL** ran in actual Claude Code sessions with real model calls.

## Phase 3: production readiness

Three kinds of evidence:
- **SIMULATED:** `claude plugin test`, with the engine stubbed.
- **HEADLESS REAL:** `claude -p` over stream-json with real model calls. Interrupts are the stream-json `control_request` `interrupt`, the one the Agent SDK sends.
- **INTERACTIVE REAL:** the TUI in a pseudo-terminal, with typed prompts and a real Esc key press.

Evidence files are in the session scratchpad: `p2/c*.jsonl` and `*.debug.log` (cancellation), and `pty/i1.screens.txt` and `pty/i1.debug.log` (interactive).

### Cancellation and retry safety

| Test | Expected Result | Actual Result | Evidence | Status |
|---|---|---|---|---|
| Interrupt a routed main-session request before the first output (`routeMainLoop` on) | No re-run, no output, history "aborted" | One dispatch, then aborted. No second dispatch, no router toast. History: `simple haiku … → aborted` | `c1` | **PASS (HEADLESS REAL)** |
| Interrupt after partial output | Partial text kept, nothing re-run | 717 characters of Haiku output kept in the transcript. One dispatch. History: `→ aborted by claude-haiku-5-5`. The engine reports only 4 output tokens for the aborted turn; that is its figure, logged as given | `c1` | **PASS (HEADLESS REAL)** |
| Interrupt immediately after sending (50, 250, 550 ms) | Nothing runs | Stopped at `prompt.submit` before any turn: no routing, no dispatch, no history entry | `c1`, `c2` | **PASS (HEADLESS REAL)** |
| Interrupt during the failing request of an unavailable model (800, 1100, 1600 ms) | No fallback | Aborted during the first or second 404 attempt. **No re-run**. History "aborted" with no fallback note | `c2` | **PASS (HEADLESS REAL)** |
| Interrupt **during the fallback re-run** (1900, 2200, 2600 ms) | Re-run cancelled, never retried again | The re-run started, then aborted, with no further dispatch. History: `aborted [… failed before output … → re-ran on claude-haiku-5-5]` | `c2b` | **PASS (HEADLESS REAL)** |
| Repeated cancellation (5 interrupts in one session, then a normal prompt) | The session keeps working | The next prompt routed and answered normally; the fallback still worked (`c2` last prompt: one re-run, one answer) | `c1`, `c2` | **PASS (HEADLESS REAL)** |
| Interrupt a **subagent** while the router's Haiku judge classifies it | Spawn cancelled, no retry, no false message | **FAIL before fix:** the engine aborted the judge call, but the hook carried on. The cancelled spawn threw, and the router treated that as "model unavailable": it showed a false toast (`sonnet unavailable, subagent ran on its default model`) and **called the spawn again**. The engine refused the second call, so nothing ran twice. **After fix:** judge aborted, spawn handed back untouched, no toast, no retry, no history entry | `c3` (before), `c4a` (after) | **FIXED → PASS (HEADLESS REAL)** |
| Interrupt a running subagent | Aborted, no retry | One dispatch, aborted. History: `→ aborted` | `c3` case 2 | **PASS (HEADLESS REAL)** |
| Interrupt a subagent during its unavailable-model attempt | No fallback | Aborted, no re-run | `c4b` | **PASS (HEADLESS REAL)** |
| Interrupt a subagent during its fallback re-run | Re-run cancelled | Re-run aborted, nothing further. History notes the re-run and "aborted" | `c4c` | **PASS (HEADLESS REAL)** |
| Subagent fallback without interrupt (control) | One re-run, one answer | `PING`, one fallback | `c4d` | **PASS (HEADLESS REAL)** |
| Esc in the interactive TUI during a subagent | Subagent stops | Interactive Claude Code ran the Agent call **in the background** ("Backgrounded agent"). Esc stops the main turn, not a background agent, so the subagent finished (on Sonnet, routed correctly). Interrupting a foreground subagent with Esc was not reproduced | `pty/i1` | **NOT VERIFIED (INTERACTIVE)**. Headless interrupts go through the same abort path |
| Cancelled spawn retried (code) | Never | Guard: `if (next.signal.aborted) throw err` before the retry. The test host cannot simulate an interrupt, so this regression is a real-session script: `tests/real/` | — | Regression is real-session only |

### Interactive sessions (TUI, Sonnet main session)

| Test | Expected Result | Actual Result | Evidence | Status |
|---|---|---|---|---|
| Simple subagent, automatic | Haiku | `claude-haiku-5-5` (API-reported, history) | `pty/i1` | **PASS (INTERACTIVE REAL)** |
| Moderate subagent, automatic | Sonnet | `claude-sonnet-5-5` | `pty/i1` | **PASS (INTERACTIVE REAL)** |
| Complex subagent, automatic | Opus | Not run: the prompt was swallowed by a Claude Code setup dialog (see the incident below). Opus routing for complex tasks has headless real evidence (Phase 1) | — | **NOT TESTED (INTERACTIVE)** |
| `/route haiku` | Haiku | Moderate task → `claude-haiku-5-5` `[manual]` | `pty/i1` | **PASS (INTERACTIVE REAL)** |
| `/route sonnet` | Sonnet | Typed while a subagent was still running. The command didn't take effect, and the next task ran on the earlier Haiku override | `pty/i1` | **NOT VERIFIED (INTERACTIVE)**. Passed headless (Phase 2) |
| `/route opus` | Opus | `claude-opus-5-5` `[manual]` | `pty/i1` | **PASS (INTERACTIVE REAL)** |
| `/route auto` | Automatic again | Simple task → `claude-haiku-5-5` `[auto]` | `pty/i1` | **PASS (INTERACTIVE REAL)** |
| `/route explain Fix the deadlock in the job scheduler` | Complex, Opus, no model call | `Tier: complex … Model: opus [auto] … Judge: not consulted` | `pty/i1` | **PASS (INTERACTIVE REAL)** |
| `/route clear-history` | History empty | `cleared`, then `No routing decisions recorded yet.` | `pty/i1` | **PASS (INTERACTIVE REAL)** |
| Main session stays on its model | Every main request on Sonnet | 18 of 18 `repl_main_thread` requests on `claude-sonnet-5-5`. Subagent requests: 4 Haiku, 1 Opus, 1 Sonnet | `pty/i1.debug.log` (`[API REQUEST] source=`) | **PASS (INTERACTIVE REAL)** |

**Incident during the interactive run.** Claude Code opened its own auto-mode setup dialog. The test driver's typed keystrokes answered it ("Looks good — save it"), and Claude Code wrote an `autoMode.environment` block to `~/.claude/settings.json` at 20:20:35 local time. The block names this repository.
- The plugin itself does not write settings. This came from the test driver typing into a Claude Code dialog.
- The block has **not** been removed: it is your global config, so that is your decision.
- Interactive runs were stopped after this.

### Audit fixes (Phase 3)

| # | Issue | Fix | Test |
|---|---|---|---|
| 14 | A cancelled spawn was treated as a model failure and retried (above) | No retry and no toast when `next.signal.aborted`; skip routing when interrupted while classifying | real-session (`tests/real/`) |
| 15 | **Parallel subagents skipped the judge.** A global "judge busy" flag meant only the first concurrent spawn was judged | Removed; each task gets its own call | simulated: 3 parallel spawns, 2 judged |
| 16 | **History lost entries under concurrency.** Read-modify-write on one store key | Updates queued one after another; the key is captured per write | simulated: parallel spawns and parallel outcomes |
| 17 | **Unnecessary model calls.** The judge ran even when an override or an explicit Agent model already decided the model | Judge skipped in both cases | simulated |
| 18 | `/route claude` and `claude-foo` passed validation | A full id must name Claude **and** carry a version number | simulated |
| 19 | The judge default contradicted the decision to keep it on | `useModelClassifier` defaults to `true` (plugin.json and config) | simulated |

**Reviewed, no change needed:**
- **Memory:** per-turn maps are cleared at `turn.complete`. `agentFallbacks` and `routedModels` are bounded by distinct models and failed agents per session.
- **History isolation:** the key comes from the project root at session start, and is captured per write since this phase.
- **Secrets:** task text is redacted before logging. The judge sends the task text, at most 4,000 characters, to the configured simple model, the same provider as the task.
- **Unsafe execution:** no shell, network or file access.
- **Config handling:** invalid values fall back to defaults, with warnings.

**API assumption to watch:** the "no response" failure shape (`engine` chunks only, `stopReason` and `usage` null) was verified on CLI 2.1.318. A different Claude Code version may change it.

**Known behaviour, not changed:**
- While a routed request is retrying (for example 529 Overloaded), Claude Code's retry indicator is held back until output arrives.
- A routed request that ends with no response for any reason is re-run once, for example an expired usage limit: the same error then shows once.

### Installation (isolated `CLAUDE_CONFIG_DIR`, nothing global touched by the plugin tests)

| Test | Expected Result | Actual Result | Status |
|---|---|---|---|
| `marketplace add file:///…` or a bare-repo path | — | Rejected: only `owner/repo`, `https://…` or `./path` are accepted | Finding |
| Git marketplace over HTTP (local smart-HTTP server on 127.0.0.1) | Clones and installs | `source: git` recorded. Clone in `plugins/marketplaces/`, install in `plugins/cache/` | **PASS (HEADLESS REAL)** |
| Options at install (`--config useModelClassifier=true`) | Saved | `pluginConfigs."automatic-model-router@automatic-model-router-local".options` | **PASS** |
| Update (0.1.0 → 0.1.1 pushed) | New version, options kept | `marketplace update` + `plugin update` → 0.1.1. The option survived | **PASS** |
| Independence: repo and server deleted | Still loads | Loaded with all 6 events; `/route status` answered | **PASS (HEADLESS REAL)** |
| Uninstall + marketplace remove | Clean | All three settings entries removed, **including the options**. One cache folder is left | **PASS**, with a caveat |
| Global install | — | Not done: waiting for your approval | **NOT DONE** |

## Phase 2 results

### Phase 2 summary

| Area | Status |
|---|---|
| T1 classifier accuracy | **REAL, measured.** The keyword classifier alone is weak (50%). Adding Haiku improves it (67% gated, 80% on every prompt) |
| T2 manual overrides | **PASS (REAL)** |
| T3 unavailable-model fallback | **FAIL found in a real session, fixed, then PASS (REAL)** |
| T4 tokens and cost | **REAL, measured.** Routing cost 48% less (main) and 25% less (subagent) on small tasks. One quality regression was seen on main-loop Haiku |
| T5 Windows `[adopt]` warning | **PASS (REAL):** reproduced with the plugin not loaded, so it comes from Claude Code |
| T6 cross-project | **PASS (REAL)** for loading, routing and history isolation. Installed copy: loading verified, model calls BLOCKED (no login in the isolated config) |

## Results

| Test | Expected Result | Actual Result | Evidence | Status |
|---|---|---|---|---|
| **T1** keyword classifier, fresh held-out set (`tests/holdout2.ts`, 30 prompts, labelled before any run, never tuned on) | Most prompts exact, few complex tasks missed | 15/30 exact (50%). 11 under-routed, 4 over-routed. Complex recall 1/11 | `t1-analysis.txt` (offline, compiled `src`, deterministic) | **FAIL (heuristic limitation)** |
| T1 keyword + Haiku, gated as shipped (`useModelClassifier: true`) | Fewer missed complex tasks | 20/30 (67%). Under 4, over 6. Complex recall 8/11, precision 0.73. Haiku consulted on 15/30 | `/route explain` in 30 real sessions | **PARTIAL (REAL)** |
| T1 keyword + Haiku on every prompt (`/route explain --judge`) | — | 24/30 (80%). **Under 0**, over 6. Complex recall 11/11, precision 0.79 | 30 real sessions | Measured (REAL) |
| T1 Haiku label alone (diagnostic) | — | 27/30 (90%). Under 0, over 3 (three "ambiguous" prompts → complex) | same runs | Measured (REAL) |
| T1 Haiku judge cost and latency | Recorded | Mean 280 input + 4.2 output tokens per call, about **$0.00003 per call** at Haiku 5.5 prices. Latency median 1.5 s, p90 2.1–2.2 s, max 3.2 s | same runs | Measured (REAL) |
| **T2** `/route haiku` then a task (Sonnet session, main-loop routing on) | Answered by Haiku | `claude-haiku-5-5` | `t2.jsonl` `message.model`; history `answer by claude-haiku-5-5` | **PASS (REAL)** |
| T2 `/route opus` | Opus | `claude-opus-5-5` | same | **PASS (REAL)** |
| T2 `/route sonnet` on a task auto would send to Haiku | Sonnet | `claude-sonnet-5-5` | same | **PASS (REAL)** |
| T2 `/route auto` | Back to automatic (simple → Haiku) | `claude-haiku-5-5` | same | **PASS (REAL)** |
| T2 `/route gpt-4` | Refused, nothing changes | "is not a Claude model name"; `/route status` → `Mode: automatic` | same | **PASS (REAL)** |
| T2 override persists across messages in one session | Yes | Yes (stream-json session, 11 messages) | same | **PASS (REAL)** |
| **T3** main session, routed model does not exist (`/route claude-nonexistent-0-0`) | Re-run once on the session model, no duplicate output | **Before fix: FAIL.** The engine does not throw. The step streams only `engine` chunks and resolves `stopReason: null, usage: null`, then Claude Code prints "There's an issue with the selected model"; the plugin's catch never fired. **After fix:** one answer `PONG` from `claude-haiku-5-5`, no error text, no duplicate. History: `answer by claude-haiku-5-5 … [claude-nonexistent-0-0 failed before output (no response) → re-ran on claude-haiku-5-5]` | `t3.jsonl`, `t3diag.debug.log` (chunk kinds), `t3fix.jsonl` and debug log (404s, toast) | **FIXED → PASS (REAL)** |
| T3 subagent, assigned model does not exist | Subagent re-runs on a working model | **Before fix: FAIL.** The spawn accepts the model, the subagent's request fails, and the main agent reports the error. **After fix:** subagent answered `PING` on `claude-haiku-5-5`. History records the requested and actual model separately | `t3sub.jsonl`, `t3subfix.jsonl` and debug log | **FIXED → PASS (REAL)** |
| T3 no duplicated execution or partial output | Exactly one answer | One assistant answer per request in both cases. A 404 bills nothing (`cost $0` on the failed turn in `t3.jsonl`) | same | **PASS (REAL)** |
| T3 a failure after output has streamed | Not re-run | Code path: once a non-engine chunk is yielded, errors pass through | regression test | PASS (simulated only) |
| T3 interrupt during a routed request | Not re-run | Code checks `next.signal.aborted` | code | NOT TESTED (real) |
| **T4** main session, 3 tasks (spelling, small function, typo), Sonnet session; routing off vs `routeMainLoop: true`; 2 runs each, alternated | Real costs | Baseline **$0.2021 / $0.1982** (all Sonnet). Routed **$0.1041 / $0.1037** (Haiku, Sonnet, Haiku). **−48%** | `t4-main-*.jsonl`, `t4-analysis.txt` | Measured (REAL) |
| T4 quality, main session | Same answers | **Regression:** routed Haiku answered "Received" / "received" (wrong; correct is "receive") in both routed runs. Baseline Sonnet answered "receive". The other two tasks matched. Haiku answered this prompt correctly in T2 and T3 sessions, so 2 of 4 main-loop Haiku answers to it were wrong | same | **FAIL (quality, small sample)** |
| T4 subagent (one Agent call for a typo), Sonnet session | Real costs | Baseline (subagent inherits Sonnet) **$0.1410 / $0.1380**. Routed (subagent on Haiku) **$0.1051 / $0.1036**. **−25%**. Both subagents answered "receive" | `t4-sub-*.jsonl` | Measured (REAL) |
| T4 cache behaviour | Recorded | Each new session writes about 23–53k tokens of cache: this machine's Claude Code setup has a large system prompt. **Each model a session switches to pays its own cache write** (the routed main sessions wrote about 47k Haiku cache tokens). Caches are per model | `modelUsage` cache-write columns | Measured (REAL) |
| T4 cost cross-check | Claude Code's figure matches published prices | Haiku and Opus: exact match with cache writes at 2× input (1-hour TTL). Sonnet: Claude Code's figure implies cache reads at $0.10/MTok, while the published reference says $0.20/MTok. Recomputed totals are given in `t4-analysis.txt` | `t4-analysis.txt` | PARTIAL: Sonnet cache-read price unresolved |
| T4 classifier overhead | Included | Off by default, so none in T4. With the judge on: about $0.00003 and 1.5 s per judged task (T1). `$.model.complete` calls are not visible in `total_cost_usd` modelUsage, so this figure comes from the plugin's own token log | T1 | Measured (REAL) |
| T4 **cost increase** in a Haiku session | — | "Reply with only the word PING" has no keyword evidence and defaults to *moderate*, so the router sent the subagent **up** to Sonnet: **$0.103 / $0.042** vs **$0.008** without the plugin | `t5-*.jsonl` | **FINDING: the router can raise cost** |
| **T5** `[adopt] win32 link … ENOENT`, plugin not loaded | — | **Reproduced** (1 warning in each of 2 runs); `plugin-loaded=0` | `t5-noplugin-{1,2}.debug.log` | **PASS (REAL)** |
| T5 plugin loaded | — | Same warning, same timing: logged about 30 ms after the spawn and before the subagent's first API dispatch. Answers were unaffected | `t5-plugin-{1,2}.debug.log` | **PASS (REAL):** external, not caused by the plugin |
| **T6** project A and project B (temp folders, `--plugin-dir`) | Both load and route; histories separate | Both loaded with all 6 events. A's history held only A's task, B's only B's. A new session in A saw only A | `t6-A`, `t6-B`, `t6-A2` | **PASS (REAL)** |
| T6 install via marketplace into an isolated `CLAUDE_CONFIG_DIR` | Installs and loads | Install succeeded from a copy of the folder; the session loaded `automatic-model-router@automatic-model-router-local` with all 6 events, and `/route status` answered | `t6-installed.debug.log` | **PASS (REAL)** |
| T6 independence from the source folder | — | Source moved → `Marketplace automatic-model-router-local failed to load: cache-miss`, plugin not loaded | `t6-moved.debug.log` | **FINDING:** a folder marketplace depends on the folder |
| T6 model calls through the installed copy | Routes | The isolated config has no login. Credentials were deliberately not copied | — | **BLOCKED** |
| T6 global install | — | Not run: it changes `~/.claude`, so it waits for your approval | — | **NOT TESTED** |

Evidence files are in the session scratchpad (`…/scratchpad/p2/`): stream transcripts `*.jsonl`, `*.debug.log`, `t1-gated.txt`, `t1-forced.txt`, `t1-analysis.txt`, `t4-analysis.txt`.

## T1 detail (held-out, 30 prompts)

| Classifier | Exact | Under-routed | Over-routed | Complex recall / precision | Extra cost per task |
|---|---|---|---|---|---|
| Keyword only | 50% | 11 | 4 | 0.09 / 0.50 | none |
| Keyword + Haiku, gated (shipped) | 67% | 4 | 6 | 0.73 / 0.73 | ≈$0.00003, +1.5 s, on half the tasks |
| Keyword + Haiku, every prompt | 80% | 0 | 6 | 1.00 / 0.79 | ≈$0.00003, +1.5 s, every task |
| Haiku label alone | 90% | 0 | 3 | 1.00 / 0.79 | ≈$0.00003, +1.5 s |

- **False negatives, gated:** "Fix the double-charge bug." (one keyword gives a moderate score, so Haiku isn't asked). The same applies to "Orders sometimes ship twice when the warehouse retries." and "Figure out why the mobile app and the web app disagree on account balances."
- **False positives in every Haiku mode:**
  - Three vague tasks went to Opus: "Clean up the auth module.", "Look into the slow dashboard." and "Improve the search results."
  - Three simple tasks stay on Sonnet, because the judge can't lower the keyword classifier's *moderate* default: "Change the submit button text…", "Make the footer link grey…" and "Update the copyright year in the README."
- The judge accounts for the whole improvement. Its own labels beat the combined rule because the combination never lets it lower a tier. **This was not tuned:** changing the combination rule on this evidence would mean tuning on held-out data. It needs a new held-out set.

## T4 detail (Claude Code `total_cost_usd`; token columns in `t4-analysis.txt`)

| Scenario | Baseline (routing off) | Routed | Difference |
|---|---|---|---|
| Main session, 3 small tasks, Sonnet session | $0.2021, $0.1982 | $0.1041, $0.1037 | −48% (but 2/2 wrong answers on one task) |
| One subagent typo task, Sonnet session | $0.1410, $0.1380 | $0.1051, $0.1036 | −25%, same answers |
| One subagent trivial task, **Haiku** session | $0.0083, $0.0075 | $0.1026, $0.0420 | **+5× to +13×** (routed up to Sonnet) |

These are small, short sessions with two runs each. They show the direction and size on this setup, not a general saving. Not measured: long sessions, where the per-model cache rewrites after each switch add up.

## Bugs found and fixed

Phase 1 (simulated, each with a regression test in `tests/regression.test.ts`):
1. Classifier vocabulary gap (distributed systems, locking, idempotency, exactly-once, replicas).
2. Single strong signals weighted below the threshold.
3. File names triggered keywords (`index.ts` counted as a database index).
4. Stacked moderate signals reached Opus with no complex evidence.
5. Risky words in cosmetic edits escalated.
6. The simple→moderate ambiguity band was too wide.
7. Non-Claude override and config names were accepted.
8. A failed subagent model was not logged as FAILED.
9. No main-session fallback when the routed model throws.
10. The token log omitted cache read and write counts.
11. History was shared across projects.

Phase 2, found in real sessions:
12. **Unavailable model: no fallback in real sessions.** Claude Code signals a missing model as a request with no response, not an exception, so the Phase 1 fallback (catch on throw) never fired on either the main session or subagents.
    - **Fix (`hooks/register.ts`, `turn.step`):** hold back leading `engine` chunks. If a routed request ends with `stopReason` and `usage` both null, the turn wasn't aborted and nothing has streamed, discard them and re-run once. Subagents on a router-assigned model are guarded too, and stay on the fallback afterwards.
    - **Regression tests:** 3 (main, subagent, no re-run when healthy). Verified real afterwards.
13. **No judge latency in the log.** Added `latencyMs` to the judge record and to `/route explain` (additive).

Test-harness problems, not plugin bugs:
- Git Bash rewrote `/route` inside a `node` argument.
- Queued stdin messages merged into one turn.
- `claude -p` in a loop swallowed the rest of the loop's stdin.

All three are fixed in the scratch harness, and the affected runs were discarded and re-run.

## Findings that are not fixed

- **The router can raise cost.** Tier models are absolute. In a Haiku session, a task with no keyword evidence defaults to *moderate* and is sent up to Sonnet. A fix ("don't route above the session model without evidence") is a design change and needs its own evaluation.
- **Main-loop Haiku answered one simple task wrong twice** (T4). Small sample, but it is a real quality cost of `routeMainLoop`.
- **A folder marketplace depends on its folder.** Publish as a git repository for an independent install.
- **Vague tasks reach Opus with the judge on** ("look into…", "improve…").
- Sonnet cache-read pricing: Claude Code's estimate and the published reference differ ($0.10 vs $0.20/MTok).

## Not done / remaining

- Global install: needs your approval, as it changes `~/.claude`.
- Model calls through an installed (not `--plugin-dir`) copy: blocked without a login in the isolated config.
- Interactive TUI sessions were not tested; everything ran headless (`-p`, stream-json). Status line and toasts were checked only via debug-log lines.
- Interrupting a routed request (Esc) during a failing model.
- Long-session cost with repeated model switches.
- A larger quality comparison than spot checks.
- A second held-out set to evaluate any change to the judge combination rule.

## Spend

Phase 2 real sessions cost about **$2.10** by Claude Code's own figures:
- T4: $1.09
- T2: $0.76, including one discarded harness run
- T5: $0.16
- T3: $0.03
- T6: $0.02
- T1: 60 judge-or-explain sessions, of which the judge calls were about $0.0014 in total

One Opus call (T2's override check) was the only Opus use: $0.43, most of it cache writes.

## Recommended configuration (evidence above)

- `routeSubagents: true` (default). This was the clean saving: −25% on a Sonnet session with the same answers.
- `useModelClassifier: true` when routing subagents. Complex recall went from 0.09 to 0.73 for about $0.00003 and 1.5 s per judged task. Expect some vague tasks to reach Opus.
- `routeMainLoop: false` (default) unless you accept Haiku answering simple main-session prompts. It cost 48% less here, but answered one task wrong twice, and switches rewrite the cache.
- Keep `complexThreshold: 4`. Nothing in Phase 2 argued for changing a threshold, and none was changed.
- Don't use the router in a **Haiku** session: it routes unclassified tasks up to Sonnet.
- For installs, publish the folder as a git repository. A local folder marketplace stops loading if the folder moves.
