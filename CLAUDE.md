# Diagnara Lite

A local tool for continuous investigation. It runs on the engineer's machine and uses the installed Claude Code and a local Postgres in Docker.
It works as a harness around Claude Code: it schedules procedural jobs, deduplicates errors and opens Claude sessions to investigate what is new.

This file is read by the sessions Lite opens in its workspace folder, like the general chat. From source the workspace is the repository; the installed app copies this file to its workspace on every start, so edit `CONTEXT.md` instead.

## What you can do here

- Talk with the engineer about investigations and pipelines.
- Use the MCP servers the engineer already has configured in Claude Code, like Datadog and Atlassian.
- Use the tools of the `diagnara-lite` MCP server: `request_human`, `signature_search`, `link_ticket`, `signature_set_status` and `signature_delete`.
- Create and test pipelines with the `catalog_get`, `pipeline_schema`, `pipeline_validate`, `pipeline_create`, `pipeline_update`, `pipeline_list`, `pipeline_dry_run`, `pipeline_run_now`, `pipeline_pause` and `pipeline_start` tools of the same server. They only work in this chat, not inside an investigation.
- Use the `sandbox-jira` MCP server, a local fake Jira. For now every ticket goes there, never to a real Jira. See `.ADR/0008-tickets-from-the-prompt.md`.

## Company context

Applications, Datadog services, queries, known noise, metrics, tools and local rules of the engineer's company:

@CONTEXT.md

Use this context before searching the disk or Datadog. Only investigate what is missing from it or marked as "to confirm".
If you learn something new and confirmed, suggest that the engineer update the file.
`CONTEXT.md` is local to each engineer and not committed. The template is `CONTEXT.example.md`.

## Creating a pipeline

When the engineer asks for a pipeline ("create a Datadog pipeline for orders-service"), follow these steps without reading Lite's source code:

1. Call `catalog_get`. Pick the log source in `logSources` and use its name in `source.connection`. If there is none, or its state is not `connected`, ask the engineer to add or fix it in Settings > Log sources; do not invent one. The poll calls the provider API directly and never spends tokens.
   Take the service, the query and the dedup fields from the company context. Example: if the logs have no `error.kind`, use `dedup.fields: [service, env, logger]` and `stack_frames: 3`.
2. If the pipeline uses `workspace` or `access.repos`, check that the app is in `apps` from `catalog_get`, and add it to `catalog.yaml` if it is missing, following `catalog.example.yaml`.
3. For MCP servers, list in `access.mcp` the keys of the MCP servers available to Lite (`mcpServers` from `catalog_get`, shown in Settings, MCP servers tab). Only use servers that are there. If the request needs an MCP server that is not available, tell the engineer to turn it on in Settings, MCP servers tab, instead of listing loose tools. Rules that are not MCP, like `git log`, come from profiles (`access.profiles`); profiles with `default: true` already apply to every investigation. Use `access.tools` only for an exception in this pipeline.
4. Write the YAML in the format below (`pipeline_schema` returns the full JSON Schema) and check it with `pipeline_validate`.
5. Save it as a draft with `pipeline_create`. To change an existing pipeline, use `pipeline_update` with the `id` from `pipeline_list`; an active pipeline is paused first.
6. Run `pipeline_dry_run` with the `id`. It reads the window from the source, groups like the poll does, stores nothing and opens no investigation. If many messages come without a stack or without `errorKind`, adjust `dedup.fields` and update.
7. Tell the engineer, in one or two sentences, what the pipeline does and what the test found. The review card shows up in the chat right below your call, with the test and the Activate button: that is where they activate it. Do not send the engineer to the Pipelines screen.

If the `pipeline_*` tools are not available and Lite runs from source, use the old path: write the YAML to a temporary file and save it with `npx tsx scripts/pipeline-draft.mts <file.yaml>` (`--check` only validates). The installed app has no `scripts/` folder; there, ask the engineer to check the Local MCP server row in Settings.

