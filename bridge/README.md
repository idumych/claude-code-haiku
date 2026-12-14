# Haiku bridge for the Linux Claude Code

Makes the official Linux `claude` (2.1.346) in the Noble guest behave like the
native repack: shell commands run on Haiku with Haiku's tools, and files are the
same files at the same paths.

Answers the two objections that normally sink the run-it-in-a-VM approach:
paths differ from the host's, and anything that shells out touches the *guest's*
tools rather than the host's.

## How it works

Two parts, nothing installed on the Haiku side:

1. **Identical-path mount.** sshfs mounts Haiku's `/Files` into the guest at
   exactly `/Files`, so `/Files/Projects/x` is the same file on both sides and no
   path translation exists anywhere - which is what makes Read/Write/Edit correct
   for free. Via `/etc/fstab` with `x-systemd.automount`, so it mounts on first
   access and returns after a reboot.
2. **Shell forwarding.** The guest's `/bin/bash` is a `dash` shim that quotes its
   whole argv and replays it against Haiku's bash over SSH, in the same `$PWD`.
   The real bash is kept at `/bin/bash.real`.

It has to *be* `/bin/bash`, not a `PATH` entry: Claude Code hardcodes the
absolute path in both of its spawn paths - the one-shot
`{argv:[shell,"-c",cmd]}` and the persistent
`spawn("/bin/bash",["--noprofile","--norc"],...)` whose commands arrive on stdin.
Quoting the full argv covers both, plus script arguments.

`HAIKU_BRIDGE` gates it. Unset, the shim `exec`s `/bin/bash.real` immediately,
so apt, systemd and the guest's own scripts are untouched.

A **dpkg diversion** keeps a `bash` package upgrade from overwriting the shim:

    dpkg-divert --add --no-rename --divert /usr/bin/bash.real /usr/bin/bash

dpkg then installs the package's bash to `/usr/bin/bash.real` and leaves
`/usr/bin/bash` (the shim) alone, so the guest still gets bash security updates -
they just land on the real binary the shim delegates to. Note the path is
`/usr/bin/bash`, not `/bin/bash`: the guest is usrmerged (`/bin -> usr/bin`) and
the diversion has to match the path dpkg records. Use `--no-rename` when the
files are already in place, or `--rename` will move the *shim* onto `bash.real`
and destroy the real bash.

**Only `/Files` is mounted, deliberately.** Mounting Haiku's `/boot/home` at the
same path in the guest would put a FUSE mount inside the guest's real `/boot`
ext4 partition, which holds its kernel. Haiku home paths are still reachable
from shell commands, because those run on Haiku where `/boot/home` is real - only
the file tools cannot see them. Keep work under `/Files`.

## Files

| file | side | what |
|---|---|---|
| `bash-bridge` | guest, as `/bin/bash` | the shim |

There is no launcher script: the two environment variables below are the whole
of it.

fstab line in the guest:

    user@10.0.2.2:/Files /Files fuse.sshfs noauto,x-systemd.automount,_netdev,nofail,\
    IdentityFile=/home/builder/.ssh/haiku_bridge,StrictHostKeyChecking=no,\
    UserKnownHostsFile=/dev/null,uid=1000,gid=1000,allow_other,reconnect,\
    ServerAliveInterval=15,ServerAliveCountMax=3,cache=yes,kernel_cache,\
    entry_timeout=5,attr_timeout=5 0 0

`nofail` plus `x-systemd.automount` means a missing host can never block the
guest's boot. Root does the mounting, so `allow_other` is permitted without
`user_allow_other` and `sudo` can read the mount too.

## What this assumes

Written for one specific arrangement, which you will need to adapt:

- a Haiku or Renku host with `sshd` running and the guest's public key in
  `~/config/settings/ssh/authorized_keys`;
- an Ubuntu guest under QEMU with user-mode networking, so the host is reachable
  at `10.0.2.2`, and an ssh alias `haiku` pointing there;
- the host's work directory at `/Files`, mounted in the guest at the same path.

The path being *identical* on both sides is the part that matters; `/Files` is
just what it is called here.

## Run it

    sh /Files/Projects/bun-haiku/host/run-vm.sh &     # boot the guest
    ssh -F ~/.ssh/config bun-linux
    cd /Files/Projects/<something>                    # must be under /Files
    HAIKU_BRIDGE=1 CLAUDE_CONFIG_DIR=/Files/claude-bridge/config \
        /home/builder/.local/share/claude/versions/2.1.346

Config lives under `/Files` so it survives deleting `bunhost.qcow2`, which resets
everything else in the guest.

## Verified 2026-12-14

Through the installed `/bin/bash`, from the guest, **re-checked after a reboot**:

| check | result |
|---|---|
| `uname -sm` | `Haiku x86_64` |
| cwd propagation | guest `/Files/Projects/claude-code` -> same on Haiku, relative `ls` correct |
| exit codes | `exit 42` -> 42 |
| quoting | nested quotes, `$HOME`, escaped `\$literal`, multi-line all survive |
| persistent mode | commands on stdin, `cd` persists, exit code returned |
| `pkgman` | reachable |
| `query` | `query name=README.md` returns Haiku paths |
| BFS attributes | `addattr` / `listattr` / `catattr` round-trip on a real Haiku file |
| `package create` | built a real 453-byte `.hpkg` and listed it back |
| `hey` | drove Tracker, `get Name` -> `"Tracker"` |
| pass-through | clean session -> `Linux x86_64`; `apt 2.8.3` still fine |
| dpkg diversion | `apt-get install --reinstall bash` left the shim byte-identical; the package's binary landed on `bash.real` (its mtime is the package's own) |
| **reboot** | `Files.automount` active on boot with no intervention; mount returns on access |

### End to end, through Claude Code's own tool loop

Authenticated by copying the native port's `.credentials.json` into
`/Files/claude-bridge/config/` (`auth status` -> `loggedIn: true`, `claude.ai`).

| check | result |
|---|---|
| Bash tool | `uname -sm && pwd && id -un` -> `Haiku x86_64` / `/Files/claude-bridge` / `user` |
| Write tool + attributes | Write created `e2e.txt` through sshfs, then Bash set and read a BFS attribute on it; **verified independently from the Haiku side** (`listattr` shows `E2E:marker`, content `HELLO-FROM-GUEST`) |
| `query` via the tool loop | `query name=e2e.txt` returned the Haiku path |
| persistent shell / `cd` | `cd` does **not** carry between separate tool calls - **and the native port does exactly the same**, saying so itself: "outside this session's working directory, so the shell went back". Upstream `BASH_MAINTAIN_PROJECT_WORKING_DIR` behaviour, not a bridge defect. |

## Known limits

- **Attributes are not written by Read/Write/Edit**, which go through sshfs.
  Attribute *operations* work because they go through the shell. BFS attributes
  on files created by the file tools must be set with `addattr`.
- **Haiku home is not mounted** - see above. Work under `/Files`.
- Every bridged shell call is an SSH round trip. `ControlMaster`/`ControlPersist`
  keep one connection alive, but latency is not zero and was not benchmarked.
