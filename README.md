<p align="center">
  <img src="resources/logo.png" alt="Diagnara Lite" width="120">
</p>

<h1 align="center">Diagnara Lite</h1>

<p align="center">
  Desktop app that watches for incidents, has Claude Code investigate each one once, and proposes fixes to cut MTTR.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-8143ec"></a>
  <img alt="Platform: macOS" src="https://img.shields.io/badge/platform-macOS-121721">
  <img alt="Status: POC" src="https://img.shields.io/badge/status-proof%20of%20concept-de9d16">
</p>

---

You ship a deploy, and then someone has to watch the logs, figure out which errors are new, dig into the code and write the ticket.
Diagnara Lite does that watching for you. It runs on your machine, uses the Claude Code you already have, and only wakes the model up when something new happens.

- **Polling costs no tokens.** A procedural job reads your logs from Datadog or New Relic through their APIs. No model is involved until there is a new error.
- **Each error is investigated once.** Every error becomes a fingerprint, so an error that fires 10,000 times is still one card. Errors that existed before the deploy go into a baseline and stay quiet.
- **Investigations are real Claude Code sessions.** Each one is named `<pipeline> · <date time>` and can be opened and continued in the built-in chat. A stuck investigation asks you for help, and you unblock it by answering.
- **It proposes fixes.** The verdict comes back with the probable cause, evidence and a suggested fix, ready to become a ticket.
- **No duplicate tickets.** Before filing, Claude searches the known signatures and the tracker, and comments on the existing ticket instead of opening a new one.
- **Pipelines are created by chatting.** Ask for "a pipeline that watches orders-api in production and opens a ticket when it finds a bug". Claude writes the YAML, dry-runs it against real logs, and shows you the permissions it needs before you activate it.
- **It's built to stay open for hours.** You get a bug board, macOS notifications and a menu bar icon.