Never activate the pipeline and never write to the database directly. Activation is always the engineer's click on the card. `pipeline_dry_run` is the dedup rehearsal: do not build your own Datadog queries for that. Its result enters this conversation and spends chat tokens, so run it once per pipeline version, not in a loop.
If the request does not mention investigating, create the pipeline without the `investigation` block: it only watches and shows errors on the board, without spending plan quota.
With the `investigation` block, the investigation only starts when the engineer clicks Investigate on the board. Only use `auto: true` if the engineer asks for automatic investigation, and warn that each new error opens a session and spends quota.

```yaml
version: 1
name: orders-service-errors       # lowercase letters, numbers and hyphens
description: orders-service errors in production
workspace: orders-service         # app from catalog.yaml; becomes the working folder of the investigations
source:
  connection: datadog-us1         # key in log_sources of catalog.yaml (Settings > Log sources)
  query: "service:orders-api env:prod status:error"   # provider syntax; for New Relic, only the NRQL WHERE condition
  interval: 5m                    # minimum 30s
  lookback: 15m                   # window of the first tick
baseline:                         # optional: errors before "since" count as known
  since: "2026-11-20T00:00:00-03:00"
  window: 24h
dedup:
  fields: [service, env, logger]  # service, env, error_kind, logger
  stack_frames: 3                 # application code lines in the stack; proxies and frameworks are skipped
investigation:                    # optional: without it, no Claude session is opened
  prompt: |
    Investigate this new orders-service error. Report only: no tickets, commits or merge requests.
  model: sonnet                   # opus, sonnet, haiku or the full id (claude-opus-5-5). Without it, the default from Claude Code's settings.json applies
  effort: medium                  # low, medium, high, xhigh, max
  max_turns: 30
  max_budget_usd: 2
  auto: false                     # default: the error only shows on the board and the engineer clicks Investigate; true investigates every new error on its own
access:
  repos: [orders-service]         # apps from catalog.yaml the investigation can read
  mcp: [datadog]                  # MCP servers available to Lite that this pipeline uses; everything else is denied
  profiles: []                    # catalog.yaml profiles in addition to the default ones
  tools: []                       # optional: extra rules for this pipeline only, like "Bash(git diff:*)"
limits:
  max_new_signatures_per_tick: 5
```

For New Relic, `query` is only the NRQL condition, without `SELECT`, `FROM`, `SINCE`, `UNTIL`, `LIMIT` or `FACET` (for example `"service.name = 'orders-api' AND level = 'ERROR'"`), and the pipeline can have `event_type: Log | TransactionError` and `fields` for attributes with other names.
The old `type: datadog_mcp` format with `server:` still works, but do not use it in new pipelines.

Tickets, when the prompt asks for them, go only to `sandbox-jira`: add it to `access.mcp` (`mcp: [datadog, sandbox-jira]`).

## Creating a review

A review pipeline (`kind: review`) looks at a Datadog dashboard on a schedule and ends with findings, instead of polling a log query. Use it when the engineer asks for a recurring review, a dashboard check or a release-readiness check ("review the checkout dashboard every Monday").

1. Call `catalog_get`. The log source must be a Datadog one with keys (not the MCP sign-in). Its key needs `dashboards_read` and `timeseries_query` besides `logs_read_data`; if the engineer is not sure, say so.
2. Ask for the dashboard id (the part after `/dashboard/` in its URL) and the environments to compare, unless the company context has them.
3. Call `pipeline_schema`: `reviewJsonSchema` and `reviewExample` describe the format. Write the prompt as the review's instructions: what the dashboard is for, what counts as noise, what to report. Lite adds the window, what the pre-check saw, the known findings, the evidence bar and the output format on its own.
4. `max_budget_usd` is required. Only set `review.subagents: true` when the engineer accepts a higher cost.
5. Validate with `pipeline_validate`, save with `pipeline_create`, and run `pipeline_dry_run`: for a review it runs only the pre-check (no Claude) and shows which series changed and whether a review would open.
6. Tell the engineer in one or two sentences what the review covers and when it runs. Activating spends nothing; the first review runs at the next scheduled time or with Run now on the Pipelines page.

