#!/bin/sh
# End-to-end rebuild. Usage: build.sh VERSION [STAGING]
# Repackable up to 2.1.337; 2.1.339+ ship bytecode only. Check with probe.sh.
set -e
V="${1:?usage: build.sh VERSION [STAGING]}"
N="${V##*.}"
REV="${REV:-1}"
W="${2:-/Files/Projects/bun-haiku/build-$V}"
HERE=$(cd "$(dirname "$0")" && pwd)
SLUG="claude_code_$N"
PREFIX="/boot/system/data/$SLUG/root"
mkdir -p "$W"
echo "== fetching $V"
[ -s "$W/claude" ] || curl -sL "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-$V.tgz" \
  | tar xzOf - package/claude > "$W/claude"
echo "== unpacking module graph"
node "$HERE/unpack.mjs" "$W/claude" "$W/out"
echo "== rewriting for Node"
rm -rf "$W/pkg"
mkdir -p "$W/pkg/bin" "$W/pkg/data/$SLUG"
node "$HERE/build312.mjs" "$W/out" "$W/pkg/data/$SLUG/root" "$PREFIX"
cp "$HERE/../packaging/bun-polyfill.mjs" "$W/pkg/data/$SLUG/"
cp -r /boot/system/data/claude_code_312/node_modules "$W/pkg/data/$SLUG/"
sed -e "s/@VERSION@/$V/g" -e "s/@N@/$N/g" "$HERE/../packaging/launcher.in" > "$W/pkg/bin/claude-$N"
chmod +x "$W/pkg/bin/claude-$N"
sed -e "s/@VERSION@/$V/g" -e "s/@N@/$N/g" -e "s/@REV@/$REV/g" "$HERE/../packaging/PackageInfo.in" > "$W/pkg/.PackageInfo"
echo "== packaging"
( cd "$W/pkg" && package create -C "$W/pkg" "$W/$SLUG-$V-$REV-x86_64.hpkg" )
echo "built $W/$SLUG-$V-$REV-x86_64.hpkg"
echo "install with: cp $W/$SLUG-$V-$REV-x86_64.hpkg /boot/system/packages/"
