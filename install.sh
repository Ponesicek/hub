#!/bin/sh
# Installs the hub's service for a computer without the desktop app, or updates it:
#   curl -fsSL https://raw.githubusercontent.com/Ponesicek/hub/main/install.sh | sh
# It goes to ~/.local/share/hub, with the command `hub` in ~/.local/bin. Your data is in ~/.hub.
set -eu

releases="${HUB_RELEASES:-https://github.com/Ponesicek/hub/releases}"
root="$HOME/.local/share/hub"
bin="$HOME/.local/bin"

fail() {
  echo "hub install: $1" >&2
  exit 1
}

[ "$(uname -s)" = Linux ] || fail "this is for Linux. On Windows, use the app: https://github.com/Ponesicek/hub/releases/latest"
[ "$(id -u)" -ne 0 ] || fail "run this as yourself, without sudo."
for tool in curl tar sha256sum; do
  command -v "$tool" >/dev/null || fail "it needs \`$tool\`."
done

mkdir -p "$root/versions" "$bin"
new=$(mktemp -d "$root/.new-XXXXXX")
trap 'rm -rf "$new"' EXIT

echo "Downloading Hub..."
curl -fsSL "$releases/latest/download/hub-server.tar.gz" -o "$new/hub-server.tar.gz" || fail "the download failed."
curl -fsSL "$releases/latest/download/hub-server.tar.gz.sha256" -o "$new/hub-server.tar.gz.sha256" || fail "the download failed."
(cd "$new" && sha256sum -c hub-server.tar.gz.sha256 >/dev/null 2>&1) || fail "the download is damaged. Try again."
mkdir "$new/hub"
tar -xzf "$new/hub-server.tar.gz" -C "$new/hub"

# This also says so if there's no Node that's new enough.
version=$("$new/hub/hub" --version) || exit 1
version=${version##*v}
case "$version" in
  "" | *[!0-9.]*) fail "the download has no version." ;;
esac

[ -e "$root/versions/$version" ] || mv "$new/hub" "$root/versions/$version"
was_here=false
[ ! -e "$root/current" ] || was_here=true
# In one step, so that `current` always leads somewhere.
ln -s "versions/$version" "$new/current"
mv -fT "$new/current" "$root/current"
rm -f "$root/skipped"

command="$bin/hub"
if [ -e "$command" ] && [ "$(readlink "$command")" != "$root/current/hub" ]; then
  command="$root/current/hub"
  echo "There's another program at $bin/hub, so this one is only at $command"
else
  ln -sfn "$root/current/hub" "$command"
  case ":$PATH:" in
    *":$bin:"*) command=hub ;;
  esac
fi

echo "Hub $version is installed."
if "$was_here" && [ -e "${HUB_HOME:-$HOME/.hub}/running.json" ]; then
  "$root/current/hub" start
  echo "Its service runs in this version."
else
  echo "Connect it to the hub you have:  $command up https://<your hub>"
  echo "Or set up a new one:             $command setup"
fi
