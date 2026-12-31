#!/bin/sh
# Installs board from its GitHub releases.
#
#   curl -fsSL https://raw.githubusercontent.com/usamaasfar/board/main/install.sh | sh
#   curl -fsSL …/install.sh | sh -s -- 0.1.0-alpha.2     # a version; the newest release by default
#
# The version goes in $BOARD_HOME/versions/<version>/ (default ~/.board; board, and microsandbox's runtime beside
# it) and $BOARD_HOME/bin/board links to it. While Board workspaces exist, the version it replaces stays on disk so
# Boards still running it keep their runtime until they restart; the next install removes it. `board update` also
# sets BOARD_KEEP_VERSION to keep its version until it has restarted running Boards. Your boards and sign-ins there
# stay as they are. `board update` runs this again.
#
# Switching to a version that is older, or whose ordering can't be determined, is refused while Board workspaces
# are registered: an older binary does not roll newer workspace data back and may refuse it ("Document ... has
# newer version ..."). Only reinstall the same version, install a newer release (including install.sh with no
# version for the newest), or install without workspaces. Recovery from a stranded older install is reinstalling
# the newer release (`board update <newer>` or
# `install.sh`); do not delete $BOARD_HOME/workspaces. A direct install of a newer version switches
# $BOARD_HOME/bin/board but does not restart running Boards (`board update` does).
set -eu

repo=usamaasfar/board
# Where releases come from; tests point them at a local server.
api=${BOARD_RELEASES_API:-https://api.github.com/repos/$repo/releases}
downloads=${BOARD_RELEASES:-https://github.com/$repo/releases/download}
dir=${BOARD_INSTALL:-${BOARD_HOME:-$HOME/.board}}
version=${1:-${BOARD_VERSION:-}}

fail() { printf 'board: %s\n' "$1" >&2; exit 1; }

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) platform=darwin-arm64 ;;
  Linux-x86_64) platform=linux-x64 ;;
  Linux-aarch64 | Linux-arm64) platform=linux-arm64 ;;
  Darwin-x86_64) fail "board needs a Mac with Apple silicon: its sandboxes are microVMs, which Intel Macs can't run. On an Apple silicon Mac, run this from a native arm64 terminal, not under Rosetta." ;;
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

# Switching an existing install while Board workspaces exist must not go back to an older version (see header).
has_workspace=
for reg in "$dir"/workspaces/*/board.json; do
  if [ -f "$reg" ]; then has_workspace=1; break; fi
done
installed=
if [ -L "$dir/bin/board" ]; then
  target=$(ls -ld "$dir/bin/board" 2>/dev/null | sed -n 's/.* -> //p')
  case "$target" in
    */versions/*/board)
      installed=${target%/board}
      installed=${installed##*/versions/}
      ;;
  esac
