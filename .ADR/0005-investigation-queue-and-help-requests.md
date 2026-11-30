# 0005. The investigation queue lives in the `runs` table, and a help request ends the turn

- Status: Accepted
- Date: 2026-11-17, revised 2026-11-18

## Context

Each new signature becomes a Claude session that can take minutes and spends the engineer's plan. A bad deploy can produce dozens in one tick.
The queue has to survive the app closing, and a resumed investigation has to keep the same permissions.
An investigation can also get stuck for lack of context, access or a decision, and the engineer may take hours to answer.

## Decision

1. **The queue is the `runs` table.** A run is created as `queued` when the tick finds the signature; there is no in-memory queue, so queued runs continue after a restart.
2. **Priority.** `-1` for the board's **Investigate** button, `0` for the first `max_new_signatures_per_tick` of a tick, `1` for the overflow. Oldest first within a priority.
3. **Concurrency.** At most `LITE_MAX_INVESTIGATIONS` runs (default 2) are `running`. Runs waiting for the engineer do not take a slot.
4. **Usage limit.** When Claude reports a `rate_limit_event` with status `rejected`, the queue stops starting runs for 15 minutes.
5. **Flags are built at start time** from the current YAML and catalog and stored in `runs.launch_spec`, so every resume uses the same flags. If they cannot be built, the run fails with the reason.
6. **Fixed flags.** `--permission-mode manual` and `--permission-prompts none`, because nobody is watching. Pipeline and Lite lists for `--allowedTools`, `--add-dir` and `--mcp-config` are merged.
7. **One open investigation per signature.** The tick does not queue another while one is `queued`, `running` or `waiting_human`.
8. **Verdicts move the signature.** `bug` and `inconclusive` → `triaged`; `not_a_bug` and `duplicate` → same-named states; a linked ticket → `ticketed`; no verdict → back to `new`. Verdicts never override states the engineer chose, like `ignored` or `resolved`.
9. **Help requests end the turn.** Claude calls `request_human`; the tool stores the question, moves the run to `waiting_human` and tells Claude to end its turn. macOS notifies, and the menu bar counts waiting runs. The engineer's answer resumes the session with `--resume`.
10. **`needs_attention`** also covers ending by `--max-turns` or `--max-budget-usd` and 10 minutes without events.

## Alternatives considered

- **In-memory queue.** Loses pending signatures on close, and the board would show `investigating` with no run.
- **Store flags when the run is created.** A catalog fix would not apply to what is already queued.
- **A tool that blocks until the human answers, or `AskUserQuestion`.** Hits MCP timeouts and keeps a `claude` process alive for hours; `AskUserQuestion` is removed with `--permission-prompts none`.

## Consequences

- The board and the runs list read the same state, and the app can close at any moment.
- No `claude` process sits idle waiting for a human; the answer arrives in the same session with full context.
- Verified with the real CLI: `--json-schema` rejects the `$schema` field Zod generates, so it is removed.
