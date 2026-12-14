#!/bin/sh
# probe.sh VERSION -> prints "VERSION js" if the linux-x64 bun binary still
# embeds readable Claude Code JS, "VERSION bytecode" otherwise.
#
# Do NOT key this on a licence/banner string: upstream dropped the
# "Claude Code is a Beta product" comment from the emitted chunks after
# 2.1.312 while still shipping full source, which made this script report
# "bytecode" for 2.1.314-2.1.337 for weeks. The import specifier is
# structural - every code-split chunk refers to its siblings by it, so it
# is present whenever source is and absent when only bytecode ships.
v="$1"
url="https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-$v.tgz"
n=$(curl -sL --max-time 900 "$url" | tar xzOf - package/claude 2>/dev/null \
    | /bin/grep -a -c -F 'from"/$bunfs/root/')
[ "${n:-0}" -gt 0 ] && echo "$v js ($n specifiers)" || echo "$v bytecode"
