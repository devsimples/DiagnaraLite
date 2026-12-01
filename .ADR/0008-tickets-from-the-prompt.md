# 0008. Claude files tickets when the prompt asks, starting with a local sandbox Jira

- Status: Accepted
- Date: 2026-11-17, revised 2026-11-19

## Context

The engineer wants the pipeline prompt to say what happens at the end, like "create a Jira ticket if it is a bug".
Lite should not store tracker credentials, and duplicate tickets are the biggest risk of a tool that runs on its own.
A tool that files tickets by itself also has to earn trust before it writes to a tracker the whole company sees.

## Decision

- **Claude files the ticket inside the run**, with the MCP server the pipeline allows, only when the prompt asks for it.
- **Duplicate check first.** It calls `signature_search` and searches the tracker for open tickets about the same error; if one exists, it comments instead of creating.
- **`link_ticket` records the result.** Only `link_ticket` stores the key and moves the signature to `ticketed`. If the verdict says a ticket was created or commented on and `link_ticket` was not called, the run becomes `needs_attention`.
- **Tickets are written for the engineers who will fix them**: what happens, impact, probable cause, evidence and suggested fix, plainly and without a tool signature.
- These rules live in `prompts/lite-session.md`, attached to every run, not in each pipeline prompt.
- **For now the tracker is `sandbox-jira`**, a fake Jira served by Lite at `/sandbox-jira/mcp` with `search_issues`, `get_issue`, `create_issue` and `add_comment`, stored in Postgres (`CHK-1`, `sandbox://CHK-1`). Moving to a real Jira means changing `access.mcp` and the catalog's `ticketing`; the session rules do not mention the sandbox.

## Alternatives considered

- **Drafts approved by a human.** Safer, but goes against the automation the prompt asks for. A possible future mode.
- **Lite calls the Jira API itself.** Would need Jira credentials in Lite.
- **A test project in the real Jira.** Still visible to the company.

## Consequences

- A wrong verdict can become a ticket; confidence and ticket text show on the board so the engineer can correct them.
- Sandbox tickets do not sync anywhere and stay in the local database after switching to a real tracker.
