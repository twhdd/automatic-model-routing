# Journey Into automatic-model-router

*A development history reconstructed from claude-mem's persistent memory: 293 observations across 7 memory sessions, Nov 4 – Nov 29, 2026. Times are local (UTC+5:30), as the timeline shows them.*

---

## 1. Project Genesis

The automatic-model-router answers a plain cost question. Subagents spawned through Claude Code's Agent tool inherit the parent's model, so a typo fix launched from an Opus session runs on Opus. The router is a Claude Code plugin (a "mod") that steps in at `agent.spawn`. It decides whether each task is simple, moderate or complex and sends it to Haiku, Sonnet or Opus to match. It is written in TypeScript with no runtime dependencies.

Memory starts after the code already existed. The repository has one commit, `7140de7 Initial release`, and the first observations on Nov 4 at 5:31 PM (#205, #207, #211) are discoveries made while reading a working v0.1.0. They describe the founding decisions that later shaped every argument. The first is a **plugin structure with a config schema** exposed through `userConfig`. The second is a **routing-history module with secret redaction**, so prompts logged to disk do not leak keys. The third is **fail-open hook wiring**: if the router throws, the request runs exactly as Claude Code would have run it. A later audit confirmed that the engine itself treats a failing hook as absent (#367), so fail-open was the right call.

The v0.1.0 classifier was a **hybrid**. A weighted keyword classifier scored every prompt, and a Haiku "judge" was consulted only when the keyword score was ambiguous. Even then the judge's verdict could only *raise* the tier, never lower it. That raise-only, gated-judge design is the decision this whole history comes back to.

The first live checks on Nov 4 looked good. A typo-fix subagent went to Haiku (#241) and a multi-tenant billing architecture task went to Opus (#242). Within three hours, though, repeated runs showed instability. An identical typo-fix prompt went to Haiku twice and then to Opus (#317), and a Jest-test prompt also routed inconsistently (#319). These small discoveries seeded the audit that followed.

## 2. Architectural Evolution

The project went through four architectural moves in about six hours on Nov 5. Each one reversed or refined the one before it.

**Install and verify (Nov 5, 10:48–10:51 AM).** The day began with a careful global install from the marketplace. Settings files were backed up with timestamps (#342), the settings diff was checked to touch only the three documented entries (#345), and the cached plugin copy was checked against the repo (#346). A live PONG test confirmed the whole path: judge call, Sonnet routing, history persisted across sessions (#349). Installation was declared complete at #352.

**The audit (10:51–11:27 AM).** A "comprehensive technical audit, no fixes" session (S61) traced every module: classifier scoring (#354), judge prompt (#355), router decision function (#353), hook wiring (#358), and the turn.step re-run on an unavailable model (#359). It also read the engine's own type declarations, which turned up constraints the plugin had not accounted for. Those included the hook budget system (#365), spawn categories the router did not special-case (workflow agents, teammates, remote isolation; #366), and the warning that calling `next()` twice duplicates an operation (#369). The audit's worst finding was **P0: the router overwrote models pinned in agent definitions** (#397). The findings file listed 10 confirmed bugs ranked P0–P3 (#401, #411). The audit closed with IMPROVEMENT_ROADMAP.md (#412), which tagged each claim as FACT, INFERENCE or HYPOTHESIS and put building the measurement infrastructure ahead of fixes.

**Phase 1: the agent-type allowlist and the parent-model saga (12:12–4:27 PM).** The P0 fixes added a `routeAgentTypes` allowlist (default `['general-purpose']`, #433–#436), so pinned or custom agent types are left alone. They also added a `spawnSkipReason()` helper (#437, #441) and a **parent cap** (#438). The cap introduced `evidenceTier` (#429–#432): the tier the classifier could justify from positive evidence, before safety-default bumps. A subagent may rise above its parent's model only as far as `evidenceTier` supports.

Then came the clearest reversal in the record, three steps within an hour:

1. **Opus floor added (4:15 PM).** The user asked that an Opus parent never produce a routed subagent below Opus. The existing p0 test asserted the opposite, Opus parent plus simple task giving Haiku, as intended behaviour (#462). An `opusFloor()` wrapper was added around `route()` (#464) along with 18 new tests (#467, #468). A mutation test showed 16 tests failed when the floor was disabled (#474).
2. **Overrides exempted (4:23 PM).** The work raised a question: should a manual `/route haiku` under an Opus parent also be forced up (#479)? The answer was no (#480). Overrides are authoritative, and that became a permanent invariant.
3. **Floor removed entirely (4:25 PM).** Two minutes later the whole floor went (#488, #489) and was replaced by an explicit **cost policy**: the parent model is not a floor, so an Opus parent still sends simple work to Haiku, but complex work never goes below Opus or below the parent (#495, #497).

The net result is the original behaviour, now *deliberate*, with a nine-cell parent × task test matrix guarding it. The CLAUDE.md line "These have been changed and reversed before; check the tests before touching them" refers directly to this afternoon.

**Phase 2: judge-first (4:30–4:50 PM).** The audit's benchmark had shown the gated hybrid was the weak point (Section 3). The Phase 2 plan (#499) inverted the design. Every eligible task goes to the judge once, and the judge's verdict stands whether it raises or lowers the tier (#561). The judge prompt was rewritten to return strict JSON, use a cheapest-tier rubric, and drop the old "when unsure go higher" bias (#518). It runs at `effort: 'low'` (#509, #510). The keyword classifier became a **labelled fallback**: on timeout, failure or bad JSON the router logs `FALLBACK to keywords: <why>` (#536, #541). A small set of high-precision **safety floors** can only raise the tier (#549, #574).

**Floor tiers (5:01–5:03 PM).** The user did not accept Phase 2 as delivered and asked for the floors to be revised (#601). Two holdout false positives, an SQL-injection grep and a Rails-to-React port that kept CSRF handling, had been pushed to complex (#602). The floors were split into two severities (#604). *Security-severe* phrases (an explicit security review, privilege escalation) set a complex floor. *Vulnerability-class* mentions (injection, XSS, CSRF, SSRF) set only a moderate floor, which keeps them off Haiku and leaves moderate-versus-complex to the judge (#609). A "cosmetic edit" exception means a floor word inside a cosmetic change does not bind (#606).

## 3. Key Breakthroughs

**The collision probes (#394, Nov 5 11:03 AM).** A 21-prompt suite built to trip the keyword classifier misrouted 19 of them. Flat, context-blind weights (concurrency +4, architecture +4, data-risk +3, security +3) fired on everyday English. That made the classifier's weakness concrete, and it is why CLAUDE.md now says "Broad words ('auth', 'database') are not floors."

**Isolating the defect to architecture rather than the prompt (#406).** The 240-call benchmark showed the shipped hybrid at about 65% holdout accuracy, no better than keyword-only at 63% (#403). It was significantly worse than the alternatives (McNemar p<0.0001, #405). The decisive point was that running the *unchanged* shipped judge prompt on every task already beat the hybrid (p=0.0015). The prompt was adequate. The gating and the raise-only combination were the problem. That single result justified the whole judge-first inversion.

**Not trusting a good number (#506).** The audit's 95% figure for an alternative judge looked like a win. In Phase 2 the work went back and flagged it as **circularly biased**: the alternative prompt had been written from the same rubric used to label the dataset. This led to a new labelling guide (#511), synthetic holdout sets generated by isolated subagents (#512, #513), and blind dual review.

**Judge-first validated (#588, #593).** On a 168-item holdout the hybrid scored 53.0% (it consulted the judge on only 50 of 168 tasks) and keyword-only scored 53.6%. Judge-first variants scored about 84%, with McNemar p=2.69×10⁻¹⁰ (62 items fixed versus 10 broken). On the frozen 120-item audit set the best variant reached 97.5% (#590). A live session then routed trivial, moderate and complex tasks correctly under a Haiku parent, with rationales logged (#595).

## 4. Work Patterns

The rhythm was consistent: **trace, benchmark, change, test, mutate, document, stop for approval**. Every phase ended with an explicit "awaiting approval/commit" decision (#414, #478, #487, #498, #600). Nothing was committed during the period on record; the working tree still shows ten modified files on top of the initial commit.

Discovery dominates: 160 of 293 observations (55%). The audit phase (#353–#378) was almost all reading, including the engine's own type declarations, and that reading paid off later. Phase 2's design drew directly on `ModelCompleteRequest` docs (#509) and the absence of a test-host AbortSignal (#554).

Mutation testing appears three times, and each time it was used to check the tests themselves. For P0 it was #453, for the Opus floor #474 (16 failures), and for judge-first #580 (five of six mutations caught). The sixth mutation, M4, at first caught nothing. That looked like a coverage gap, but the mutation's own word-boundary regex was a no-op. Once corrected, it was caught by two tests (#581).

The documentation sync was done as a deliberate sweep after each change: README rules, options table, architecture diagram, `userConfig` descriptions, `/route status` text and test count (#455–#459, #476–#477, #494–#496, #577–#587, #597–#599).

## 5. Technical Debt

**Documentation drift** was the recurring debt. The test count changed five times in one afternoon: 145, 146, 147, 145, 169 (#473, #486, #496, #598). The README described raise-only judging long after the code changed (#576, #582, #583). Even after the 169 update, the per-file test list still left out `judge-first.test.ts` (#598) until #599. That drift is why CLAUDE.md now has a "When behaviour changes, also update" checklist.

**Stale benchmark scaffolding.** The scratch `judgebench/hooks/current.ts` was a generated snapshot of the *old* judge prompt, and it went stale once the prompt was rewritten (#520). It was handled by building a separate `judgebench2` (#525) rather than editing the old one. That fits the later rule that `audit/phase2/` data is frozen and guarded by a hook.

**Known, accepted debt.** The README now documents the API's model-pinning limitation for non-allowlisted agent types (#456, #458) instead of working around it. The tier-order consistency check (#433) warns rather than fails. An isolated `tsc` of `src/classifier.ts` showed four type-narrowing errors around lines 126–127 (#589). The full project typecheck passed, so this is recorded but not confirmed as fixed.

**Benchmark-label debt.** See Section 6. The Phase 2 ground truth has an integrity question that was never resolved in memory.

## 6. Challenges and Debugging Sagas

**Windows and shell quoting.** The first headless check of `/route status` failed because Git Bash's MSYS path conversion rewrote `/route status` into `C:/Program Files/Git/route status` before Claude saw it (#347). The same garbled string appears as the opening query of session S33 on Nov 4. That bug is why CLAUDE.md says to set `MSYS_NO_PATHCONV=1`. Quoting caused more trouble. A sed fix lost its backslash (#388), and a Python heredoc with nested triple quotes failed before running (#466). The working fix each time was to stop editing through the shell, using a proper code-generation script (#389) or the Edit tool (#467). A line-ending artifact briefly looked like source drift between the installed and dev copies until it was traced to CRLF/LF (#372, #373).

**Code-generation escaping.** The scratch judge plugin failed validation because the regex `/<\/?task>/gi` was emitted as `/</?task>/gi`, which TypeScript parsed as a division followed by a ternary (#386–#390). It took four observations: diagnose, fail, rewrite, verify.

**Judge timeouts.** Every judge failure in the first benchmark was a 15-second timeout (#398, #404). This informed the Phase 2 split between timeout and cancellation (#556) and the labelled fallback.

**Test semantics versus intent.** The Opus-floor work had one failure out of 146 (#470). The test fed in an invalid gateway model name to simulate an unknown family. `config.ts` replaced that name during parsing, before the floor ever saw it. The fix was a well-formed but unranked name, `claude-nova-1` (#471, #472). The judge-first rework broke five existing tests that encoded the old invariant (#551). It then broke six more because of log-format mismatches (#571), which were fixed by adding a `floor` field to the log entry and rendering it (#572–#575).

**The labelling integrity alert (#534, #535) — resolved as a false alarm (checked Nov 30).** The memory observer raised two security_alert observations claiming the primary session wrote reviewer B's 232 labels itself into a scratchpad file (`l.txt`) and converted them to `labels-b.json`. Checking the record shows otherwise. Both alerts carry reviewer B's own agent ID (`a67526ef87626e912`), and reviewer B's transcript shows the whole sequence happening inside that subagent: it read only `LABELING_GUIDE.md` and `items-unlabeled.json`, wrote its labels to `l.txt` in its own scratchpad, converted them to `labels-b.json`, and handed back the 92/89/51 counts. `labels-b.json` on disk matches that scratchpad on all 232 items. The main session only read `labels-b.json`; its one write in that area was `labels-final.json`. The observer had misattributed a subagent's tool calls to the primary session. The 93.1% agreement and κ=0.894 (#545) stand, and so does the holdout accuracy in PHASE2_REPORT.md.

## 7. Memory and Continuity

For most of this project, claude-mem worked as a recorder rather than a recall aid. All of Nov 5's main work, 258 observations, fell inside one memory session (`8514edc9…`, 10:54 AM–5:03 PM). Continuity within the day came from the live context window and from the files the work produced: AUDIT_FINDINGS.md, IMPROVEMENT_ROADMAP.md and PHASE2_REPORT.md. The roadmap carried context forward explicitly. Phase 2 opened by grepping the audit reports (#506) rather than recalling observations. The query for narratives mentioning "recalled", "from memory" or "previous session" returns **0** rows.

The observer also acted, unasked, as an auditor. Its two security alerts (#534, #535) turned out to be a false alarm: it attributed a subagent's own tool calls to the primary session. Its alerts are worth checking, but not taking at face value.

**The outage.** Memory goes silent after the floor-stress dataset prep at 5:03 PM on Nov 5 (#610) and does not resume until 11:47 PM on Nov 29. S68 shows the user asking to verify their login soon after Nov 5's work. On Nov 29 the health file showed **46 consecutive observer failures**, with last success more than a week earlier and error code `claude_login_unreadable` (#615). That fits a login that stopped being readable around Nov 22, with observations failing until Nov 29. By then the CLI login was valid and the summarizer was writing again (#616), but the failure counter was stale. Whether the backlog had been replayed was never checked. The web viewer on port 37777 was unreachable (#617, #618): a live `bun` worker matched the heartbeat PID but was listening on no TCP port (#619). Any work done between Nov 6 and Nov 29, if there was any, is not in memory. That includes the floor-stress blind labelling #610 was preparing for, and the CLAUDE.md file itself.

## 8. Token Economics & Memory ROI

**Measured values** (queried from `claude-mem.db`):

| Metric | Value |
|---|---|
| Total discovery tokens | **1,255,447** |
| Distinct memory sessions | 7 |
| Observations (with discovery_tokens > 0) | 293 (all of them) |
| Avg discovery tokens per observation | 4,285 |
| Avg stored (compressed) size per observation | ~532 tokens |
| Total stored size, all observations | ~155,921 tokens |
| Compression ratio (discovery : stored) | ~8.1 : 1 |
| Explicit-recall mentions in narratives | 0 |

**Monthly breakdown:**

| Month | Observations | Discovery tokens | Sessions |
|---|---|---|---|
| 2026-11 | 293 | 1,255,447 | 7 |

The whole project falls in one calendar month. By day: Nov 4 had 11 observations (47,090 tokens), Nov 5 had 275 (1,197,118, which is 95%), and Nov 29 had 7 (11,239).

**Top 5 most expensive observations:**

| ID | Title | Discovery tokens |
|---|---|---|
| #230 | Router has installed TypeScript dependencies and additional config/override modules | 16,870 |
| #543 | Independent Opus reviewer A completes blind Phase 2 labeling | 15,761 |
| #594 | PHASE2_REPORT.md created | 15,742 |
| #412 | IMPROVEMENT_ROADMAP.md created | 15,116 |
| #436 | config.ts wires routeAgentTypes and tierOrderConsistent into RouterConfig | 15,048 |

These are the moments of large synthesis: a first full read of the codebase, a 232-item labelling pass, and the two planning and report documents.

**ROI estimates.** *These are estimates built on assumed factors, not measurements.*

- *Passive recall savings (estimate)* = sessions with injected context × discovery value of a 50-observation window × 0.30. Assume 6 sessions received context (every session after the first). A 50-observation window is 50 × 4,285 ≈ 214,240 tokens, so the estimate is 6 × 214,240 × 0.30 ≈ **385,600 tokens**.
- *Explicit recall savings (estimate)* = recall queries × ~10K tokens. No recall query appears in the record, so this is **≈0**.
- *Read cost (estimate)* = 6 sessions × 50 observations × 532 tokens ≈ **159,600 tokens** of injected context.
- *Net ROI (estimate)* ≈ 385,600 / 159,600 ≈ **2.4×**.

**Honest caveats.** The 2.4× figure is probably generous. Only about three sessions did real work, most context injection would have gone into short sessions (status checks, login verification), and the single 258-observation session could not benefit from its own memories. The measured value of memory here is the 8:1 compression of 1.26M tokens of exploration into a searchable ~156K-token record. The integrity alert in #534/#535, once looked like its most valuable output, proved a false alarm on checking.

## 9. Timeline Statistics

- **Date range:** Nov 4 – Nov 29, 2026 (26 calendar days, 3 active days)
- **Observations:** 293 · **Memory sessions:** 7 · **Session summaries in timeline:** 11 (S30–S69)
- **By type:** discovery 160 · feature 48 · change 31 · bugfix 24 · decision 17 · refactor 11 · security_alert 2

| Most active hour | Observations |
|---|---|
| Nov 5, 4–5 PM | 141 |
| Nov 5, 12–1 PM | 45 |
| Nov 5, 10–11 AM | 44 |
| Nov 5, 11 AM–12 PM | 35 |

The 4–5 PM hour on Nov 5 contained the Opus-floor reversal, the cost policy, the full Phase 2 judge-first implementation, the benchmarks, the mutation tests and the README rewrite. That is almost half the project's observations in one hour, and it reflects heavy parallel subagent use (reviewers, dataset generators, benchmark shards).

**Longest session:** `8514edc9…`, 258 observations over about 6 h 10 m on Nov 5, with 1.14M discovery tokens (91% of the total). It covered the audit, Phase 1, the Opus-floor saga, Phase 2 and the floor revision. The longest single debugging saga was the judge-first test migration (#551 to #575): about 25 observations taking the suite from 5 failures, then 6, to 169/169 passing.

## 10. Lessons and Meta-Observations

**Measure before you invert.** The judge-first move held up because the audit first proved the *architecture* was at fault (#406), not the prompt. Without that isolation, Phase 2 could easily have rewritten the prompt and kept the gate.

**Reversals are cheap when tests encode intent.** The Opus floor was added, narrowed and removed within ten minutes of work time. That was safe because each version came with a test matrix and a mutation check. The lasting outputs were the decisions rather than the code: overrides are authoritative, and the parent model is not a floor. Both are now CLAUDE.md invariants with tests behind them.

**Question your own good numbers.** The project caught its own circular 95% (#506) and then built a blind dual review that held up: an observer's claim that reviewer B's labels were fabricated (#534) fell apart once the transcripts were checked. Integrity claims, in either direction, need checking against the raw record.

**Shells are a hazard on Windows.** Five of the debugging detours (#347, #372, #388, #466, and the S33 prompt) were shell or platform artifacts rather than product bugs. Using the Edit tool and real scripts instead of inline sed or heredocs fixed every one.

**Documentation drift is a symptom of speed.** Five test-count changes in an afternoon explain why the update checklist exists.

**Memory is infrastructure, and infrastructure fails quietly.** A login that stopped being readable cost about a week of observations with no visible error. The worker was "alive" by heartbeat while listening on nothing (#619). The record is most valuable when it is complete. The gap from Nov 6 to Nov 29 is the clearest argument for health checks that report failures instead of only counting them.
