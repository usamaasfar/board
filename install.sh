#!/bin/sh
# Installs board from its GitHub releases.
#
#   curl -fsSL https://raw.githubusercontent.com/usamaasfar/board/main/install.sh | sh
#   curl -fsSL …/install.sh | sh -s -- 0.1.0-alpha.2     # a version; the newest release by default
#
# The version goes in ~/.board/versions/<version>/ (board, and runtime/ beside it: microsandbox's runtime and the pi-env
# daemon) and replaces the others; ~/.board/bin/board links to it. Your boards and sign-ins in ~/.board stay as they are.
# A microsandbox runtime whose version and platform match one already installed is reused instead of downloaded.
# `board update` runs this again; `board update <version>` goes back to an earlier release.
set -eu

repo=usamaasfar/board
# Where releases come from; tests point them at a local server.
api=${BOARD_RELEASES_API:-https://api.github.com/repos/$repo/releases}
downloads=${BOARD_RELEASES:-https://github.com/$repo/releases/download}
dir=${BOARD_INSTALL:-$HOME/.board}
version=${1:-${BOARD_VERSION:-}}

fail() { printf 'board: %s\n' "$1" >&2; exit 1; }

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) platform=darwin-arm64; triple=darwin-arm64 ;;
  Linux-x86_64) platform=linux-x64; triple=linux-x64-gnu ;;
  Linux-aarch64 | Linux-arm64) platform=linux-arm64; triple=linux-arm64-gnu ;;
  Darwin-x86_64) fail "board needs a Mac with Apple silicon: its sandboxes are microVMs, which Intel Macs can't run." ;;
  *) fail "board runs on macOS (Apple silicon) and Linux (x64, arm64), not $(uname -s) $(uname -m)." ;;
esac
command -v curl >/dev/null || fail "curl is needed to install board."
command -v tar >/dev/null || fail "tar is needed to install board."

tag() { sed -n 's/.*"tag_name": *"v\{0,1\}\([^"]*\)".*/\1/p' | head -n 1; }
if [ -z "$version" ]; then
  # The newest release; while there are only pre-releases, the newest of those.
  version=$(curl -fsSL "$api/latest" 2>/dev/null | tag)
  [ -n "$version" ] || version=$(curl -fsSL "$api?per_page=1" | tag)
  [ -n "$version" ] || fail "can't find a release of board on GitHub."
