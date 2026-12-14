# Claude Code on Renku OS / Haiku, under native Node.js

Renku has no Bun, and upstream Claude Code ships as a Bun-compiled single-file
Linux binary. This repo recovers the JavaScript out of that binary and makes it
run under `nodejs22`, packaged as an `.hpkg`.

## What this repo ships

**The tooling only - no Anthropic code.** The built `.hpkg` contains Claude
Code itself, which is Anthropic's proprietary software under Anthropic Terms, so
it is not distributed here and `*.hpkg` is gitignored. What is here is the
machinery that recovers and repacks it:

    sh tools/build.sh 2.1.337

That downloads the official `linux-x64` package from npm with your own
entitlement, unpacks Bun's module graph, rewrites it for Node, and writes the
`.hpkg`. You end up with the same package described below, built on your machine
from your own copy.

## What is installed

| Package | Version | Command | State dir |
|---|---|---|---|
| `claude_code_337` | **2.1.337** | `claude-337` | `~/config/settings/claude-code-337/` |
| `claude_code_312` | 2.1.312 (fallback) | `claude-312` | `~/config/settings/claude-code-312/` |
| `claude_code_latest` | 2.1.241 (older fallback) | `claude-latest` | `~/config/settings/claude-code-latest/` |

Architecture is `x86_64` (= amd64); there is no separate amd64 build.

Verified on 2026-12-14 (Renku, hrev60107, node 22.23.3) for **2.1.337-2**:
`--version`, `--help`, `doctor`, `plugin list`, a real API round-trip, a Bash
tool loop that wrote a file, and a Write -> Read tool loop. See Caveats for
what does not work.

## 2.1.337 is the newest release that can be repacked at all

Upstream's build changed three times. The middle row is the one that cost us
weeks of wrong conclusions:

| Versions | What the binary embeds | Repackable for Node? |
|---|---|---|
| <= 2.1.112 | npm shipped a real 35 MB `cli.js` | trivially |
| <= 2.1.241 | one 28 MB JS bundle | yes - `claude_code_latest` |
| 2.1.242 - 2.1.312 | JS source, ~2 600 ESM chunks | yes - `claude_code_312` |
| 2.1.314 - **2.1.337** | JS source, up to 4 486 ESM chunks | **yes - `claude_code_337`** |
| 2.1.339 - 2.1.346+ | **an AOT-compiled native image** | **no** |

**2.1.314-2.1.337 were wrongly believed to be bytecode-only for weeks.** The
cause was in our own `tools/probe.sh`, which classified a release by grepping
for the licence banner `Claude Code is a Beta product`. Upstream stopped
emitting that comment after 2.1.312 while still shipping full source, so the
probe reported "bytecode" for 25 perfectly repackable releases. It now counts
the structural import specifier `from"/$bunfs/root/` instead: every code-split
chunk refers to its siblings by it, so it is present exactly when source is.
**Never key this check on a human-readable string again.**

Measured, not inferred: 2.1.337 has 4 486 records / 44 924 specifiers; 2.1.339
and 2.1.341 probe as bytecode; 2.1.338, 2.1.342, 2.1.343 and 2.1.344 were never
published. Published unpacked sizes show the cliff plainly - 2.1.337 is
408.5 MB, 2.1.339 is 281.0 MB.

## Why 2.1.339+ cannot be repacked, run, or rescued by porting Bun

2.1.346 contains **no JavaScript and no JSC bytecode**. All 159 records have
`bytecode=(0,0)` and `module_info=(0,0)`. What ships instead is an
**AOT-compiled native x86-64 image**: magic `BUNAOT01` at file offset 86470656,
215 187 456 bytes (205 MiB), `formatVersion` 5, holding ~157 MB of real machine
code. Bun's WebKit fork carries a full AOT compiler; public Bun does not, and
`Offsets.flags` bit 14 (`HAS_COMPILED_PROGRAM`) does not exist in Bun 1.4.5.

**The magic occurs six times**; the first five are string literals inside Bun's
own code and only the last is the image - the same trap as the `---- Bun! ----`
trailer, so use the last occurrence here too. Reading the header at the first
hit yields a `formatVersion` of 2 190 078 049, which is how you know you are in
the wrong place. Header fields, measured on 2.1.346:

