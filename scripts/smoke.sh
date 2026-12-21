#!/bin/sh
# Runs a built board as a user would, before it is published: `scripts/smoke.sh <dir with the board binary>`.
# Starts a Board on a scratch repository, lists its MCP tools, and stops it. No model is called, and no VM starts.
#
# `scripts/smoke.sh --vm <dir>` is the opt-in real-VM release smoke for Apple silicon macOS or Linux with KVM.
# It uses the extracted or installed release directory and its runtime/ (not Bun source), a scratch repository,
# Board home and microsandbox home, and scripts/smoke-vm.py's loopback Azure Responses fake (no model credentials).
# It needs git and Python 3.8+. The default path stays no-VM.
set -eu

usage() {
  echo "Usage: $0 <dir with the board binary>" >&2
  echo "       $0 --vm <dir with the board binary>" >&2
}

fail() {
  printf 'smoke: %s\n' "$*" >&2
  exit 1
}

mode=default
dir=
case $# in
  1)
    dir=$1
    ;;
  2)
    if [ "$1" = "--vm" ]; then
      mode=vm
      dir=$2
    else
      usage
      exit 2
    fi
    ;;
  *) usage; exit 2 ;;
esac

[ -d "$dir" ] || fail "No directory $dir."
artifact=$(cd "$dir" && pwd)
board=$artifact/board

if [ "$mode" = vm ]; then
  [ -x "$board" ] || fail "No executable board in $artifact. Pass an unpacked or installed release directory."
  [ -d "$artifact/runtime" ] || fail "No runtime/ beside $board. Pass a release artifact, not a source checkout."
  [ -x "$artifact/runtime/bin/msb" ] || fail "Release artifact is missing runtime/bin/msb."
  ls "$artifact"/runtime/microsandbox.*.node >/dev/null 2>&1 ||
    fail "Release artifact is missing runtime/microsandbox.*.node."
  ls "$artifact"/runtime/lib/libkrunfw* >/dev/null 2>&1 ||
    fail "Release artifact is missing runtime/lib/libkrunfw*."
  ls "$artifact"/runtime/pi-env/bin/pi-env-linux-*/pi-env >/dev/null 2>&1 ||
    fail "Release artifact is missing runtime/pi-env/bin/pi-env-linux-*/pi-env."

  "$board" version || fail "The release board binary doesn't run on this machine."
  command -v python3 >/dev/null 2>&1 || fail "The real-VM smoke needs python3 (standard library only)."
  python3 -c 'import sys; raise SystemExit(0 if sys.version_info >= (3, 8) else 1)' ||
    fail "The real-VM smoke needs Python 3.8 or newer."
  command -v git >/dev/null 2>&1 || fail "The real-VM smoke needs git."

  host=$(uname -s)-$(uname -m)
  case "$host" in
    Linux-x86_64 | Linux-aarch64 | Linux-arm64)
      [ -e /dev/kvm ] || fail "Linux real-VM smoke needs /dev/kvm, and this machine has none. The VM can't boot here; no privileged workaround is used."
      [ -c /dev/kvm ] || fail "/dev/kvm isn't a character device. The VM can't boot here; no privileged workaround is used."
      [ -r /dev/kvm ] && [ -w /dev/kvm ] ||
        fail "This user can't read and write /dev/kvm. Give the user KVM access; this script doesn't use sudo or privileged workarounds."
      ;;
    Darwin-arm64)
      hypervisor=$(sysctl -n kern.hv_support 2>/dev/null || true)
      [ "$hypervisor" = 1 ] ||
        fail "Apple silicon real-VM smoke needs Hypervisor.framework (kern.hv_support=1, got '${hypervisor:-unknown}'). Run it on a capable Mac, not a host without nested virtualization."
      ;;
    *)
      fail "Real-VM smoke needs Apple silicon macOS or Linux x64/arm64 with KVM, not $host."
      ;;
  esac

  helper=$(CDPATH= cd "$(dirname "$0")" && pwd)/smoke-vm.py
  [ -f "$helper" ] || fail "Missing $helper."
  # macOS's default temporary directory is too long for the VM's Unix socket paths.
  scratch=$(mktemp -d /tmp/board-smoke.XXXXXX)
  scratch=$(cd "$scratch" && pwd -P)
  name="smoke-$$"
  cleanup() {
    if [ -d "$scratch" ]; then
      if HOME="$scratch/home" MSB_HOME="$scratch/msb-home" \
        python3 "$helper" --stop "$board" "$scratch" "$name" >/dev/null 2>&1; then
        rm -rf "$scratch" || { printf 'smoke: cleanup incomplete; kept %s\n' "$scratch" >&2; exit 1; }
      else
        printf 'smoke: cleanup incomplete; kept %s\n' "$scratch" >&2
        exit 1
      fi
    fi
  }
  trap cleanup EXIT
  trap 'exit 1' INT TERM HUP
  HOME="$scratch/home" MSB_HOME="$scratch/msb-home" \
    python3 "$helper" "$board" "$scratch" "$name"
  exit $?
fi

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
