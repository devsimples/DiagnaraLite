# 0001. A local desktop app: Electron, TypeScript and Postgres in Docker

- Status: Accepted
- Date: 2026-11-17

## Context

Diagnara Lite runs on the engineer's machine for hours, watching services and investigating errors.
It needs a rich interface (chat, bug board, charts) and system access: starting `claude` processes, reading configuration files, showing notifications and living in the menu bar.
It stores pipelines, error signatures, runs, every session event and help requests, and that volume grows quickly.

## Decision

- **Electron in strict TypeScript**, macOS only for now. Build with electron-vite; UI in React 19, Tailwind 4, shadcn/ui and zustand; tests with Vitest. The stack follows [Orca](https://github.com/stablyai/orca), a mature Electron app that also runs Claude Code.
- **Typed IPC.** One preload bridge per domain, ending with `satisfies PreloadApi['<domain>']`.
- **The core runs in the Electron main process.** Scheduler, log sources, dedup, queue, run engine and MCP server are mostly I/O. Core code imports nothing from Electron except in `src/main/index.ts`, `src/main/ipc/` and `src/main/notify/`, so it can move to a `utilityProcess` if the UI ever freezes under load.
- **Postgres 17 in Docker Compose.** The app runs `docker compose up -d` at launch and applies Drizzle migrations. If Docker is not running, the start screen says so and offers to retry.

## Alternatives considered

- **Local web app with a Node server.** Native notifications, the menu bar and power control would need extra pieces, and a browser tab would have to stay open.
- **Tauri.** The core is Node (MCP SDK, child processes); with Tauri it would become a sidecar.
- **IDE extension.** Lite has to run with the IDE closed and should not depend on one IDE.
- **A separate daemon or `utilityProcess` from day one.** Isolates failures, but adds an RPC protocol the POC does not need.
- **SQLite or PGlite.** No Docker needed, but `jsonb` and time-series queries help the board. PGlite stays the way out if Docker becomes an installation hurdle.

## Consequences

- The engineer needs Docker running. The database lives in a Docker volume and survives app reinstalls.
- Closing the app stops runs in progress. At startup they become `interrupted`, and the chat offers to resume them.
- `run_events` needs periodic cleanup.
- Signing, auto-update and other platforms are future work.