| Offset | Value | What it is |
|---|---|---|
| +0  | `BUNAOT01` | magic |
| +8  | `0x955c78f48289f061` | 8-byte hash or nonce, purpose unknown |
| +16 | `559e71cb...22ce` | **`identity`**, 16 bytes - see below |
| +32 | 215 187 456 | image size (205 MiB) |
| +40 | 57 950 208 | unknown |
| +48 | 157 224 984 | the machine code - ~157 MB of it |
| +56 | 175 935 488 | unknown |
| +64 | 155 779 072 | unknown |
| +72 | 5 | `formatVersion` (u32) |

Note `formatVersion` is at **+72**, not +8.

The image is locked to one binary. Its `identity` field at +16 is the first 16
bytes of that binary's own ELF `NT_GNU_BUILD_ID`, verified byte-exact:

```
identity @ +16    559e71cb5d1f566d49366b11da2b22ce
NT_GNU_BUILD_ID   559e71cb5d1f566d49366b11da2b22ce c720b4b2
```

There is a second note in the file: `.note.bun.build-id`, 16 bytes, owner `Bun`,
holding `c720b4b2d13cd501bd3c6a9fbb2096bd`. Its first four bytes are exactly the
GNU build-id's *last* four, so both notes are most likely windows onto one
32-byte (SHA-256-sized) build hash - GNU note bytes 0-19, Bun note bytes 16-31,
overlapping by four - making `identity` its first half. A four-byte coincidence
is possible but unlikely. This strengthens the argument below rather than
weakening it: if `identity` is half a content hash of the build, there is
nothing to forge short of reproducing that build exactly.

At startup a mismatch gives `ImageVerdict::IdentityMismatch`
("built for a different build of Bun than the one in this executable") and
`exit(1)` before one instruction of the program runs. There is no JS fallback:
every entry record's `contents` length is 0.

So **porting Bun to Haiku does not produce a running 2.1.346.** A correct Haiku
build of Bun has a different build-id, is rejected outright, and has nothing to
fall back to. Forging the identity is worse than useless: the AOT payload is
native code compiled against that exact build's internal layout. The binary's
own `GIT_SHA` (`61d7353...`) is not a public commit either.

`bridge/` closes exactly that gap: it gives the Linux guest the host's tools and
the host's files, so a guest running an unmodified 2.1.339+ can still call
`pkgman`, create packages, read BFS attributes and drive Haiku apps. See
`bridge/README.md`.

The only way to run 2.1.339+ on this hardware is the official Linux binary in a
Linux guest. That guest exists and works (`/Files/Projects/bun-haiku/host/`,
2.1.346 installed), but Claude Code inside it is a *Linux* process: no `pkgman`,
no `package create`, no BFS attributes or queries, no driving Haiku apps. For
Renku development the native repack is the more capable tool despite being
older.

## How the build works

`sh tools/build.sh VERSION` does everything; `REV=n` bumps the package revision.
Package name, command, install prefix and state dir are all derived from the
version's last component, so a future repackable release needs no new files.

1. `tools/probe.sh VERSION` / `tools/count.sh VERSION` - does this release still
   embed readable JS, and how code-split is it.
2. `tools/unpack.mjs BINARY OUTDIR` - parse Bun's standalone module graph and
   write out every embedded file. Format is documented in `unpack-report.md`;
   validated byte-exact against the 2.1.241 binary.
3. `tools/build312.mjs SRCDIR OUTDIR [BAKED_PREFIX]` - turn the recovered tree
   into something Node runs:
   - repoint the absolute `/$bunfs/root/` specifiers at the install path
     (596 601 of them in 2.1.337)
   - `using` / `await using` -> `const` (Node has no explicit resource management)
   - `import.meta.require` -> a `createRequire` shim that also returns **text**
     for `.md`/`.txt`/..., because Bun's `require()` loads those as text modules
   - `import.meta.dir` -> `import.meta.dirname`; `bun:jsc` / `bun:ffi` -> stubs
   - the `CYCLE_FIXES` table (see below)
4. `tools/fixcycles.mjs [STAGING_DIR]` - Bun's `require()` is cycle-tolerant,
   Node's `require(esm)` throws `ERR_REQUIRE_CYCLE_MODULE`. This runs the CLI
   against a **writable** tree baked at that path, reads the offending call site
   off the stack trace and converts that site to a static import. Feed the sites
   it finds back into `CYCLE_FIXES` in `build312.mjs` so the build is
   reproducible. 2.1.312 and 2.1.337 need exactly one each.
   Note: the file to patch is the frame **below** `bun_require.mjs`, which is not
   the file Node's error message names.
