#!/bin/sh
# count.sh VERSION -> how many inter-chunk import specifiers the binary carries,
# i.e. roughly how code-split it is. See probe.sh for why this marker and not
# the licence banner.
v="$1"
n=$(curl -sL --max-time 900 "https://registry.npmjs.org/@anthropic-ai/claude-code-linux-x64/-/claude-code-linux-x64-$v.tgz" \
   | tar xzOf - package/claude 2>/dev/null | /bin/grep -a -c -F 'from"/$bunfs/root/')
echo "$v specifiers=$n"