fi
if [ -n "$has_workspace" ] && [ -n "$installed" ] && [ "$version" != "$installed" ]; then
  order=$(awk -v from="$installed" -v to="$version" '
function parse(v, idx,    dash, core, pre, n, i, id) {
  sub(/^v/, "", v)
  sub(/[+].*$/, "", v)
  dash = index(v, "-")
  if (dash > 0) {
    core = substr(v, 1, dash - 1)
    pre = substr(v, dash + 1)
    if (pre == "") return 0
  } else {
    core = v
    pre = ""
  }
  if (core !~ /^[0-9]+\.[0-9]+\.[0-9]+$/) return 0
  n = split(core, CORE, "\\.")
  if (n != 3) return 0
  for (i = 1; i <= 3; i++)
    if (CORE[i] !~ /^(0|[1-9][0-9]*)$/) return 0
  maj[idx] = CORE[1] + 0
  min[idx] = CORE[2] + 0
  pat[idx] = CORE[3] + 0
  npre[idx] = 0
  if (pre != "") {
    n = split(pre, IDS, "\\.")
    for (i = 1; i <= n; i++) {
      id = IDS[i]
      if (id == "" || id !~ /^[0-9A-Za-z-]+$/) return 0
      if (id ~ /^[0-9]+$/ && id !~ /^(0|[1-9][0-9]*)$/) return 0
      npre[idx]++
      preid[idx, npre[idx]] = id
    }
  }
  return 1
}
function ncmp(a, b) {
  if (a + 0 < b + 0) return -1
  if (a + 0 > b + 0) return 1
  return 0
}
function compare(    c, i, limit, x, y, xn, yn) {
  c = ncmp(maj[1], maj[2]); if (c != 0) return c
  c = ncmp(min[1], min[2]); if (c != 0) return c
  c = ncmp(pat[1], pat[2]); if (c != 0) return c
  if (npre[1] == 0 && npre[2] == 0) return 0
  if (npre[1] == 0) return 1
  if (npre[2] == 0) return -1
  limit = npre[1] < npre[2] ? npre[1] : npre[2]
  for (i = 1; i <= limit; i++) {
    x = preid[1, i]; y = preid[2, i]
    xn = (x ~ /^[0-9]+$/); yn = (y ~ /^[0-9]+$/)
    if (xn && yn) {
      if (x + 0 < y + 0) return -1
      if (x + 0 > y + 0) return 1
    } else if (xn) return -1
    else if (yn) return 1
    else if (x < y) return -1
    else if (x > y) return 1
  }
  if (npre[1] < npre[2]) return -1
  if (npre[1] > npre[2]) return 1
  return 0
}
BEGIN {
  if (!parse(from, 1) || !parse(to, 2)) { print "unknown"; exit 0 }
  c = compare()
  print (c < 0 ? "newer" : c > 0 ? "older" : "same")
}')
  case "$order" in
    older)
      fail "Refusing to switch from board $installed to older board $version: board $installed has opened Board workspaces in $dir/workspaces, and an older binary doesn't roll back newer data — it may refuse them (\"Document ... has newer version ...\"). Nothing was changed. Stay on board $installed, or reinstall it with: board update $installed" ;;
    unknown)
      fail "Can't compare board $installed with $version while Board workspaces exist in $dir/workspaces; refusing to switch. Nothing was changed. Stay on board $installed, or reinstall it with: board update $installed" ;;
  esac
fi

url="$downloads/v$version"
archive="board-$platform.tar.gz"
staging="$dir/versions/.$version"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp" "$staging"' EXIT

printf 'Installing board %s for %s…\n' "$version" "$platform"
curl -fL --progress-bar "$url/$archive" -o "$tmp/$archive" || fail "can't download board $version: is it a release?"
curl -fsSL "$url/checksums.txt" -o "$tmp/checksums.txt" || fail "can't download the checksums of board $version."
expected=$(grep " $archive\$" "$tmp/checksums.txt" | cut -d ' ' -f 1)
if command -v sha256sum >/dev/null; then actual=$(sha256sum "$tmp/$archive" | cut -d ' ' -f 1)
elif command -v shasum >/dev/null; then actual=$(shasum -a 256 "$tmp/$archive" | cut -d ' ' -f 1)
else fail "sha256sum or shasum is needed to verify the download."; fi
[ -n "$expected" ] && [ "$expected" = "$actual" ] || fail "the download doesn't match its checksum; nothing was installed."

# Unpacked beside its final place, then moved there in one step: a failed install leaves the old version as it was.
mkdir -p "$dir/versions" "$dir/bin"
rm -rf "$staging"
mkdir "$staging"
tar xzf "$tmp/$archive" -C "$staging" || fail "can't unpack board $version; nothing was installed."
"$staging/board" version >/dev/null || fail "board $version doesn't run here; nothing was installed."
rm -rf "$dir/versions/$version"
mv "$staging" "$dir/versions/$version"
ln -sfn "$dir/versions/$version/board" "$dir/bin/board"

# Only the version in use stays, plus the one it replaces while Board workspaces exist (Boards still running it may
# need its runtime until they restart) and the one BOARD_KEEP_VERSION asks to keep until running Boards restart.
for old in "$dir"/versions/*; do
  [ -e "$old" ] || continue
  name=${old##*/}
  [ "$name" = "$version" ] && continue
  [ -n "$has_workspace" ] && [ -n "$installed" ] && [ "$name" = "$installed" ] && continue
  [ -n "${BOARD_KEEP_VERSION:-}" ] && [ "$name" = "$BOARD_KEEP_VERSION" ] && continue
  rm -rf "$old"
done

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
