# Architecture Decision Records

Each file records one architecture decision: the context, what was decided, the alternatives that were rejected and the consequences.
Keep the list short: one ADR per decision area. Small revisions update the ADR and add a date; a real change of direction gets a new ADR that supersedes the old one.

## Index

| ADR | Decision |
| --- | --- |
| [0001](0001-local-desktop-app.md) | A local desktop app: Electron, TypeScript and Postgres in Docker, built by each user for macOS, Windows or Linux |
| [0002](0002-claude-code-through-the-headless-cli.md) | Claude Code through the headless CLI, isolated from the user's configuration |
| [0003](0003-log-sources-polled-without-ai.md) | Log sources are polled through the provider API, never through the model |
| [0004](0004-dedup-by-fingerprint-and-baseline.md) | Deduplication by procedural fingerprint and baseline |
| [0005](0005-investigation-queue-and-help-requests.md) | The investigation queue lives in the `runs` table, and a help request ends the turn |
| [0006](0006-lite-mcp-server.md) | Lite's own MCP server is the interface between Claude and the app |
| [0007](0007-explicit-permissions.md) | Permissions are explicit, derived from the prompt and the catalog |
| [0008](0008-tickets-from-the-prompt.md) | Claude files tickets when the prompt asks, starting with a local sandbox Jira |
| [0009](0009-security-deferred.md) | Security hardening is deferred to a second phase |
| [0010](0010-open-source-english-and-local-company-context.md) | Open source, in English, with company context kept local |
| [0011](0011-scheduled-reviews.md) | Scheduled reviews are a second pipeline kind, and their findings are signatures |

All are accepted. Each one describes the current state; when a decision is revised, its ADR says so in the date line.

## Template

```markdown
# NNNN. Short title, as an imperative or a statement

- Status: Proposed | Accepted | Superseded by NNNN | Rejected
- Date: YYYY-MM-DD
- Related: other ADRs

## Context
What problem or force led to the decision.

## Decision
What was decided, in a way that can be checked.

## Alternatives considered
Each alternative and why it was rejected.

## Consequences
What gets easier, what gets harder and what needs watching.
```
