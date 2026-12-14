#!/bin/sh
# setup-bridge.sh - install the Haiku bridge into a Linux guest.
#
# Run this ON THE HAIKU HOST. The guest is driven over SSH, the same way the
# rest of this project works. Idempotent: re-running only fixes what is missing,
# so it is also the repair tool.
#
#   sh bridge/setup-bridge.sh
#
# Optional variables:
#   GUEST       ssh alias from this host to the guest      [bun-linux]
#   SSH_CONFIG  ssh config file holding that alias         [~/.ssh/config]
#   HOST_ADDR   this host, as seen from inside the guest   [10.0.2.2]
#   HOST_USER   user to log in as on this host             [current user]
#   SHARE       directory to share, same path both sides   [/Files]
set -eu

GUEST=${GUEST:-bun-linux}
SSH_CONFIG=${SSH_CONFIG:-$HOME/.ssh/config}
HOST_ADDR=${HOST_ADDR:-10.0.2.2}
HOST_USER=${HOST_USER:-$(id -un)}
SHARE=${SHARE:-/Files}

AUTHKEYS=$HOME/config/settings/ssh/authorized_keys
HERE=$(cd "$(dirname "$0")" && pwd)

g()   { ssh -F "$SSH_CONFIG" "$GUEST" "$@"; }
say() { printf '\n== %s\n' "$*"; }
ok()  { printf '   %s\n' "$*"; }

[ -f "$HERE/bash-bridge" ] || { echo "bash-bridge not found next to this script" >&2; exit 1; }

say "checking the guest answers on '$GUEST'"
g true 2>/dev/null || { echo "cannot ssh to $GUEST using $SSH_CONFIG" >&2; exit 1; }
ok "reachable"

# ---------------------------------------------------------------- 1. host key
say "1/6  letting the guest log in to this host"
g 'test -f ~/.ssh/haiku_bridge || ssh-keygen -t ed25519 -N "" -C "bridge: guest -> haiku" -f ~/.ssh/haiku_bridge >/dev/null 2>&1'
PUB=$(g 'cat ~/.ssh/haiku_bridge.pub')
mkdir -p "$(dirname "$AUTHKEYS")"
if [ -f "$AUTHKEYS" ] && grep -qF "$PUB" "$AUTHKEYS"; then
    ok "key already authorised"
else
    printf '%s\n' "$PUB" >> "$AUTHKEYS"
    chmod 600 "$AUTHKEYS"
    ok "key added to $AUTHKEYS"
fi

# -------------------------------------------------------------- 2. ssh config
# ControlMaster matters: every bridged shell call reuses one connection instead
# of paying a fresh SSH handshake.
say "2/6  ssh alias 'haiku' inside the guest"
if g 'grep -q "^Host haiku$" ~/.ssh/config 2>/dev/null'; then
    ok "alias already present"
else
    g "cat >> ~/.ssh/config <<EOF

Host haiku
    HostName $HOST_ADDR
    User $HOST_USER
    IdentityFile ~/.ssh/haiku_bridge
    IdentitiesOnly yes
    StrictHostKeyChecking no
    UserKnownHostsFile /dev/null
    LogLevel ERROR
    ControlMaster auto
    ControlPath ~/.ssh/cm-%r@%h:%p
    ControlPersist 600
    ServerAliveInterval 30
EOF
chmod 600 ~/.ssh/config"
    ok "alias written"
fi
g 'ssh -o BatchMode=yes haiku true' 2>/dev/null \
    || { echo "guest cannot ssh back to the host; check sshd and the key" >&2; exit 1; }
ok "guest -> host login works"

# ------------------------------------------------------------------ 3. sshfs
say "3/6  sshfs in the guest"
if g 'command -v sshfs >/dev/null'; then
    ok "already installed"
else
    g 'sudo DEBIAN_FRONTEND=noninteractive apt-get install -y -qq sshfs' >/dev/null
    ok "installed"
fi

