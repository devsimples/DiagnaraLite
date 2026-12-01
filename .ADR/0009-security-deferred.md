# 0009. Security hardening is deferred to a second phase

- Status: Accepted, risk taken
- Date: 2026-11-17

## Context

The proof of concept has to prove the continuous investigation flow first.
This ADR records what was left out, so it is not forgotten.

## Decision

Not in the POC:

- Redacting PII and secrets from logs before they reach the model.
- Guaranteed read-only database access. Today it depends on how each database MCP server is configured.
- Authentication on Lite's local MCP server. It only listens on `127.0.0.1`.
- A credential vault. Log source keys and OAuth tokens are encrypted with `safeStorage`; nothing else is stored.
- Auditing Claude's actions beyond the events stored in `run_events`.

## Consequences

- Logs with sensitive data reach the model, as they would if the engineer used Claude Code by hand.
- Any local process can call Lite's MCP server while the app runs.
- Lite should not be used where compliance rules apply until this phase is done.
- `run_events` keeps everything Claude read and wrote; the local database is sensitive.