5. `packaging/` - `bun-polyfill.mjs`, plus `PackageInfo.in` and `launcher.in`
   rendered with `@VERSION@`/`@N@`/`@REV@`, then `package create`.
6. `tools/check-dispose.mjs` - self-check for the explicit-resource-management
   polyfill (10 assertions, including SuppressedError ordering).

Two traps worth knowing. `package_daemon` keys on name+version, so **reinstalling
the same version silently keeps the old content** - bump `REV` or remove the
package first. And `bun_prewarm.mjs` is generated but imported by nothing; it is
dead weight, and wiring it up breaks startup by making lazy requires eager.

## Caveats

- **System install only.** The specifiers bake in
  `/boot/system/data/claude_code_337/root`. Installing into `~/config/packages`
  will not work; rebuild with a different `BAKED_PREFIX` for that.
- **The interactive TUI does not render on 2.1.312 or 2.1.337.** Both call
  `Bun.ant.CellSegmenter`, a native API from Anthropic's private
  `@anthropic-ai/bun-internal` Bun fork, and throw
  `This runtime has no Bun.ant.CellSegmenter` from `drawFrame -> paint` on
  **every frame**. The process is otherwise healthy - it initialises, opens its
  API connections, watches its config and waits on stdin - it just paints
  nothing. Non-interactive `-p` mode is unaffected and fully works.
  **2.1.241 (`claude-latest`) has no such dependency and its TUI renders
  correctly**, including a full prompt -> response round-trip. So for
  interactive use, `claude-latest`; for scripted/`-p` use and newer features,
  `claude-337`.
  Reproducing this needs no pty tool from the repo set: Python 3's stdlib `pty`
  works on Haiku. `/Files/Projects/bun-haiku/tui/drive.py` drives a TUI under a
  real pty, answers the terminal capability queries a TUI blocks on (DA,
  XTVERSION, DECRQM, window ops, Kitty graphics) and captures frames; `tmux`
  (`pkgman install tmux`) reproduces it independently.
  Implementing `Bun.ant.CellSegmenter` would mean reverse-engineering a native
  per-frame layout engine - `segment`, `paint`, `graphemes`, `sgrKeys`,
  `sgrCloseKeys`, `uris` over a bit-packed cell buffer
  (`widthMask/narrow/wide/spacerTail/spacerHead`, 15-bit soft-wrap packing),
  with grapheme, east-asian-width, SGR and OSC-8 semantics. Not attempted.
- **`mcp list` hangs** (and did on 2.1.312 too, so it is not a 337 regression) -
  almost certainly because `Bun.spawn` throws and MCP has to spawn servers.
- `Bun.spawn`, `Bun.serve`, `Bun.listen`, `Bun.connect` and `Bun.TOML` throw.
  `Bun.Image`, `Bun.WebView` and `Bun.Terminal` are deliberately left undefined
  so Claude Code takes its own "unavailable" path - this disables the background
  PTY host, image decoding and the artifact preview server.
- The `config` subcommands are gone upstream; `claude-337 config list` reports that
  `config` is not a command. That is upstream behaviour, not a repack bug.
- Node 22 has `Symbol.dispose`/`Symbol.asyncDispose` but not `DisposableStack`,
  `AsyncDisposableStack` or `SuppressedError`. 2.1.337 constructs
  `AsyncDisposableStack` directly in 14 chunks, so the polyfill implements all
  three for real - without them **every tool call fails** with
  `AsyncDisposableStack is not defined`.
- The two bundled `.node` addons (`audio-capture`, `clipboard-napi`) are Linux
  x86-64 and cannot load on Haiku.
- Harmless noise on every run: `Cannot open directory
  /boot/system/non-packaged/data/ssl/certs/`. Node still validates TLS via its
  bundled roots.
- Unofficial repack, not an Anthropic build.

## Licence

The tooling in this repo - `tools/`, `packaging/`, `bridge/` and the
documentation - is MIT, see `LICENSE`.

**That does not extend to what it builds.** The resulting `.hpkg` contains
Claude Code itself, which is Anthropic's proprietary software under Anthropic
Terms. MIT covers the machinery for recovering and repacking it, not the
recovered program, and it is why no `.hpkg` is distributed here.
