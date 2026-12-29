<p align="center">
  <img src="resources/logo.png" alt="Diagnara Lite" width="120">
</p>

<h1 align="center">Diagnara Lite</h1>

<p align="center">
  Desktop app that watches for incidents, has Claude Code investigate each one once, and proposes fixes to cut MTTR.
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: Apache 2.0" src="https://img.shields.io/badge/license-Apache%202.0-8143ec"></a>
  <img alt="Platforms: macOS, Windows, Linux" src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows%20%7C%20Linux-121721">
</p>

---

You ship a deploy, and then someone has to watch the logs, figure out which errors are new, dig into the code and write the ticket.
Diagnara Lite does that watching for you. It runs on your machine, uses the Claude Code you already have, and only wakes the model up when something new happens.

Diagnara Lite is used in production, on real services and real incidents.

- **Polling costs no tokens.** A procedural job reads your logs from Datadog or New Relic through their APIs. No model is involved until there is a new error.
- **Each error is investigated once.** Every error becomes a fingerprint, so an error that fires 10,000 times is still one card. Errors that existed before the deploy go into a baseline and stay quiet.
- **Investigations are real Claude Code sessions.** Each one is named `<pipeline> · <date time>` and can be opened and continued in the built-in chat. A stuck investigation asks you for help, and you unblock it by answering.
- **It proposes fixes.** The verdict comes back with the probable cause, evidence and a suggested fix, ready to become a ticket.
- **No duplicate tickets.** Before filing, Claude searches the known signatures and the tracker, and comments on the existing ticket instead of opening a new one.
- **Pipelines are created by chatting.** Ask for "a pipeline that watches orders-api in production and opens a ticket when it finds a bug". Claude sets it up, tests it against real logs, and shows you the permissions it needs before you activate it.
- **It's built to stay open for hours.** You get a bug board, desktop notifications and an alert sound for new errors.

## Screenshots

The company, services, errors and tickets below are made up.

**Ask about an incident.** The chat checks the board, the logs and the metrics, and tells you what is hurting and why.

![The chat explaining a drop in checkout conversion](docs/screenshots/chat-incident.png)

**The error board.** Each card is one error signature, however many times it fires, from New to Closed.

![Error board with cards grouped by status](docs/screenshots/error-board.png)

**Verdict and ticket.** An investigation ends with the probable cause, the evidence and a suggested fix, and files the ticket.

![Investigation verdict with evidence and the linked ticket](docs/screenshots/investigation-verdict.png)

**Pipelines by chatting.** Claude writes the pipeline, tests it against real logs without spending tokens, and waits for you to click Activate.

![A pipeline created in the chat, with its test and the Activate button](docs/screenshots/pipeline-by-chat.png)

**It asks when it is stuck.** An investigation that needs a human waits for your answer, then continues.

![An investigation asking the engineer a question](docs/screenshots/asks-for-help.png)

**Overview.** Errors over time, verdicts, the noisiest services and the health of each pipeline.

![Overview dashboard](docs/screenshots/overview.png)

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

### MCP servers for investigations

An investigation can use only the MCP servers its pipeline allows, chosen from the ones you turn on in **Settings > MCP servers**. The servers come from your Claude Code setup, except the two that Lite runs itself.

| Server | Provided by | What it does |
| --- | --- | --- |
| Lite MCP | Lite, on `127.0.0.1` | `request_human`, `signature_search` and `link_ticket` in every session. The general chat also gets the pipeline and board tools. |
| `sandbox-jira` | Lite, stored in Postgres | Fake Jira for tickets: search, read, create and comment |
| Datadog MCP | Your Claude Code | Logs, traces and metrics while investigating |
| Others | Your Claude Code | Any server you turn on in Settings, such as a read-only database |

### Ticket trackers

| Tracker | Status |
| --- | --- |
| `sandbox-jira` (local) | Supported |
| Jira through the Atlassian MCP | Planned. It means swapping the MCP server pipelines use for tickets ([ADR 0008](.ADR/0008-tickets-from-the-prompt.md)). |

### AI providers

| Provider | Status |
| --- | --- |
| Claude Code | Supported |
| GitHub Copilot CLI | Planned. Settings detects it, but it cannot run sessions yet. |

## Requirements