fi
version=${version#v}

url="$downloads/v$version"
archive="board-$platform.tar.gz"
runtime_archive="runtime-$platform.tar.gz"
tmp=$(mktemp -d)
stage="$dir/versions/.$version"
trap 'rm -rf "$tmp" "$stage"' EXIT

checksum() {
  if command -v sha256sum >/dev/null; then sha256sum "$1" | cut -d ' ' -f 1
  else shasum -a 256 "$1" | cut -d ' ' -f 1; fi
}
verify() {
  expected=$(grep " $1\$" "$tmp/checksums.txt" | cut -d ' ' -f 1)
  [ -n "$expected" ] || fail "board $version's checksums don't list $1; nothing was installed."
  actual=$(checksum "$2")
  [ "$expected" = "$actual" ] || fail "the download doesn't match its checksum; nothing was installed."
}
pkg_version() { sed -n 's/.*"version": *"\([^"]*\)".*/\1/p' "$1" | head -n 1; }
pkg_name() { sed -n 's/.*"name": *"\([^"]*\)".*/\1/p' "$1" | head -n 1; }
has_libkrunfw() {
  for lib in "$1"/lib/libkrunfw*; do
    [ -f "$lib" ] && return 0
  done
  return 1
}
runtime_ready() {
  [ -x "$1/bin/msb" ] && [ -f "$1/microsandbox.$triple.node" ] && [ -f "$1/package.json" ] && has_libkrunfw "$1"
}
has_pi_env() {
  for daemon in "$1"/runtime/pi-env/bin/pi-env-linux-*/pi-env; do
    [ -x "$daemon" ] && return 0
  done
  return 1
}
link_runtime() {
  mkdir -p "$2/bin" "$2/lib"
  cp -l "$1/bin/msb" "$2/bin/msb" || return 1
  linked=""
  for lib in "$1"/lib/libkrunfw*; do
    [ -f "$lib" ] || continue
    cp -l "$lib" "$2/lib/" || return 1
    linked=1
  done
  [ -n "$linked" ] || return 1
  cp -l "$1/microsandbox.$triple.node" "$2/microsandbox.$triple.node" || return 1
  cp -l "$1/package.json" "$2/package.json" || return 1
}

printf 'Installing board %s for %s…\n' "$version" "$platform"
curl -fL --progress-bar "$url/$archive" -o "$tmp/$archive" || fail "can't download board $version: is it a release?"
curl -fsSL "$url/checksums.txt" -o "$tmp/checksums.txt" || fail "can't download the checksums of board $version."
verify "$archive" "$tmp/$archive"

# Unpacked beside its final place, then moved there in one step: a failed install leaves the old version as it was.
mkdir -p "$dir/versions" "$dir/bin"
rm -rf "$stage"
mkdir "$stage"
tar xzf "$tmp/$archive" -C "$stage" || fail "can't unpack board $version; nothing was installed."

if [ -f "$stage/runtime-version" ]; then
  expected_runtime=$(cat "$stage/runtime-version")
  [ -n "$expected_runtime" ] || fail "board $version doesn't name its Microsandbox runtime version; nothing was installed."
  has_pi_env "$stage" || fail "board $version is missing its pi-env daemon; nothing was installed."
  reusable=""
  for old in "$dir"/versions/*/runtime; do
    [ -f "$old/package.json" ] || continue
    [ "$(pkg_version "$old/package.json")" = "$expected_runtime" ] || continue
    [ "$(pkg_name "$old/package.json")" = "@superradcompany/microsandbox-$triple" ] || continue
    runtime_ready "$old" || continue
    reusable=$old
    break
  done
  # Build the candidate in a fresh directory: never extract over hardlinked files.
  candidate="$stage/.runtime-candidate"
  runtime="$candidate/runtime"
  rm -rf "$candidate"
  mkdir -p "$runtime"
  if [ -n "$reusable" ] && link_runtime "$reusable" "$runtime"; then
    :
  else
    rm -rf "$candidate"
    mkdir -p "$runtime"
    curl -fL --progress-bar "$url/$runtime_archive" -o "$tmp/$runtime_archive" || fail "can't download the Microsandbox runtime for board $version: is it a release?"
    verify "$runtime_archive" "$tmp/$runtime_archive"
    tar xzf "$tmp/$runtime_archive" -C "$candidate" || fail "can't unpack the Microsandbox runtime; nothing was installed."
  fi
  runtime_ready "$runtime" || fail "the Microsandbox runtime is incomplete; nothing was installed."
  [ "$(pkg_version "$runtime/package.json")" = "$expected_runtime" ] || fail "the Microsandbox runtime is the wrong version; nothing was installed."
  [ "$(pkg_name "$runtime/package.json")" = "@superradcompany/microsandbox-$triple" ] || fail "the Microsandbox runtime is for the wrong platform; nothing was installed."
  mkdir -p "$stage/runtime"
  mv "$runtime/bin" "$runtime/lib" "$runtime/microsandbox.$triple.node" "$runtime/package.json" "$stage/runtime/"
  rm -rf "$candidate"
else
  runtime_ready "$stage/runtime" || fail "board $version's archive is missing its runtime; nothing was installed."
  [ "$(pkg_name "$stage/runtime/package.json")" = "@superradcompany/microsandbox-$triple" ] || fail "board $version's runtime is for the wrong platform; nothing was installed."
fi
rm -f "$stage/runtime-version"

"$stage/board" version >/dev/null || fail "board $version doesn't run here; nothing was installed."
rm -rf "$dir/versions/$version"
mv "$stage" "$dir/versions/$version"
ln -sfn "$dir/versions/$version/board" "$dir/bin/board"

# Only the version in use stays.
ls "$dir/versions" | grep -v "^$version\$" | while read -r old; do rm -rf "$dir/versions/$old"; done

printf 'Installed board %s in %s.\n' "$version" "$dir/bin/board"
# Puts board on PATH in the shell's profile, once. BOARD_NO_MODIFY_PATH leaves profiles alone (tests set it).
case ":$PATH:" in *":$dir/bin:"*) exit 0 ;; esac
line="export PATH=\"$dir/bin:\$PATH\""
case "${SHELL:-}" in
  */zsh) profile=$HOME/.zshrc ;;
  */bash) profile=$HOME/.bashrc ;;
  *) profile="" ;;
esac
if [ -z "${BOARD_NO_MODIFY_PATH:-}" ] && [ -n "$profile" ]; then
  grep -qs "$dir/bin" "$profile" || printf '\n# board\n%s\n' "$line" >>"$profile"
  printf 'Added board to PATH in %s. Open a new terminal, or run:\n  %s\n' "$profile" "$line"
else
  printf 'Add board to your PATH:\n  %s\n' "$line"
fi
