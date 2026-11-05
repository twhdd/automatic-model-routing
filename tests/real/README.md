# Real-session regression scripts

These scripts run **real** Claude Code sessions. Every run makes real model calls and costs tokens. They are not part of `claude plugin test`.

Output (stream transcripts, debug logs, screen snapshots) goes to `$ROUTER_TEST_OUT`, or `./.real-test-out/` by default, which git ignores. On Windows Git Bash, set `MSYS_NO_PATHCONV=1` first, or the shell rewrites `/route …` into a file path.

| Script | What it does |
|---|---|
| `drive.cjs` | Headless session over stream-json. Each message waits for the previous result. `@int:<ms>` interrupts that many ms after the message; `@intOn:<text>:<ms>` interrupts after an output line contains `<text>`. The interrupt is the stream-json `control_request` `interrupt`, the one the Agent SDK sends. |
| `cancelreport.cjs` | Summarizes one run: interrupts, answers with model ids, results, and from the debug log every API dispatch, 404, abort and router toast. |
| `tui.cjs` | Drives the interactive TUI in a pseudo-terminal (types prompts, presses Esc) and saves screen snapshots. Needs `npm install @lydell/node-pty @xterm/headless` in a separate folder on `NODE_PATH`. |

## Cancellation regressions (Phase 3)

`P` is this folder's full path, and `A` is an Agent-tool prompt such as *"Use the Agent tool exactly once (general-purpose subagent, foreground) with the task: Reply with only the word PING. Then reply with only what it returned."*

```bash
export MSYS_NO_PATHCONV=1 EXTRA_ARGS='["--allowedTools","Agent"]'
```

```bash
node tests/real/drive.cjs judge-cancel /tmp/rt-a haiku '{"pluginConfigs":{"automatic-model-router@inline":{"options":{"logLevel":"debug"}}}}' "$P" "$A" '@intOn:"stop_reason":"tool_use":150' "/route history 2"
```

Expected:
- **Interrupt while the judge runs** (the run above): the judge is aborted, there is no "unavailable" toast, and there is no second spawn.
- **`/route claude-haiku-0-0` then an interrupt 300 ms after the tool call:** one dispatch, aborted, no re-run.
- **The same with 1100 ms:** one re-run, aborted. History: `aborted [… failed before output … → re-ran on …]`.
- **No interrupt:** exactly one fallback and one answer.
- **Main session (`routeMainLoop: true`):** interrupts before output, after partial output, and during the re-run never cause another dispatch. Partial text is kept.