- [Docker](https://docs.docker.com/get-docker/) with Compose: Docker Desktop on macOS and Windows, or Docker Engine with the compose plugin on Linux
- [Claude Code](https://docs.claude.com/en/docs/claude-code/overview) 2.1.259 or newer, signed in (`claude --version`)
- Node 22 or newer, to build or run from source

### Platform support

| System | Status |
| --- | --- |
| macOS | Supported. Developed and tested on Apple Silicon; Intel Macs build the same way but are untested. |
| Windows 10/11 | Experimental. The installer builds, but the app has not been run on Windows yet. |
| Linux | Experimental. The AppImage builds, but the app has not been run on Linux yet. Needs a desktop keyring (GNOME Keyring or KWallet) to store keys. |

There are no prebuilt downloads: the app is not signed with a developer certificate, so each user builds it on their own machine. See [Build the app](#build-the-app).

## Quick start

Run from source, with the UI reloading as you change the code:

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

`start.sh` needs bash, so on Windows use the `npm` commands.

## Build the app

Build an installable app on the system you want to run it on. Building for another system is not supported.

```bash
git clone https://github.com/devsimples/DiagnaraLite.git
cd DiagnaraLite
npm install
npm run dist
```

`npm run dist` compiles the app and packages it for the current system and CPU. The result goes to `dist/`:

| System | Files in `dist/` | Install |
| --- | --- | --- |
| macOS | `Diagnara Lite-<version>-<arch>.dmg` and a `.zip` | Open the `.dmg` and drag **Diagnara Lite** to **Applications**. |
| Windows | `Diagnara Lite-Setup-<version>-<arch>.exe` | Run the installer. |
| Linux | `Diagnara Lite-<version>-<arch>.AppImage` | `chmod +x` the file and run it. |

`npm run dist:mac`, `npm run dist:win` and `npm run dist:linux` pick the target explicitly.

### First launch of an unsigned app

The build has no developer certificate, so the system warns the first time:

- **macOS:** the app is signed ad hoc and not notarized, so Gatekeeper blocks it. Right-click the app in Applications and choose **Open**, then **Open** again. Or run:
  ```bash
  xattr -dr com.apple.quarantine "/Applications/Diagnara Lite.app"
  ```
- **Windows:** SmartScreen shows "Windows protected your PC". Click **More info**, then **Run anyway**.
- **Linux:** no warning, but some distributions need `libfuse2` to run AppImages.

On Windows, install Claude Code with the native installer, so `claude.exe` is on the PATH. The npm package installs `claude.cmd`, which Lite cannot start yet; Settings says so when it finds one.

### Where the installed app keeps your files

The installed app cannot write inside its own bundle, so your files live in a **workspace** folder. The general chat runs there, so Claude Code reads its `CLAUDE.md`:

| System | Workspace |
| --- | --- |
| macOS | `~/Library/Application Support/diagnara-lite/workspace` |
| Windows | `%APPDATA%\diagnara-lite\workspace` |
| Linux | `~/.config/diagnara-lite/workspace` |

`CONTEXT.md` and `catalog.yaml` are saved there from the **Company context** screen, and **Settings** shows the folder. Lite refreshes the workspace `CLAUDE.md`, `CONTEXT.example.md` and `catalog.example.yaml` on every start, so put your own notes in `CONTEXT.md`. When you run from source, the workspace is the repository folder.

The installed app and the source checkout share the database, the preferences and the stored keys. Don't run both at the same time, because they use the same ports.

## First run

1. **Add a log source.** In **Settings > Log sources**, pick Datadog or New Relic, paste a key and click **Test**. Keys are encrypted with the system keychain (Keychain on macOS, DPAPI on Windows, the desktop keyring on Linux) and never written to the catalog. For Datadog, a Personal Access Token with `logs_read_data` is the simplest option.
2. **Describe your company.** Open **Company context** (the book icon). Fill in `CONTEXT.md` with your applications, services, queries and known noise, and point `catalog.yaml` at your local repositories, or ask the chat to fill them in with you. Both files start from the committed examples and stay on your machine.
3. **Create a pipeline.** Tell the chat what to watch (see [Set it up by chatting](#set-it-up-by-chatting)). Review the card it shows, then click **Activate**.

A pipeline that only watches fills the board and spends no plan quota. If you ask for investigations, you click **Investigate** on a card, or ask for every new error to be investigated on its own.

## Set it up by chatting

You never write a pipeline by hand. The built-in chat is a Claude Code session that knows your company context and has tools to configure Lite, so you can describe what you want in plain words:

> Monitor account-manager in production. When a new error shows up, investigate it and open a ticket if it's a bug.

From that message, Claude:

1. Looks up the log sources, repositories and MCP servers you have configured.
2. Takes the service name, the query and the dedup fields from your `CONTEXT.md`, and asks you about anything missing.
3. Writes the pipeline, validates it and saves it as a draft.
4. Dry-runs it against the real logs and tells you what it found: how many errors, and how they group.
5. Shows a review card right in the chat, with the test result, the permissions the pipeline needs and an **Activate** button.

Nothing starts polling until you click **Activate**.

The same chat handles day-to-day changes:

- "Only investigate account-manager errors when I click Investigate, and use haiku."
- "Review the account-manager dashboard every Monday at 8 and compare prod with stage."
- "Pause all pipelines" or "Start account-manager-errors again."
- "Move the account-manager cards linked to SBX-12 to Closed."

Log sources and MCP servers are the exception. You add those in **Settings**, because they need keys or a sign-in. If a request needs one that's missing, Claude tells you where to add it.

## Pipelines

A pipeline is one thing Lite watches. The chat builds it from your request, and the **Pipelines** page lists them. Each pipeline has:

- **What to read:** a log source, a query and how often to poll.
- **What is already known:** errors from before a deploy can go into a baseline, so they don't show up as new.
- **How to group errors:** which fields and stack lines make two errors the same one.
- **What to do with a new error** (optional): the instructions for the investigation, the model, and a turn and budget limit.
- **What the investigation may touch:** the repositories it can read and the MCP servers it can use.

Investigations run unattended, so permissions are explicit: anything the pipeline doesn't allow is denied on the spot. When Claude is denied something it needed, the chat shows an **Allow and resume** button. See [ADR 0007](.ADR/0007-explicit-permissions.md).

## Scheduled reviews

Some problems never write an error log: latency that grows tenfold, fallbacks that fire, a queue that fills up. A scheduled review looks at a Datadog dashboard on a schedule, compares it with the window before, and asks Claude to report what is new or changed, with proof. Ask for one in the chat:

> Review the account-manager dashboard every Monday at 8, compare prod with stage, and tell me what changed before the release.

Claude asks for the dashboard link if it isn't in your company context, and sets a budget for each review.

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

For now, tickets go to `sandbox-jira`, a fake Jira that Lite serves locally and stores in Postgres. You can try the full flow (duplicate search, comments, linking tickets to signatures) without touching a real tracker. Moving to a real Jira means swapping the MCP server pipelines use for tickets. See [ADR 0008](.ADR/0008-tickets-from-the-prompt.md).

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `LITE_PG_PORT` | `55437` | Postgres port, bound to 127.0.0.1 |
| `LITE_MCP_PORT` | `47823` | Lite MCP server port, bound to 127.0.0.1 |
| `LITE_OAUTH_PORT` | `47824` | Callback port for the Datadog MCP login |
| `LITE_MAX_INVESTIGATIONS` | `2` | Investigations running at the same time |
| `LITE_WORKSPACE_DIR` | see [above](#where-the-installed-app-keeps-your-files) | Workspace of the installed app |
| `LITE_CONTEXT_FILE` | `CONTEXT.md` in the workspace | Path of the company context |
| `LITE_CATALOG_FILE` | `catalog.yaml` in the workspace | Path of the catalog |
| `LITE_SECRETS_FILE` | `secrets.json` in the app data folder | Encrypted keys and tokens |
| `LITE_PREFERENCES_FILE` | `preferences.json` in the app data folder | App preferences |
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
| `npm run smoke:packaged` | The installed build from `dist/`: bundled resources, workspace, Company context (run `npm run dist` first) | no |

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
- End-to-end testing on Windows and Linux
- Signed builds and auto-update

## Contributing

Issues and pull requests are welcome. Before you open a PR:

- Run `npm run typecheck` and `npm test`.
- Keep company-specific data (service names, log samples, paths) out of code, tests and docs; it belongs in your local `CONTEXT.md` and `catalog.yaml`.
- Record significant design changes as a new ADR.

## License

[Apache License 2.0](LICENSE).

Diagnara Lite is not affiliated with Anthropic, Datadog, New Relic or Atlassian. Claude and Claude Code are trademarks of Anthropic.
