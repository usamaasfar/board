#!/bin/sh
# Runs a built board as a user would, before it is published: `scripts/smoke.sh <dir with the board binary>`.
# Starts a Board on a scratch repository, lists its MCP tools, and stops it. No model is called, and no VM starts.
set -eu

board=$(cd "$1" && pwd)/board
scratch=$(mktemp -d)
export BOARD_HOME="$scratch/home"
# A Board starts only with its manager's provider signed in; nothing here calls the model.
export ANTHROPIC_API_KEY=smoke
trap '"$board" stop smoke >/dev/null 2>&1 || true; rm -rf "$scratch"' EXIT

"$board" version

# The daemon a room's VM runs its tools with: pi-env looks for it beside the binary, not in a package.
ls "$(dirname "$board")"/runtime/pi-env/bin/pi-env-linux-*/pi-env >/dev/null || { echo "No pi-env daemon in runtime/"; exit 1; }
# Microsandbox's runtime: the native addon, msb and firmware beside the binary.
runtime=$(dirname "$board")/runtime
test -x "$runtime/bin/msb" || { echo "No msb in runtime/"; exit 1; }
ls "$runtime"/microsandbox.*.node >/dev/null 2>&1 || { echo "No microsandbox addon in runtime/"; exit 1; }
ls "$runtime"/lib/libkrunfw* >/dev/null 2>&1 || { echo "No libkrunfw in runtime/"; exit 1; }

mkdir "$scratch/repo"
cd "$scratch/repo"
git init -q
printf 'name: smoke\nmanager:\n  model: anthropic/claude-sonnet-5-5\n  thinking: low\nworkers: {}\n' >board.yaml
git add board.yaml
git -c user.name=smoke -c user.email=smoke@localhost commit -qm smoke

url=$("$board" start . | sed -n 's/^MCP: //p')
[ -n "$url" ] || { cat "$BOARD_HOME"/workspaces/smoke/board.log; exit 1; }
"$board" status

tools=$(curl -fsS "$url" -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}')
echo "$tools" | grep -q '"room_create"' || { echo "MCP tools/list has no room_create: $tools"; exit 1; }
echo "MCP serves $(echo "$tools" | grep -o '"name":"[a-z_]*"' | wc -l | tr -d ' ') tools."

"$board" stop smoke