# ------------------------------------------------------------------ 4. mount
# The mount must land on the SAME absolute path as the host, so no path
# translation is ever needed. nofail + x-systemd.automount mean an unreachable
# host can never block the guest's boot; it attaches on first access instead.
say "4/6  $SHARE mounted at the same path, surviving reboots"
GUID=$(g 'echo $(id -u):$(id -g)')
GUEST_UID=${GUID%:*}; GUEST_GID=${GUID#*:}
FSTAB="$HOST_USER@$HOST_ADDR:$SHARE $SHARE fuse.sshfs noauto,x-systemd.automount,_netdev,nofail,IdentityFile=/home/$(g 'echo $USER')/.ssh/haiku_bridge,StrictHostKeyChecking=no,UserKnownHostsFile=/dev/null,uid=$GUEST_UID,gid=$GUEST_GID,allow_other,reconnect,ServerAliveInterval=15,ServerAliveCountMax=3,cache=yes,kernel_cache,entry_timeout=5,attr_timeout=5 0 0"

g "sudo mkdir -p $SHARE"
if g "grep -qF '$HOST_USER@$HOST_ADDR:$SHARE' /etc/fstab"; then
    ok "fstab entry already present"
else
    g "printf '%s\n' '$FSTAB' | sudo tee -a /etc/fstab >/dev/null"
    ok "fstab entry added"
fi
UNIT=$(echo "$SHARE" | sed 's|^/||; s|/|-|g')
g "sudo systemctl daemon-reload && sudo systemctl start ${UNIT}.automount" >/dev/null 2>&1 || true
g "ls $SHARE >/dev/null 2>&1" || true
g "mountpoint -q $SHARE" \
    && ok "mounted" \
    || { echo "mount did not come up; check 'systemctl status ${UNIT}.automount' in the guest" >&2; exit 1; }

# ------------------------------------------------------------------- 5. shim
# The shim has to BE /bin/bash: Claude Code hardcodes that absolute path in both
# of its spawn paths, so a PATH entry cannot intercept it.
say "5/6  the shell shim as the guest's /bin/bash"
if g 'test -f /usr/bin/bash.real' && g 'head -1 /usr/bin/bash | grep -q dash'; then
    ok "already installed, refreshing"
else
    ok "installing"
fi
ssh -F "$SSH_CONFIG" "$GUEST" 'cat > /tmp/bash-bridge' < "$HERE/bash-bridge"
g 'chmod 755 /tmp/bash-bridge && sudo chown root:root /tmp/bash-bridge'

# dpkg-divert so a bash package upgrade lands on bash.real instead of the shim.
# --rename moves the current /usr/bin/bash aside for us; only correct while the
# real bash is still there. If the shim is already in place, --no-rename, or the
# shim would be moved onto bash.real and the real bash lost.
if g 'dpkg-divert --list /usr/bin/bash | grep -q bash.real'; then
    ok "dpkg diversion already registered"
elif g 'test -f /usr/bin/bash.real'; then
    g 'sudo dpkg-divert --add --no-rename --divert /usr/bin/bash.real /usr/bin/bash' >/dev/null
    ok "dpkg diversion registered (files already in place)"
else
    g 'sudo dpkg-divert --add --rename --divert /usr/bin/bash.real /usr/bin/bash' >/dev/null
    ok "dpkg diversion registered, real bash moved to /usr/bin/bash.real"
fi
g 'sudo mv /tmp/bash-bridge /usr/bin/bash'
ok "shim installed"

# ------------------------------------------------------------------ 6. verify
say "6/6  verifying"
HOST_OS=$(uname -sm)
VIA=$(g "cd $SHARE && HAIKU_BRIDGE=1 /bin/bash -c 'uname -sm'")
PLAIN=$(g "/bin/bash -c 'uname -sm'")
[ "$VIA" = "$HOST_OS" ]  && ok "bridged shell runs on the host: $VIA" \
    || { echo "FAILED: bridged shell returned '$VIA', expected '$HOST_OS'" >&2; exit 1; }
case "$PLAIN" in
    Linux*) ok "pass-through still gives the guest's shell: $PLAIN" ;;
    *) echo "FAILED: pass-through returned '$PLAIN', expected Linux" >&2; exit 1 ;;
esac
g "cd $SHARE && HAIKU_BRIDGE=1 /bin/bash -c 'command -v pkgman >/dev/null'" \
    && ok "host tools reachable (pkgman)" \
    || echo "   note: pkgman not found on the host"

cat <<DONE

Bridge is up. Start Claude Code in the guest with:

    cd $SHARE/<your project>
    HAIKU_BRIDGE=1 CLAUDE_CONFIG_DIR=$SHARE/claude-bridge/config \\
        ~/.local/bin/claude

Keep the working directory under $SHARE: shell commands run on the host at the
same absolute path, so a guest-only directory falls back to the host's home.
DONE
