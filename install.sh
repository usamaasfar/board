#!/bin/sh
# Installs board from its GitHub releases.
#
#   curl -fsSL https://raw.githubusercontent.com/usamaasfar/board/main/install.sh | sh
#   curl -fsSL …/install.sh | sh -s -- 0.1.0-alpha.2     # a version; the newest release by default
#
# The version goes in $BOARD_HOME/versions/<version>/ (default ~/.board; board, and microsandbox's runtime beside
# it) and replaces the others; $BOARD_HOME/bin/board links to it. Your boards and sign-ins there stay as they are.
# `board update` runs this again.
#
# Installing an older version is only safe before a newer one has opened a Board's workspace: an older binary does
# not roll newer data back and may refuse it ("Document ... has newer version ..."). `board update` refuses that
# switch while Boards are registered; running this script with an explicit older version bypasses that check.
# Recovery is reinstalling the newer release; do not delete ~/.board/workspaces.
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
