# 0002. Claude Code through the headless CLI, isolated from the user's configuration

- Status: Accepted
- Date: 2026-11-17

## Context

Lite must use the Claude Code already installed and signed in on the engineer's machine, with the MCP servers, skills and `CLAUDE.md` they already have.
The Agent SDK documentation says third-party products cannot offer claude.ai login without Anthropic's approval, and many engineers use a subscription login.
The user's hooks, on the other hand, run in every session, flood the event stream and can inject instructions that make no sense in an unattended investigation.

## Decision

- **Each run is a `claude -p` process** with `--output-format stream-json --input-format stream-json --verbose`.
- Lite generates the session ID (`--session-id`) and resumes with `--resume <id>`. Sessions are named `<pipeline> · <date time>` with `--name`.
- The final verdict is validated by `--json-schema` and read from `structured_output` in the `result` event. Limits use `--max-turns` and `--max-budget-usd`.
- The code talks to Claude through a `ClaudeRuntime` interface (`start`, `send`, `interrupt`, `resume`, event stream), so moving to the Agent SDK later only touches the adapter.
- **Lite never writes to `~/.claude/settings.json`** or any other user configuration. Everything goes in flags per session: `--mcp-config`, `--append-system-prompt-file`, `--settings`, `--add-dir`, `--allowedTools`.
- Pipeline runs pass `--settings '{"disableAllHooks":true}'` unless the pipeline sets `investigation.user_hooks: true`. Lite uses neither `--bare` nor `--strict-mcp-config`, so it keeps the user's MCP servers, skills and `CLAUDE.md`.
- Session state comes from `system/session_state_changed` events, not hooks. `rate_limit_event` drives the queue's usage pause (ADR 0005).

Verified on 2026-11-17 with Claude Code 2.1.327: structured output in the stream, the imposed session ID, the session title and resuming with context.

## Alternatives considered

- **Agent SDK pointing at the installed CLI.** Gives `canUseTool` and live MCP control, but runs into the login policy, and the CLI already covers what Lite needs.
- **The Anthropic API with our own tool loop.** Would lose the engineer's MCP servers, skills and `CLAUDE.md`, and require an API key.
- **Interactive terminal with node-pty.** The board, verdicts and state need structured events.
- **Managed hooks in `~/.claude/settings.json`, or `--bare`.** The first touches global user configuration; the second loses MCP servers, skills and the subscription login.

## Consequences

- Lite depends on the `stream-json` format; the parser ignores unknown event types. The minimum CLI version is checked at startup.
- Uninstalling Lite leaves nothing behind in the Claude Code configuration.
- Hooks the engineer relies on do not run in investigations unless the pipeline turns them on.
