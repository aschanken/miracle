#!/usr/bin/env bash
# Build one downloadable release of Miracle: dist/miracle-<version>.tar.gz and its .sha256.
#
#   scripts/release-build.sh 0.3.0               from this checkout's committed files (HEAD)
#   scripts/release-build.sh v0.3.0 --out DIR    write somewhere else
#
# In a git checkout it works from `git archive HEAD`, so export-ignore paths are left out and
# uncommitted changes are not included. In a folder that is already a release copy (no .git) it
# works from the files there. The download holds the built web app; whoever installs it runs
# `npm ci --omit=dev` and needs none of the build tools.
set -euo pipefail

die() { printf 'Stopped: %s\n' "$*" >&2; exit 1; }

repo="$(cd "$(dirname "$0")/.." && pwd)"
version='' out="$repo/dist"
while [ $# -gt 0 ]; do
  case "$1" in
    --out) shift; out="${1:-}"; [ -n "$out" ] || die "--out needs a folder" ;;
    -h|--help) sed -n '2,11p' "$0"; exit 0 ;;
    -*) die "unknown option $1" ;;
    *) version="${1#v}" ;;
  esac
  shift
done
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || die "give a version like 0.3.0"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
src="$tmp/src" stage="$tmp/miracle-$version"
mkdir -p "$src" "$stage"

if [ -e "$repo/.git" ]; then
  git -C "$repo" archive HEAD | tar -x -C "$src"
else
  (cd "$repo" && tar -cf - --exclude=./node_modules --exclude=./dist --exclude=./web/dist --exclude=./data --exclude=./.git .) | tar -xf - -C "$src"
fi

cd "$src"
echo "Installing build tools and building the web app..."
npm ci --no-audit --no-fund >/dev/null
npm run build >/dev/null
[ -f web/dist/index.html ] || die "the web app did not build"

mkdir -p "$stage/web" "$stage/docs" "$stage/scripts/linux" "$stage/bin"
cp -R server shared plugins skills "$stage/"
cp -R web/dist "$stage/web/"
cp bin/miracle.mjs "$stage/bin/"
cp scripts/install.sh scripts/restore.mjs scripts/agent-login.ts scripts/seraph-token.ts scripts/miracle.service "$stage/scripts/"
cp scripts/linux/tailnet-device.sh "$stage/scripts/linux/"
cp package.json package-lock.json LICENSE README.md CHANGELOG.md "$stage/"
cp docs/INSTALL.md docs/DEPLOY.md "$stage/docs/"
chmod +x "$stage/bin/miracle.mjs"
printf '%s\n' "$version" > "$stage/VERSION"
# The running hub reads its version from package.json when there is no git history.
node -e '
  const fs = require("fs")
  const [dir, v] = process.argv.slice(1)
  for (const name of ["package.json", "package-lock.json"]) {
    const file = `${dir}/${name}`, json = JSON.parse(fs.readFileSync(file, "utf8"))
    json.version = v
    if (json.packages?.[""]) json.packages[""].version = v
    fs.writeFileSync(file, JSON.stringify(json, null, 2) + "\n")
  }
' "$stage" "$version"

mkdir -p "$out"
out="$(cd "$out" && pwd)"
file="miracle-$version.tar.gz"
COPYFILE_DISABLE=1 tar -czf "$out/$file" -C "$tmp" "miracle-$version"
node -e '
  const fs = require("fs"), crypto = require("crypto")
  const [dir, name] = process.argv.slice(1)
  const sum = crypto.createHash("sha256").update(fs.readFileSync(`${dir}/${name}`)).digest("hex")
  fs.writeFileSync(`${dir}/${name}.sha256`, `${sum}  ${name}\n`)
' "$out" "$file"
echo "Built $out/$file"
