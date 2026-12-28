#!/bin/sh
# Install or upgrade Miracle on Linux or macOS, for one person, without sudo.
#
#   curl -fsSL https://raw.githubusercontent.com/aschanken/miracle/main/scripts/install.sh | sh
#   curl -fsSL .../install.sh | sh -s -- --no-service      install only, do not run in the background
#
# MIRACLE_VERSION=v1.2.3 picks a release, MIRACLE_REPO=owner/name another repository,
# MIRACLE_PORT another port. Running it again upgrades. Your data is never touched.
set -eu

say() { printf '%s\n' "$*"; }
die() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

node_help() {
  cat >&2 <<'HELP'
Miracle needs Node 22.13 or newer (with npm). Install it, then run this again:
  - the installer from https://nodejs.org
  - on macOS with Homebrew:   brew install node
  - with fnm:                 https://github.com/Schniz/fnm   then: fnm install --lts
HELP
  exit 1
}

json_field() { # file, javascript expression over j
  node -e 'const j = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")); const v = eval(process.argv[2]); if (v) console.log(v)' "$1" "$2"
}

fetch() { curl -fsSL --retry 2 -A miracle-installer -o "$2" "$1"; }

# Everything is inside main, so a half-downloaded script does nothing.
main() {
  service=1
  for arg in "$@"; do
    case "$arg" in
      --no-service) service=0 ;;
      *) die "unknown option $arg" ;;
    esac
  done

  case "$(uname -s)" in
    Linux) base="${XDG_DATA_HOME:-$HOME/.local/share}/miracle-app" ;;
    Darwin) base="$HOME/Library/Application Support/Miracle-app" ;;
    *) die "this installer is for Linux and macOS. On Windows, run Miracle with Docker: see docs/INSTALL.md." ;;
  esac
  case "$base" in /*) ;; *) base="$HOME/.local/share/miracle-app" ;; esac

  command -v node >/dev/null 2>&1 || node_help
  node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 13) ? 0 : 1)' || {
    say "This computer has Node $(node -v)." >&2
    node_help
  }
  command -v npm >/dev/null 2>&1 || node_help
  command -v curl >/dev/null 2>&1 || die "curl is needed."
  command -v tar >/dev/null 2>&1 || die "tar is needed."

  repo="${MIRACLE_REPO:-aschanken/miracle}"
  api="${MIRACLE_RELEASES_URL:-https://api.github.com/repos/$repo/releases}"

  mkdir -p "$base"
  base="$(cd "$base" && pwd -P)"
  work="$(mktemp -d "$base/.new-XXXXXX")"
  trap 'rm -rf "$work"' EXIT
  trap 'exit 1' INT TERM

  if [ -n "${MIRACLE_VERSION:-}" ]; then url="$api/tags/v${MIRACLE_VERSION#v}"; else url="$api/latest"; fi
  fetch "$url" "$work/release.json" || die "could not find a release at $url"
  tag="$(json_field "$work/release.json" 'j.tag_name')"
  version="${tag#v}"
  case "$version" in
    ''|*[!0-9A-Za-z.-]*|.*|-*) die "the release has no version number this installer can read" ;;
  esac
  name="miracle-$version.tar.gz"
  target="$base/$version"

  if [ -f "$target/node_modules/.miracle-complete" ]; then
    say "Miracle $version is already downloaded."
  else
    tarball="$(json_field "$work/release.json" "(j.assets.find(a => a.name === '$name') || {}).browser_download_url")"
    sum="$(json_field "$work/release.json" "(j.assets.find(a => a.name === '$name.sha256') || {}).browser_download_url")"
    [ -n "$tarball" ] && [ -n "$sum" ] || die "release $version has no download attached"
    say "Downloading Miracle $version..."
    fetch "$tarball" "$work/$name" || die "the download failed"
    fetch "$sum" "$work/$name.sha256" || die "the checksum download failed"
    node -e '
      const fs = require("fs"), crypto = require("crypto")
      const want = fs.readFileSync(process.argv[2], "utf8").trim().split(/\s+/)[0].toLowerCase()
      process.exit(crypto.createHash("sha256").update(fs.readFileSync(process.argv[1])).digest("hex") === want ? 0 : 1)
    ' "$work/$name" "$work/$name.sha256" || die "the download does not match its checksum. Nothing was installed; try again."
    tar -xzf "$work/$name" -C "$work"
    say "Installing its packages (a minute or two)..."
    (cd "$work/miracle-$version" && npm ci --omit=dev --no-audit --no-fund </dev/null) || die "npm could not install the packages"
    : > "$work/miracle-$version/node_modules/.miracle-complete"
    rm -rf "$target"
    mv "$work/miracle-$version" "$target"
  fi

  if [ -L "$base/current" ]; then
    was="$(basename "$(readlink "$base/current")")"
    [ "$was" = "$version" ] || ln -sfn "$was" "$base/previous"
  fi
  ln -sfn "$version" "$base/current"

  bin="$HOME/.local/bin"
  cli="$base/current/bin/miracle.mjs"
  mkdir -p "$bin"
  if [ -e "$bin/miracle" ] && [ ! -L "$bin/miracle" ]; then
    say "Warning: $bin/miracle is something else, so it was left alone. Run Miracle as: node \"$cli\""
    miracle="node \"$cli\""
  else
    ln -sfn "$cli" "$bin/miracle"
    miracle=miracle
    case ":$PATH:" in
      *":$bin:"*) ;;
      *)
        miracle="$bin/miracle"
        say "Note: $bin is not on your PATH. Add this line to your shell's profile to type just \"miracle\":"
        say "  export PATH=\"\$HOME/.local/bin:\$PATH\""
        ;;
    esac
  fi

  say "Miracle $version is installed in $target"

  if [ "$service" = 0 ]; then
    say "Start it with:  $miracle start   (if it already runs in the background:  $miracle restart)"
    say "It prints the address and the setup code. Open it, create your account, then add a model source."
    return 0
  fi

  if ! node "$cli" service install </dev/null; then
    say ""
    say "Miracle is installed but is not running in the background. Start it with:  $miracle start"
    return 1
  fi

  say "Waiting for Miracle to wake..."
  i=0
  until node "$cli" status >"$work/status" 2>&1; do
    i=$((i + 1))
    [ "$i" -lt 60 ] || die "Miracle did not answer. See why with:  $miracle logs"
    sleep 1
  done
  address="$(sed -n 's/^Address: *//p' "$work/status")"
  say ""
  say "Miracle is running at $address"
  if code="$(node "$cli" setup-code 2>/dev/null)"; then
    say "Setup code: $code"
    say "Next: open it and create your account; then add a model source."
  else
    say "Open it and sign in."
  fi
}

main "$@"
