# 0006. Lite's own MCP server is the interface between Claude and the app

- Status: Accepted
- Date: 2026-11-17, revised 2026-11-30

## Context

Claude needs to talk back to Lite: create pipelines from the chat, look up known signatures, ask the engineer for help, record tickets and move board cards.
Because Claude runs through the CLI, there are no in-process tools as in the Agent SDK.

## Decision

- Lite serves an MCP server named `diagnara-lite` over Streamable HTTP on `127.0.0.1` (`LITE_MCP_PORT`, default 47823), built with `@modelcontextprotocol/sdk`.
- Every session Lite starts gets a temporary `--mcp-config` with it, added to the user's own MCP servers. Pipeline sessions send `X-Lite-Run-Id` so tools know which run they belong to.
- **Pipeline tools** (general chat only): `catalog_get`, `pipeline_schema`, `pipeline_validate`, `pipeline_create`, `pipeline_update`, `pipeline_list`, `pipeline_dry_run`, `pipeline_run_now`, `pipeline_pause`, `pipeline_start`. Claude never activates a draft; the engineer clicks Activate on the review card. `pipeline_pause` and `pipeline_start` take a list of ids and act when the engineer asks in the chat, because both are reversible: pause only touches `active` pipelines, and start only resumes `paused` or `error` ones, with the same checks as Activate. Missing pipelines, drafts and pipelines already in the target state are skipped and reported. There is deliberately no delete tool.
- **Investigation tools:** `signature_search`, `signature_get`, `request_human` and `link_ticket`.
- **`signature_set_status`** (general chat only) moves board cards in bulk, but only to the statuses an engineer chooses: `new`, `triaged`, `resolved`, `ignored`, `not_a_bug`, `duplicate`. `investigating`, `ticketed`, `baseline` and `regression` belong to the app. Cards that are missing, already there or under investigation are skipped and reported. `signature_search` filters by `statuses` and `ticket` to find them.
- **`signature_delete`** (general chat only) deletes board cards in bulk when the engineer explicitly asks, after confirming the list. The card and its hits go; runs keep their history with `signature_id` set to null. Cards that are missing or under investigation are skipped and reported, and the delete is serialized with Investigate so a run cannot start for a card being deleted. A deleted error that happens again comes back as a new card, because its fingerprint is gone.

## Alternatives considered

- **A stdio MCP server per session.** Each process would have no access to the app state.
- **Files as a channel.** Fragile, and without input validation.
- **An incident concept on cards.** The ticket key already groups the cards of one problem.

## Consequences

- The tools are Lite's API for Claude; changing them means updating `CLAUDE.md` and `prompts/`.
- The server is reachable by any local process until it gets authentication (ADR 0009).
