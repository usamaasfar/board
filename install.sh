#!/bin/sh
# Installs board from its GitHub releases.
#
#   curl -fsSL https://raw.githubusercontent.com/usamaasfar/board/main/install.sh | sh
#   curl -fsSL …/install.sh | sh -s -- 0.1.0-alpha.2     # a version; the newest release by default
#
# The version goes in ~/.board/versions/<version>/ (board, and microsandbox's runtime beside it) and replaces the
# others; ~/.board/bin/board links to it. Your boards and sign-ins in ~/.board stay as they are. `board update` runs
# this again; `board update <version>` goes back to an earlier release.
set -eu

repo=usamaasfar/board
# Where releases come from; tests point them at a local server.
api=${BOARD_RELEASES_API:-https://api.github.com/repos/$repo/releases}
downloads=${BOARD_RELEASES:-https://github.com/$repo/releases/download}
dir=${BOARD_INSTALL:-$HOME/.board}
version=${1:-${BOARD_VERSION:-}}

fail() { printf 'board: %s\n' "$1" >&2; exit 1; }

case "$(uname -s)-$(uname -m)" in
  Darwin-arm64) platform=darwin-arm64 ;;
  Linux-x86_64) platform=linux-x64 ;;
  Linux-aarch64 | Linux-arm64) platform=linux-arm64 ;;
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
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT

printf 'Installing board %s for %s…\n' "$version" "$platform"
curl -fL --progress-bar "$url/$archive" -o "$tmp/$archive" || fail "can't download board $version: is it a release?"
curl -fsSL "$url/checksums.txt" -o "$tmp/checksums.txt" || fail "can't download the checksums of board $version."
expected=$(grep " $archive\$" "$tmp/checksums.txt" | cut -d ' ' -f 1)
if command -v sha256sum >/dev/null; then actual=$(sha256sum "$tmp/$archive" | cut -d ' ' -f 1)
else actual=$(shasum -a 256 "$tmp/$archive" | cut -d ' ' -f 1); fi
[ -n "$expected" ] && [ "$expected" = "$actual" ] || fail "the download doesn't match its checksum; nothing was installed."

# Unpacked beside its final place, then moved there in one step: a failed install leaves the old version as it was.
mkdir -p "$dir/versions" "$dir/bin"
rm -rf "$dir/versions/.$version"
mkdir "$dir/versions/.$version"
tar xzf "$tmp/$archive" -C "$dir/versions/.$version"
"$dir/versions/.$version/board" --version >/dev/null || fail "board $version doesn't run here; nothing was installed."
rm -rf "$dir/versions/$version"
mv "$dir/versions/.$version" "$dir/versions/$version"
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