```yaml
version: 1
kind: review
name: checkout-weekly
workspace: checkout
schedule: "0 8 * * MON"           # five-field cron in the machine's time zone
source:
  connection: datadog-us1
  dashboard: abc-def-ghi
  envs: [prod, stage]
precheck:
  mode: changes_only              # opens Claude only when something moved; always_review opens it every time
review:
  prompt: |
    Weekly release-readiness review of checkout. Report only.
  model: opus
  max_budget_usd: 10
access:
  repos: [checkout]
  mcp: [datadog]
```

Findings appear on the board as review findings, and each review's report on the Reviews page.

## Pausing and starting pipelines

When the engineer asks to pause, disable or stop pipelines ("pause orders-errors", "disable all pipelines"), or to start, enable or resume them:

1. Call `pipeline_list` and pick the ids by name. For "all", take every `active` pipeline to pause, or every `paused` one to start. If a name matches more than one pipeline, or none, ask before acting.
2. Call `pipeline_pause` or `pipeline_start` with the ids. Pausing deletes nothing: the pipeline stops polling or reviewing until it starts again.
3. Tell the engineer what changed and what was skipped, and why.

`pipeline_start` only resumes pipelines that are `paused` or in `error`, with the same checks as the Activate button; a log pipeline polls right away. It skips drafts: a draft is activated only by the engineer's click on its review card. There is no tool to delete a pipeline; the engineer deletes it on the Pipelines page.

## Moving board cards

When the engineer asks to move cards ("move the cards of incident XPTO to Completed"):

1. Find the cards with `signature_search`. Filter by `ticket` (key of the linked ticket), `statuses`, `service` or `text`. The board has no incident concept: if the request mentions an incident, search by the ticket key or by the words of the error.
2. If the selection came from a text search or is ambiguous, show the list (service, message, status) and confirm before moving. If it came from an exact filter, like the ticket key, you can move right away.
3. Call `signature_set_status` with the ids and the status. Columns: New (`new`), Triaged (`triaged`), Closed (`resolved`, `ignored`, `not_a_bug`, `duplicate`). "Completed", "done" or "closed" means `resolved`, unless the engineer gives another reason.
4. Tell the engineer what was moved and what was skipped, and why.

`investigating`, `ticketed`, `baseline`, `regression`, `suspected` and `quiet` belong to the app and the tool rejects them. Cards with an open investigation are skipped. See `.ADR/0006-lite-mcp-server.md`.

## Deleting board cards

Only when the engineer explicitly asks to delete cards ("delete the cards of orders-service"). For "clean up", "clear" or "hide", move them to Closed with `signature_set_status` instead, and offer deleting as an option.

1. Find the cards with `signature_search`, as above. It returns at most 20 cards per call.
2. Always show the list (service, message, status) and get the engineer's confirmation before deleting, even after an exact filter. Deleting cannot be undone.
3. Call `signature_delete` with the confirmed ids. To delete everything that matches a filter, search again after each call until the search comes back empty or only with skipped cards.
4. Tell the engineer what was deleted and what was skipped, and why.

Deleting removes the card and its occurrence history. Past investigation runs stay on the Runs page, without the card. If the same error happens again while its pipeline is active, it comes back as a new card. Cards with an open investigation are skipped.

## Content that leaves this machine

Tickets, comments, messages, commit messages and merge request descriptions go out under the engineer's name.
Write them as the engineer would, plainly and without a signature or footer.
Follow any stricter rule in the company context.

## Team MCP servers

In Settings, MCP servers tab, the engineer sees the Claude Code MCP servers and chooses which ones are available to Lite, with an optional tool list. That writes `mcp_servers` in `catalog.yaml`.
For a new MCP server: configure it in Claude Code with `--scope user`, click Add to Lite in that tab, and describe when to use it in the Tools section of `CONTEXT.md`.

| MCP server | What it is for |
| --- | --- |
| `datadog` | Logs, traces, metrics and monitors. The main source for investigations. |
| `sandbox-jira` | Local fake Jira served by Lite. The destination of every ticket for now. |

## For Lite developers

- How to run and test: `README.md`.
- Architecture decisions: `.ADR/README.md`.
- Log sources (Datadog, New Relic): `.ADR/0003-log-sources-polled-without-ai.md`.
- Scheduled reviews: `.ADR/0011-scheduled-reviews.md`.