> [!NOTE]
> Diagnara Lite is a proof of concept. It works day to day, but security hardening is deliberately deferred. Read [Security](#security) before pointing it at sensitive systems.

## How it works

```mermaid
flowchart LR
  subgraph Sources
    DD[Datadog]
    NR[New Relic]
  end
  subgraph Lite["Diagnara Lite (your machine)"]
    P[Poller<br/>no AI, no tokens] --> D[Dedup<br/>fingerprint + baseline]
    D -->|new signature| Q[Investigation queue]
    Q --> C[Claude Code session<br/>headless CLI]
    C <--> M[Lite MCP server<br/>request_human, signature_search, link_ticket]
    D --> B[(Postgres<br/>in Docker)]
    M --> B
    B --> UI[Board, chat, notifications]
  end
  DD --> P
  NR --> P
  C --> T[Ticket tracker]
  C --> R[Your repos and MCP servers]
```

1. **Poll.** Each pipeline polls a log source on an interval, with no model involved.
2. **Deduplicate.** Each error is reduced to a fingerprint made from the chosen fields, the normalized message and the top application stack frames. Proxy classes, line numbers, IDs, timestamps and IPs are stripped, so the same bug keeps the same fingerprint across instances and deploys.
3. **Investigate.** New signatures go into a queue that survives restarts, runs with limited concurrency and pauses when you hit your usage limit. Each investigation runs `claude -p` with only the repositories, MCP servers and tools the pipeline allows.
4. **Report.** Claude returns a structured verdict (`bug`, `not_a_bug`, `duplicate`, `inconclusive`) with confidence, evidence and a suggested fix, and files or comments on a ticket if the pipeline prompt asks for it.

Lite never writes to your Claude Code configuration. Everything it needs is passed as flags on each session.

## Integrations

### Log sources

Pipelines read logs straight from the provider's API, so polling never goes through Claude. Add a source in **Settings > Log sources**.

| Provider | Error pipelines | Scheduled reviews | Credentials | Details |
| --- | --- | --- | --- | --- |
| Datadog | Supported | Supported | Personal access token, API key with application key, or sign-in through the Datadog MCP server | Every site: US1, US3, US5, EU1, AP1, AP2, UK1, US1-FED. Reviews need a token or keys, not the MCP sign-in. |
| New Relic | Supported | Planned | User key and account ID | NRQL through NerdGraph, in the US, EU and JP regions. Reads `Log` or `TransactionError` events. |

A New Relic pipeline writes only the NRQL `WHERE` condition. Lite adds the window and the limit:

```yaml
source:
  connection: newrelic-us
  query: "service.name = 'orders-api' AND level = 'ERROR'"
  event_type: Log                  # or TransactionError
  fields:                          # optional: read a field from another attribute
    service: service.name
```

### MCP servers for investigations

An investigation gets only the MCP servers its pipeline lists in `access.mcp`, and only from those declared in `catalog.yaml`. The servers come from your Claude Code setup, except the two that Lite runs itself.

| Server | Provided by | What it does |
| --- | --- | --- |
| Lite MCP | Lite, on `127.0.0.1` | `request_human`, `signature_search` and `link_ticket` in every session. The general chat also gets the pipeline and board tools. |
| `sandbox-jira` | Lite, stored in Postgres | Fake Jira for tickets: search, read, create and comment |
| Datadog MCP | Your Claude Code | Logs, traces and metrics while investigating |
| Others | Your Claude Code | Any server you declare in `catalog.yaml`, such as a read-only database |

### Ticket trackers

| Tracker | Status |
| --- | --- |
| `sandbox-jira` (local) | Supported |
| Jira through the Atlassian MCP | Planned. It means swapping the MCP server in `access.mcp` ([ADR 0008](.ADR/0008-tickets-from-the-prompt.md)). |

### AI providers

| Provider | Status |
| --- | --- |
| Claude Code | Supported |
| GitHub Copilot CLI | Planned. Settings detects it, but it cannot run sessions yet. |

## Requirements

- macOS
- Node 22 or newer
- Docker Desktop
- [Claude Code](https://docs.claude.com/en/docs/claude-code/overview) 2.1.259 or newer, signed in (`claude --version`)

## Quick start

```bash
git clone https://github.com/devsimples/DiagnaraLite.git
cd DiagnaraLite
./start.sh
```

`start.sh` checks Node, Claude Code and Docker, opens Docker Desktop if needed, installs dependencies, starts Postgres and opens the app. It works from any folder.

```bash
./start.sh --prod    # build and open the compiled app
./start.sh --check   # only run the checks and start Postgres
```

Without the script:

```bash
npm install
npm run dev
```

The app starts Postgres from `docker-compose.yml` and applies the migrations by itself.
The Settings screen shows the state of Claude Code, Docker, the database, the local MCP server, the log sources and the catalog.

## First run

1. **Add a log source.** In **Settings > Log sources**, pick Datadog or New Relic, paste a key and click **Test**. Keys are encrypted with the macOS Keychain and never written to the catalog. For Datadog, a Personal Access Token with `logs_read_data` is the simplest option.
2. **Describe your company.** Open **Company context** (the book icon). Fill in `CONTEXT.md` with your applications, services, queries and known noise, and point `catalog.yaml` at your local repositories. Both files start from the committed examples and stay on your machine.
3. **Create a pipeline.** Ask in the chat, or start from the template in **Pipelines**. Review the card, then click **Activate**.

Without an `investigation` block, a pipeline only watches and fills the board, spending no plan quota. With one, you click **Investigate** on a card, or set `auto: true` to investigate every new error.

## Pipelines

A pipeline is a YAML document stored in the database:

```yaml
version: 1
name: orders-api-errors
description: orders-api errors in production
workspace: orders-service          # app from catalog.yaml; the investigation's working folder
source:
  connection: datadog-us1          # a log source from Settings
  query: "service:orders-api env:prod status:error"
  interval: 5m
baseline:                          # errors seen before the deploy count as known
  since: "2026-11-20T00:00:00Z"
  window: 24h
dedup:
  fields: [service, env, logger]
  stack_frames: 3
investigation:
  prompt: |
    Investigate this new error. If it is a bug, open a ticket in project CHK
    with the probable cause and a suggested fix.
  model: sonnet
  max_turns: 30
  max_budget_usd: 2
  auto: false
access:
  repos: [orders-service]          # repositories Claude may read
  mcp: [datadog, sandbox-jira]     # MCP servers Claude may use; everything else is denied
```

Investigations run unattended, so permissions are explicit. `access` becomes `--add-dir` and `--allowedTools` flags, and everything else is denied on the spot. When Claude is denied something it needed, the chat shows an **Allow and resume** button. See [ADR 0007](.ADR/0007-explicit-permissions.md).

## Scheduled reviews

Some problems never write an error log: latency that grows tenfold, fallbacks that fire, a queue that fills up. A review pipeline (`kind: review`) looks at a Datadog dashboard on a schedule, compares it with the window before, and asks Claude to report what is new or changed, with proof:

```yaml
version: 1
kind: review
name: checkout-weekly
workspace: checkout
schedule: "0 8 * * MON"            # five-field cron, machine time
source:
  connection: datadog-us1          # a Datadog log source with keys
  dashboard: abc-def-ghi           # its metric widgets are compared week over week
  envs: [prod, stage]
review:
  prompt: |
    Weekly release-readiness review of checkout. Report only.
  model: opus
  max_budget_usd: 10               # required
access:
  repos: [checkout]
  mcp: [datadog]
```

- **The pre-check spends no tokens.** Lite reads the dashboard and its metric queries through the Datadog API and only opens a Claude session when a series moved past the thresholds, a query broke, a closed finding came back, or on the first review.
- **Findings are cards on the board**, matched across reviews by a stable id. A finding claimed as proven without samples, a reason it is unexpected, a mechanism, a blast radius and a build check is marked **suspected**.
- **The report, ticket drafts and attachments** go to a local folder and to the **Reviews** page. Nothing is filed or posted.

The log source key needs `dashboards_read` and `timeseries_query` besides `logs_read_data`. See [ADR 0011](.ADR/0011-scheduled-reviews.md).

## Company context

Two local, git-ignored files hold everything specific to your company:

| File | What goes in it | Template |
| --- | --- | --- |
| `CONTEXT.md` | Applications, log services, queries, known noise, metrics, tools and any rules for content that leaves your machine. `CLAUDE.md` imports it into the chat, and investigations get the same text. | `CONTEXT.example.md` |
| `catalog.yaml` | Maps the names pipelines use to local repositories, log sources, MCP servers and access profiles. | `catalog.example.yaml` |

Edit both on the **Company context** screen. It validates the catalog as you type and won't overwrite a newer version saved by a Claude session.

## Tickets

For now, tickets go to `sandbox-jira`, a fake Jira that Lite serves locally and stores in Postgres. You can try the full flow (duplicate search, comments, linking tickets to signatures) without touching a real tracker. Moving to a real Jira means swapping the MCP server in `access.mcp`. See [ADR 0008](.ADR/0008-tickets-from-the-prompt.md).

## Security

Security hardening is deferred to a second phase ([ADR 0009](.ADR/0009-security-deferred.md)). Today:

- Log lines, including any PII or secrets in them, are sent to the model, just as if you pasted them into Claude Code yourself.
- The Lite MCP server listens only on `127.0.0.1` and has no authentication, so any local process can call it while the app runs.
- Database access is only as read-only as the MCP server you give the pipeline.
- The local database keeps every event of every session. Treat it as sensitive.

Don't use it in environments with compliance requirements yet.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `LITE_PG_PORT` | `55437` | Postgres port, bound to 127.0.0.1 |
| `LITE_MCP_PORT` | `47823` | Lite MCP server port, bound to 127.0.0.1 |
| `LITE_OAUTH_PORT` | `47824` | Callback port for the Datadog MCP login |
| `LITE_MAX_INVESTIGATIONS` | `2` | Investigations running at the same time |
| `LITE_CONTEXT_FILE` | `./CONTEXT.md` | Path of the company context |
| `LITE_CATALOG_FILE` | `./catalog.yaml` | Path of the catalog |
| `LITE_EXTRA_MCP_CONFIG` | unset | Extra MCP configuration, checked before Claude Code's |

The UI dev server uses port `51873`, set in `electron.vite.config.ts`. All ports are outside the usual ranges, to avoid clashing with other services.

## Development

```bash
npm run db:up        # database tests use the same Postgres, with a temporary database per file
npm test             # Vitest; the claude process is a test double, so no tokens are spent
npm run typecheck
```

Smoke tests build the app and drive it with Playwright. Screenshots go to `/tmp/diagnara-lite-shots`, and the smoke tests use ports 47833 and 47834, so they can run while the app is open.

| Command | What it covers | Uses Claude |
| --- | --- | --- |
| `npm run smoke` | Opens the app and chats with Claude | haiku |
| `npm run smoke:human` | Help request, answer, app restart and session resume | haiku |
| `npm run smoke:pipeline` | Pipeline, baseline, dedup and regression against a fake Datadog MCP | no |
| `npm run smoke:investigation` | Three new errors investigated one at a time, verdicts on the board | haiku |
| `npm run smoke:tickets` | Duplicate commented, new ticket, `link_ticket` and Allow and resume | haiku |
| `npm run smoke:context` | Editing `CONTEXT.md` and `catalog.yaml`, conflict warning, validation | no |
| `npm run smoke:delete` | Deleting a run and cleaning old ones | no |
| `npm run smoke:review` | Review pipeline: pre-check against a fake Datadog API, findings, report and a skipped second review | no (fake `claude`) |

The schema lives in `src/main/db/schema.ts`. After changing it, run `npm run db:generate`. To wipe everything: `npm run db:down` and `docker volume rm diagnara-lite_diagnara-lite-pgdata`.

### Project layout

```
src/main/        main process: bootstrap, scheduler, log sources, dedup, run engine, Claude CLI, Lite MCP server, database
src/preload/     typed bridge exposed as window.lite
src/shared/      contracts between main and renderer
src/renderer/    React UI
prompts/         instructions attached to every Claude session
drizzle/         migrations
tests/           Vitest
scripts/         smoke tests and helper scripts
.ADR/            architecture decision records
```

Design decisions are recorded in [`.ADR/`](.ADR/README.md).

## Roadmap

- Review pre-check for New Relic dashboards, and Datadog monitors as a source of signals
- More log sources: Sentry, CloudWatch, webhooks
- Security phase: PII redaction, local MCP authentication, a credential vault
- Semantic deduplication with embeddings
- GitHub Copilot CLI as an alternative AI provider
- Signed builds, auto-update, Windows and Linux

## Contributing

Issues and pull requests are welcome. Before you open a PR:

- Run `npm run typecheck` and `npm test`.
- Keep company-specific data (service names, log samples, paths) out of code, tests and docs; it belongs in your local `CONTEXT.md` and `catalog.yaml`.
- Record significant design changes as a new ADR.

## License

[Apache License 2.0](LICENSE).

Diagnara Lite is not affiliated with Anthropic, Datadog, New Relic or Atlassian. Claude and Claude Code are trademarks of Anthropic.
