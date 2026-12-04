# Benchmark Report — Automatic Model Router classifier

Date: 2026-11-05. Commit `7140de7`. All numbers below were produced in this audit by the scripts in `audit/`. The raw outputs are committed alongside them: `audit/results-keyword.json`, `audit/results-judge.jsonl` and `audit/results-summary.json`.

## 1. Methodology

### 1.1 Dataset (`audit/dataset.cjs`)

- **120 prompts, new**: none is copied from `tests/corpus.ts`, `tests/holdout.ts` or `tests/holdout2.ts`.
- **Labelled before any classifier ran.** SHA-256 of the dataset file at freeze time: `c4dda55a4b91d583fe0dbed20b89e22ded3a993728acdcbaf548fde53fbcb81d`. Each item carries a `why` written with its label.
- **Label rubric:** the *cheapest tier that would reliably do the task well*. simple = Haiku, moderate = Sonnet, complex = Opus. The full rubric is in the file header.
- **Two writing styles:**
  - `user` (65): short, human-typed requests.
  - `brief` (55): the multi-sentence, file-naming task descriptions an orchestrating model writes into an Agent call. With main-loop routing off, briefs are what the router actually classifies. Prior test sets contained almost none.
- **Classifier input:** the text exactly as `agent.spawn` classifies it, `description + "\n" + prompt`.

| Category | n | simple | moderate | complex |
|---|---|---|---|---|
| very-simple | 12 | 12 | 0 | 0 |
| simple-coding | 12 | 11 | 1 | 0 |
| moderate-coding | 14 | 0 | 14 | 0 |
| complex-coding | 10 | 0 | 0 | 10 |
| architecture | 8 | 0 | 2 | 6 |
| debugging | 12 | 0 | 6 | 6 |
| code-review | 8 | 2 | 4 | 2 |
| research / analysis | 12 | 6 | 5 | 1 |
| multi-file | 8 | 2 | 3 | 3 |
| ambiguous | 10 | 2 | 7 | 1 |
| context-dependent | 8 | 3 | 3 | 2 |
| explicit model in text | 6 | 2 | 1 | 3 |
| **total** | **120** | **40** | **46** | **34** |

### 1.2 Development / holdout split

The split rule was fixed in the dataset file before any run: every third item is **dev** (40), the rest **holdout** (80). Four alternatives (E–H below) were written down *before* the judge results came in, and one was chosen on **dev** results only. Holdout numbers are the headline. The shipped classifier was never tuned on any of these prompts.

### 1.3 Classifiers compared

| ID | Classifier | Model calls |
|---|---|---|
| A | Keyword classifier alone (`src/classifier.ts`, thresholds 1/4) | none |
| B | Shipped judge prompt alone (Haiku label; an unreadable reply counts as moderate) | real |
| C | **Current hybrid as shipped**: judge only when `ambiguous \|\| noEvidence`, combined as `max(keyword baseTier, judge)` | real (on the gated subset) |
| D | Hybrid with the judge on every task (`/route explain --judge` behaviour) | real |
| E | Alternative judge prompt alone (audit-written: cost-aware rubric, two-word "tier confidence" reply) | real |
| F | E; when E's confidence is low, take `max(E, keyword)` | real |
| G | E; when E's confidence is low, raise one tier | real |
| H | Skip the judge when the keyword classifier is confidently simple (baseTier simple, score ≤ −1.5); otherwise E | real (fewer calls) |

C and D are simulated from real judge labels: the same labels C would receive, combined offline with exactly the logic of `classifyTask` (`hooks/register.ts:45-79`). This is equivalent to running the hook because the hook's combination is a pure function of those two inputs. A–H differ only in classification. Routing (tier → model) is identical, so classification quality is routing quality for subagents.

### 1.4 How the judge was measured (REAL calls)

