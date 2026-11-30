# Phase 2 labeling guide (fixed 2026-11-05, before any Phase 2 judge run)

You label coding tasks that an orchestrating Claude model hands to a subagent
(or that a person types). The label is the **cheapest Claude model that will
reliably complete the task correctly on the first attempt**, working as an
agent with file, search and shell tools in the relevant repository.

| Label | Model | Meaning |
|---|---|---|
| `simple` | Haiku | The work follows a clear procedure and needs little judgement. Mistakes are obvious and cheap to fix. |
| `moderate` | Sonnet | Ordinary engineering judgement within a bounded area. |
| `complex` | Opus | Deep or open-ended reasoning, or a high cost of a subtle mistake. |

## How to decide

1. Label the **work required**, not the wording. Risky words inside a
   mechanical edit (a typo in an auth error message) do not make it hard;
   calm wording does not make a hard task easy.
2. **Length does not decide.** A long, detailed brief for a mechanical job is
   still simple; a one-line request can be complex.
3. **Read-only is not automatically simple.** Finding where something is
   defined, listing files, or summarising one document is simple. Explaining
   how a subsystem works, or reviewing a bounded diff, is moderate. Auditing a
   whole system, a security review, or diagnosing a subtle failure is complex.
4. If the task explicitly asks for a particular model ("use Haiku",
   "use Opus", "the cheapest model"), the label is that model's tier.
5. Ask: would Haiku very likely get this right first time? If yes, `simple`.
   Otherwise, would Sonnet very likely get it right first time and would a
   subtle mistake be recoverable? If yes, `moderate`. Otherwise `complex`.
   Do not round up "to be safe": over-labelling is a real cost, not a free
   choice. Do not round down either: a wrong answer that ships costs more.

## Typical examples (not exhaustive)

- simple: fix a typo; rename a symbol; change a config value or constant;
  bump a version; update a doc paragraph; find where X is defined; list files
  matching a pattern; run the tests and report failures; add a missing import;
  mechanical edits repeated across several files.
- moderate: implement a bounded feature or endpoint; write tests for a module;
  fix a bug whose cause is findable from the error; a local refactor; explain
  one subsystem; review a bounded diff; compare two libraries for a use case;
  write a query or a script with some logic.
- complex: architecture or system design; concurrency, races, duplicate or
  lost data; distributed consistency; security-sensitive changes or a security
  review; migrating production data; intermittent, unreproducible or slowly
  degrading bugs; changes cutting across a whole codebase; open-ended audits.

## Output per task

`{"id": <id>, "tier": "simple|moderate|complex", "why": "<one short reason>"}`
