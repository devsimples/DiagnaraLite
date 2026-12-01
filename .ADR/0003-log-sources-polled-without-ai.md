# 0003. Log sources are polled through the provider API, never through the model

- Status: Accepted
- Date: 2026-11-17, revised 2026-11-21 and 2026-11-30

## Context

Watching a service for hours only makes sense if watching is free. The poll runs every few minutes, and almost every tick finds nothing new.
The first version polled Datadog as an MCP client of the same server Claude Code uses, calling `execute_code` with a fixed script. That failed when the engineer only had Datadog as a claude.ai connector (reachable only through Claude), when the organization did not allow dynamic client registration, and for companies on other log tools like New Relic.

## Decision

- **The poll never spends tokens.** Tick, baseline, connection test and retries call the provider API directly, with no `claude` process. An architecture test walks the poll's imports and fails if any reaches `src/main/claude`, `src/main/runs`, `src/main/investigations` or `child_process`.
- **A log source is a named entity.** The non-secret part lives in `log_sources` in `catalog.yaml`, and pipelines point to it with `source.connection`. Keys live in `secrets.json`, encrypted with Electron's `safeStorage` (macOS Keychain). The catalog rejects fields that look like keys, and the UI only shows a key's last four characters.
- **Settings > Log sources** adds, tests, edits and removes sources (removal is blocked while a pipeline uses one), with state, last poll and the pipelines that use each source.
- **Datadog:** `POST /api/v2/logs/events/search`, authenticated with a Personal Access Token (`auth: pat`, the default) or an API key plus an application key, all with `logs_read_data`.
- **New Relic:** NerdGraph with NRQL and a user key. The pipeline writes only the `WHERE` condition; Lite builds the window, order and `LIMIT MAX`, and pages from the last `timestamp`.
- **Datadog MCP as an alternative.** The old `type: datadog_mcp` format still works: Lite reads the server from the Claude Code configuration, tries its headers, and on 401 runs its own OAuth login (dynamic registration, PKCE, refresh) with a loopback callback on `127.0.0.1:47824`.
- **Failure handling.** A rejected credential blocks the source until the engineer tests again or changes the key. Rate limits wait for the reset. Network errors do not block. Each source polls one request at a time, and notifies once per change to error.
- **Neutral client names.** The user agent is `log-poller/<version>` and the OAuth client is `Log Poller`, because organization admins see them in audit data.

## Alternatives considered

- **Poll through Claude with a small model.** Uses Claude Code's authentication, but spends quota on every tick and is not deterministic.
- **Only the Datadog MCP server.** Does not serve claude.ai-connector-only setups or other providers.
- **Read Claude Code's OAuth token from the Keychain.** Depends on Claude Code internals and touches another app's credential.
- **A `connections` table in Postgres.** Pipelines and the chat already read the catalog; two sources of names would drift.

## Consequences

- The engineer creates a key in the provider once.
- New providers come in as adapters with `poll` and `test`, without touching the poller.
- The New Relic attribute mapping has not yet been checked against a real account; `source.fields` covers accounts with different names.
