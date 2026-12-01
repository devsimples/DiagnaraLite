# 0011. Scheduled reviews are a second pipeline kind, and their findings are signatures

- Status: Accepted
- Date: 2026-11-30
- Related: 0003, 0004, 0005, 0007, 0008

## Context

A log pipeline catches one thing: a new error log, which becomes a signature and maybe an investigation.
It misses degradation that writes no error (latency that grows tenfold, fallbacks that fire, a dead-letter queue that fills up), and it never looks at the system as a whole.
Teams already answer that with a weekly review of a dashboard: compare it with last week, prove or rule out each hole against code, and carry the known ones forward so nobody investigates them from scratch.
Done by hand or by a standalone skill, that review keeps its own ledger of findings, which drifts from the board, and spends a full Claude session even on weeks where nothing moved.

## Decision

- **A second pipeline kind, `kind: review`.** Same table, same catalog, same `access` block and the same chat tools; `kind` picks the schema. A review has a `schedule` (five-field cron in the machine's time zone), a `window`, a `source` with a Datadog `dashboard` and `envs`, a `precheck` block and a `review` block with the prompt and a required `max_budget_usd`. Log-only blocks (`query`, `dedup`, `baseline`, `investigation`) are refused. Log pipelines are unchanged.
- **The pre-check never spends tokens**, like the poll (ADR 0003). Lite reads the dashboard (`GET /api/v1/dashboard/{id}`), runs each metric widget query per environment for the review window and the window before it (`GET /api/v1/query`), and counts the logs of each open finding (`POST /api/v2/logs/analytics/aggregate`), with the keys of the log source. Log widgets are not compared: outside production most info logs are dropped before indexing, so log counts mislead. The architecture test covers `src/main/reviews/precheck.ts` too.
- **Claude only when something moved.** With `precheck.mode: changes_only` (the default) a session opens on the first review, when a series moves past both thresholds (relative and absolute), when a query breaks, or when a closed finding comes back. Otherwise the review ends as `skipped_no_changes`, at no cost and without a notification.
- **A finding is a signature** with `kind: finding` and the fingerprint `finding:<pipeline>:<id>`, where `id` is a slug of the mechanism that Claude reuses across reviews. Findings land on the same board, keep status, ticket and history, and become `regression` when a resolved one comes back. Two statuses are added: `suspected` (part of the evidence is missing) and `quiet` (the finding's query went silent and its fix version is known). A status the engineer chose is never overwritten.
- **The evidence bar is enforced by Lite, not only asked for.** The session ends with a structured result (`--json-schema`). A finding claimed as `proven` needs real samples, a reason it is not an expected failure, a mechanism (file and line, or a proven divergence), a blast radius and a build check; Lite lowers it to `suspected` and records what was missing. `ruled_out` items are reported and create no signature.
- **Each finding carries its recheck query**, which the next pre-check runs. That is how known findings are carried forward and how `quiet` and `regression` are decided without Claude.
- **One session per review.** Lite does not orchestrate several processes. `review.subagents: true` adds Claude Code's `Agent` tool to the allowed rules, and subagents inherit the session's access.
- **Schedule.** A review is due when the latest scheduled time is after the last review, or after the activation. Missed times collapse into one review whose window starts where the last covered review ended, capped by `window.max`. Activating spends nothing; Run now starts one at once. One review per pipeline at a time, and one review session at a time overall.
- **Output stays local.** Lite writes `REPORT.md`, ticket drafts and the session's attachments (such as dry-run repair scripts) to `<userData>/reviews/<pipeline>/<date>`; names that would leave that folder are skipped. The session itself gets no write access. Tickets follow ADR 0008. A notification goes out when a review finishes or fails.
- **Proposed noise needs a human.** The review proposes automation tenants or users; the Reviews page lists them and the engineer adds the ones they agree with to the known noise in `CONTEXT.md`.

## Alternatives considered

- **A separate ledger file, as standalone review skills keep.** A second source of truth beside the signatures, with no board, no `signature_search` and no ticket link.
- **Orchestrating one run per investigator.** More control over cost per worker, but duplicates what Claude Code subagents do and complicates the run chat, help requests and resume.
- **Re-implementing alerting on raw metrics (thresholds or anomaly detection in Lite).** Datadog monitors already do that; the pre-check only decides whether a review is worth opening.
- **Comparing log widgets too.** Their counts depend on index exclusion filters and sampling, which makes week-over-week changes unreliable.

## Consequences

- The application key, or the personal access token, needs `dashboards_read` and `timeseries_query` besides `logs_read_data`. The log source test still checks only log search; a missing scope shows up as a failed review with the scope named.
- Reviews only work with Datadog log sources that use keys; New Relic dashboards and the MCP sign-in are not supported yet.
- A review with subagents can cost far more than an investigation, so `max_budget_usd` is required and `changes_only` is the default.
- If Claude renames a finding between reviews, a duplicate card appears. The prompt lists the known ids to make that rare.
- Template variables are substituted the way Datadog does for `$var` and `$var.value`; widgets built only from formulas over several queries are compared query by query.
