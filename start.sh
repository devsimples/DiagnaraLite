#!/usr/bin/env bash
# Starts the app from anywhere: checks Node and Docker, installs dependencies when needed,
# brings Postgres up and opens the app.
#
# Usage:
#   ./start.sh            development mode, the UI reloads on code changes
#   ./start.sh --prod     builds and runs the compiled app
#   ./start.sh --check    only runs the checks and starts Postgres, without opening the app
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

MODE="dev"
case "${1:-}" in
  "") ;;
  --prod) MODE="prod" ;;
  --check) MODE="check" ;;
  -h|--help) sed -n '2,8p' "$0"; exit 0 ;;
  *) echo "Unknown option: $1 (use --prod, --check or --help)" >&2; exit 2 ;;
esac

step() { printf '\033[1;35m==>\033[0m %s\n' "$1"; }
fail() { printf '\033[1;31mError:\033[0m %s\n' "$1" >&2; exit 1; }

step "Checking Node"
command -v node >/dev/null 2>&1 || fail "Node not found. Install Node 22 or newer."
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 22 ] || fail "Node $(node -v) is too old. Node 22 or newer is required."

step "Checking Claude Code"
command -v claude >/dev/null 2>&1 || fail "claude not found in PATH. Install Claude Code and log in."

step "Checking Docker"
command -v docker >/dev/null 2>&1 || fail "Docker not found. Install Docker Desktop."
if ! docker info >/dev/null 2>&1; then
  if [ "$(uname)" = "Darwin" ]; then
    echo "    Docker is not running. Opening Docker Desktop..."
    open -a Docker || fail "Could not open Docker Desktop."
    for _ in $(seq 1 90); do
      docker info >/dev/null 2>&1 && break
      sleep 2
    done
  fi
  docker info >/dev/null 2>&1 || fail "Docker did not start. Open Docker Desktop and try again."
fi

if [ ! -d node_modules ] || [ package-lock.json -nt node_modules/.package-lock.json ]; then
  step "Installing dependencies"
  npm install
fi

step "Starting Postgres"
docker compose up -d --wait

case "$MODE" in
  check)
    step "All checks passed. Postgres is running."
    ;;
  prod)
    step "Building"
    npm run build
    step "Opening the app"
    exec npm start
    ;;
  dev)
    step "Opening the app in development mode"
    exec npm run dev
    ;;
esac
