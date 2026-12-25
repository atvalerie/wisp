#!/bin/sh
# Installs wisp for you, with no sudo and nothing outside one folder (kb/install-scripts.md).
#
#   curl -fsSL https://raw.githubusercontent.com/atvalerie/wisp/main/install.sh | sh
#
# What it does, in order:
#   1. Checks this is Linux on x86_64, the one Linux build there is.
#   2. Downloads the latest release's `wisp` from GitHub into the install folder.
#   3. Runs it once with `version`, so a broken download never replaces anything.
#   4. Moves it to ~/.local/bin/wisp, or $WISP_INSTALL_DIR/wisp.
#   5. Tells you if that folder is not on your PATH. It never edits your shell's files.
set -eu

repo="${WISP_REPO:-atvalerie/wisp}"
dir="${WISP_INSTALL_DIR:-$HOME/.local/bin}"
url="https://github.com/$repo/releases/latest/download/wisp"

# 1. Only Linux on x86_64 has a release.
system="$(uname -s) $(uname -m)"
if [ "$system" != "Linux x86_64" ]; then
  echo "wisp: no release is built for $system. Build it from source: https://github.com/$repo" >&2
  exit 1
fi

# 2. Download to a temporary name in the install folder. It's removed if anything below fails.
mkdir -p "$dir"
download="$dir/.wisp-download-$$"
trap 'rm -f "$download"' EXIT
echo "downloading $url"
if command -v curl >/dev/null 2>&1; then
  curl -fL --progress-bar -o "$download" "$url"
elif command -v wget >/dev/null 2>&1; then
  wget -O "$download" "$url"
else
  echo "wisp: needs curl or wget to download" >&2
  exit 1
fi
chmod 755 "$download"

# 3. Run it once. It only prints its version.
if ! version="$("$download" version)"; then
  echo "wisp: the downloaded program did not run, so nothing was installed" >&2
  exit 1
fi

# 4. Put it in place. A rename leaves a wisp that is running now on its old file.
mv -f "$download" "$dir/wisp"
trap - EXIT
echo "installed $version at $dir/wisp"

# 5. Say how to reach it if the folder is not on PATH.
case ":$PATH:" in
  *":$dir:"*) echo "run wisp to start" ;;
  *)
    echo "$dir is not on your PATH. Add this line to your shell's profile, then open a new terminal:"
    echo "  export PATH=\"$dir:\$PATH\""
    ;;
esac