- **Mod:** an audit-only scratch mod in the session scratchpad, never installed, defines `/jb <variant> <base64 task>`. It calls `$.model.complete` the way the router does: model `haiku`, `maxTokens 5` (8 for the alternative's two-word answer), `timeoutMs 15000`, no effort override.
- **Prompt fidelity:** the shipped prompt module was generated from compiled `src/llm.ts`. A byte-equality check of `JUDGE_SYSTEM` and `judgePrompt()` passed before the run.
- **Session:** one headless session (`claude -p --setting-sources project,local --no-session-persistence --plugin-dir <mod>`), so your user-level plugins (including this router and claude-mem) did not load.
- **Calls:** 240 (120 prompts × 2 prompts). Latency is measured around the `$.model.complete` call, and token counts are the API's `usage`.

### 1.5 Cost/quality-aware scoring (`audit/score.cjs`, fixed before running)

**Weighted error** is the mean of a cost-of-error matrix (rows = expected, columns = predicted):

| | → simple | → moderate | → complex |
|---|---|---|---|
| simple | 0 | 1 | 1.5 |
| moderate | **3** | 0 | 0.5 |
| complex | **6** | **3** | 0 |

Under-routing risks a wrong or weak result and rework, so it weighs 3–6. Over-routing only costs money, weighted by price: Sonnet over Haiku is 20× the price (1), Opus over Sonnet is 2× (0.5).

**Spend index** is the sum of per-subagent relative prices (Haiku 0.1, Sonnet 2, Opus 4, from input $/MTok), reported two ways:
- against **all-Sonnet**, which is what your Sonnet session does with no router (subagents inherit the parent);
- against **ideal**, every task on its labelled tier.

This uses price ratios because a subagent's cost is dominated by its fixed context. The one live routed subagent wrote 38,817 cache tokens for a 5-token answer. Ratios approximate spend. They are not dollar measurements of task execution.

## 2. Results

### 2.1 Headline: holdout (n = 80; 29 simple / 30 moderate / 21 complex)

| | Classifier | Accuracy | Weighted error ↓ | Under-routed | Complex under-routed | Simple over-routed | Spend vs all-Sonnet | Judge calls / task |
|---|---|---|---|---|---|---|---|---|
| A | Keyword only | 63% | 0.525 | 6 | 6 | 23 | 114% | 0 |
| B | Shipped judge prompt alone | 85% | 0.175 | 2 | 1 | 6 | 101% | 1 |
| **C** | **Hybrid as shipped** | **65%** | **0.356** | 1 | 1 | **23** | **124%** | 0.51 |
| D | Hybrid, judge on every task | 65% | 0.331 | 0 | 0 | 24 | 127% | 1 |
| E | Alternative judge alone | **95%** | **0.150** | 4 | 0 | 0 | 87% | 1 |
| F | E + low confidence → max(E, keyword) | 90% | 0.200 | 4 | 0 | 4 | 92% | 1 |
| G | E + low confidence → one tier up (**chosen on dev**) | 84% | 0.231 | 4 | 0 | 4 | 98% | 1 |
| H | Keyword-confident simple skips the judge, else E | 95% | 0.150 | 4 | 0 | 0 | 87% | 0.93 |

On this dataset's mix, perfect routing would spend **96.7%** of all-Sonnet (§3.3).

Paired exact McNemar tests on the holdout (discordant pairs: first classifier right and second wrong vs the reverse):

| Comparison | Discordant pairs | p |
|---|---|---|
| C vs B | 4 vs 20 | 0.0015 |
| C vs E | 3 vs 27 | 8.4×10⁻⁶ |
| C vs G | 7 vs 22 | 0.0081 |
| E vs G | 9 vs 0 | 0.0039 |

### 2.2 Dev (n = 40) and all (n = 120)

| | Dev acc. | Dev weighted error | All acc. | All weighted error | All spend vs Sonnet |
|---|---|---|---|---|---|
| A | 68% | 0.537 | 64% | 0.529 | 114% |
| B | 80% | 0.300 | 83% | 0.217 | 105% |
| C | 68% | 0.350 | 66% | 0.354 | 126% |
| D | 68% | 0.350 | 66% | 0.338 | 127% |
| E | 90% | 0.300 | 93% | 0.200 | 90% |
| F | 88% | 0.200 | 89% | 0.200 | 97% |
| G | 83% | **0.163** | 83% | 0.208 | 105% |
| H | 90% | 0.300 | 93% | 0.200 | 90% |

**Selection honesty:** by the pre-registered rule (lowest dev weighted error), G was selected. On the holdout, G is worse than E (p = 0.004). Raising a tier on Haiku's own "low confidence" (21 of 112 answers) mostly added over-routing. The 40-item dev set was too small to separate E, F and G. This report therefore does **not** claim a tuned winner. The robust result, which holds for every alternative and for the shipped prompt itself, is in §3.1.

### 2.3 Confusion matrices (holdout; rows expected, columns predicted)

```
          A keyword        B shipped judge   C hybrid shipped  E alt judge       G alt + low-up
          S   M   C        S   M   C         S   M   C         S   M   C         S   M   C
simple    6  22   1       23   6   0         6  22   1        29   0   0        25   4   0
moderate  0  29   1        1  25   4         0  26   4         4  26   0         4  21   5
complex   0   6  15        0   1  20         0   1  20         0   0  21         0   0  21
```

Per-tier precision / recall (holdout):

| | simple P / R | moderate P / R | complex P / R |
|---|---|---|---|
| A | 100% / 21% | 51% / 97% | 88% / 71% |
| B | 96% / 79% | 78% / 83% | 83% / 95% |
| C | 100% / 21% | 53% / 87% | 80% / 95% |
| E | 88% / 100% | 100% / 87% | 100% / 100% |
| G | 86% / 86% | 84% / 70% | 81% / 100% |

### 2.4 By category and style (all 120; accuracy)

| Category | n | A keyword | C shipped | B shipped judge | E alt judge |
|---|---|---|---|---|---|
| very-simple | 12 | 33% | 33% | 100% | 100% |
| simple-coding | 12 | 42% | 42% | 75% | 92% |
| moderate-coding | 14 | 100% | 93% | 93% | 100% |
| complex-coding | 10 | 60% | 90% | 90% | 90% |
| architecture | 8 | 88% | 100% | 100% | 100% |
| debugging | 12 | 75% | 83% | 92% | 92% |
| code-review | 8 | 75% | 75% | 88% | 100% |
| research | 12 | 42% | 50% | 75% | 75% |
| multi-file | 8 | 63% | 50% | 63% | 88% |
| ambiguous | 10 | 80% | 60% | 60% | 100% |
| context-dependent | 8 | 75% | 63% | 75% | 100% |
| explicit model in text | 6 | 33% | 50% | 83% | 83% |
| user style | 65 | 60% | 63% | 82% | 94% |
| brief style | 55 | 69% | 69% | 85% | 93% |

### 2.5 Where each one fails (holdout)

- **C, shipped (28 misses).** 22 are simple → moderate, which is the "SIMPLE needs a keyword" default, and the judge cannot lower it. Examples:
  - Read-only tasks: "Count TODOs", "Find definition", "Locate config", "Which version".
  - Trivial edits: "Add gitignore entry", "Make button grey".
  - Explicit requests: "Use haiku to summarise CHANGELOG.md" and "use the cheapest model" both went to Sonnet.
  - Plus five over-routes to Opus: "Retry with backoff", "Review migration file", "Perf hotspots", "Look into it", and "Update imports path" (8 file names → +4 → complex).
  - One complex task under-routed: "Stale balances".

  In the shipped hybrid, the judge was consulted on 59/120 and wanted a **lower** tier on 19 of them; all 19 were simple tasks, and all 19 verdicts were discarded by design.
- **E, alternative judge (4 misses, all moderate → simple).** "Write helper" (ISO date validation), "Dependency audit", "Perf hotspots" and "Rename across repo" (30 files). These are under-routes, the costly direction (weight 3 each). They are the main risk of letting the judge lower the tier: analysis and audit briefs that *read* like lookups.
- **B, shipped prompt alone.** Over-routes 4 moderate → complex and keeps 6 simple → moderate (its "answer the higher one" bias).

## 3. Cost and latency

### 3.1 Judge calls (REAL; 120 calls per prompt)

| | Shipped prompt (B/C/D) | Alternative prompt (E–H) |
|---|---|---|
| Input tokens / call | 288 | 409 |
| Output tokens / call (mean) | 7.4 (median 4, max **290** with `maxTokens: 5`) | 53.5 (median 5, max 346 with `maxTokens: 8`) |
| Cost / call (Haiku 5.5, $0.10 / $0.50 per MTok) | **$0.000033** | **$0.000068** |
| Latency median / p90 / max | 1,590 / 4,714 / 15,008 ms | 1,986 / 8,857 / 15,002 ms |
| **Timeouts (15 s, aborted)** | **8 / 120 (6.7%)** | 8 / 120 (6.7%) |
| Unreadable answers | 0 | 1 ("Sonnet low": it named a model) |

- **Output is not capped by `maxTokens`.** The billed output exceeds the cap; replies with more than 8 output tokens took a median of 2,970 ms against 1,491 ms for the rest. Haiku 5.5 thinks adaptively by default (effort `medium`), and the router never sets `effort`. **HYPOTHESIS:** setting `effort: 'low'` removes most of the tail and the timeouts. Untested.
- **Added spawn latency.** C averages 1.3 s per spawn: the judge runs on 49% of spawns, with the 15-second tail included. A judge on every spawn (B/E) averages 2.8–3.4 s. That is small beside a subagent's runtime, but the 15 s timeouts are not.
- Prior Phase 2 (30 calls) saw a max of 3.2 s. These 240 calls ran sequentially in one session; whether load or rate-limiting inflated the tail is unknown.

### 3.2 Judge cost against routing value

- **Judge cost.** One judge call costs about $0.00003–0.00007.
- **Value of one correct routing.** It changes the price of the subagent's whole fixed context. The installed copy's live entry wrote 38,817 cache tokens. At 1-hour cache-write prices (2× input) that is about **$0.155 on Sonnet and $0.008 on Haiku**.
- **Ratio.** One avoided Sonnet-for-Haiku misroute pays for about **4,700** judge calls. Classifier cost is not a reason to gate the judge; latency is the only real cost.

### 3.3 Is routing saving money?

- **What the router does on this dataset.** With no router, your Sonnet session runs every subagent on Sonnet. Relative to that, the shipped hybrid spends **124% (holdout)**: it costs more. It sends complex tasks to Opus, which is 2×, and almost never reaches Haiku.
- **Why the ceiling is low.** Even *perfect* routing on this dataset spends 96.7% of all-Sonnet. Haiku's savings on 40 simple tasks are cancelled by Opus's surcharge on 34 complex ones.
- **Two jobs.** Routing is a **quality-allocation** tool (Opus where it matters) and is only a **cost** tool when the real task mix is dominated by simple work.
- **The mix is unknown.** The real mix of your subagent traffic is not measured: the installed history holds one routed entry.

### 3.4 Keyword classifier latency

Median 15 µs, max 2.5 ms (first call, JIT warm-up). Negligible.

## 4. Limitations

1. **One labeller.** The labels are the auditor's judgement, written before any run, but not independently double-labelled. Borderline items (for example "Write helper", "Rename across repo") could reasonably take the neighbouring tier.
2. **Shared rubric bias (important).** The alternative judge prompt (E–H) encodes the same rubric used to write the labels: "cheapest reliable tier; read-only work is simple". That favours E. The comparison that does **not** have this bias is **C vs B**: the *shipped* judge prompt alone beats the shipped hybrid (85% vs 65%, p = 0.0015, spend 101% vs 124%). The conclusion that the hybrid combination hurts does not depend on the auditor's prompt.
3. **Classification, not task success.** Nothing here runs the routed subagents. Whether Haiku *succeeds* on brief-style read-only tasks was not measured. PRIOR T4 saw one main-loop Haiku quality failure in 4 tries on a spelling task.
4. **Synthetic prompts.** The dataset is written, not sampled from real Claude Code traffic. Real briefs are often longer and include repository-specific context.
5. **Small samples.** Dev n=40 was too small for model selection (§2.2). Holdout n=80 supports large effects (C vs E, C vs B) but not small ones.
6. **One session, one time window, no `effort` setting.** The latency tail may vary.
7. **Spend index.** It is price-ratio based (input prices), not measured per-task execution cost.

## 5. Reproduction

```bash
npx tsc src/classifier.ts src/config.ts src/llm.ts src/router.ts --outDir <build> --module commonjs --target es2023 --strict --skipLibCheck
```

```bash
node audit/run-keyword.cjs <build> audit/results-keyword.json
```

```bash
node audit/run-judge.cjs audit/judgebench audit/results-judge.jsonl
```

```bash
node audit/analyze.cjs
```

```bash
node audit/probe-collisions.cjs <build>
```

`run-judge.cjs` makes about 240 real Haiku calls (about $0.01). `audit/judgebench/hooks/current.ts` is generated from compiled `src/llm.ts` and was byte-checked against it before the run.
