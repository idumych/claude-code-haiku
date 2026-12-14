# Bun standalone module graph — format notes

Reverse-engineered from three `claude` binaries: 2.1.241 (single-bundle CJS),
2.1.312 (code-split ESM), 2.1.346 (bytecode-only). `unpack.mjs` implements it
and reproduces 2.1.241's known entry-module byte range exactly.

## Locating the graph

The executable ends with the 16-byte trailer `"\n---- Bun! ----\n"`, followed by
zero padding and then the ELF section-header table (so the trailer is *not* at
EOF — 56–62 KB of ELF tail follows it). Use the **last** occurrence of the magic;
an identical literal also appears inside Bun's own code section.

Let `T` = offset of the trailer's leading `\n`. A 32-byte **Offsets** struct sits
at `P = T - 32`. All integers are little endian.

| Offset | Type | Field | 2.1.241 | 2.1.312 | 2.1.346 |
|---|---|---|---|---|---|
| +0  | u64 | `byte_count` | 253439486 | 178170256 | 218972131 |
| +8  | u32 | `modules_ptr.offset` | 253438913 | 178000731 | 218962775 |
| +12 | u32 | `modules_ptr.length` | 572 | 146276 | 8268 |
| +16 | u32 | `entry_point_id` | 0 | 7 | 0 |
| +20 | u32 | *unknown* (always `byte_count - 1`) | 253439485 | 178170255 | 218971911 |
| +24 | u32 | *unknown* | 0 | 0 | 219 |
| +28 | u32 | *unknown* (varies per build) | 15 | 15359 | 16767 |

**The blob starts at `blob = P - byte_count`.** Every pointer in the graph is a
`StringPointer { offset: u32, length: u32 }` relative to `blob`. Confirmed three
ways: `blob + modules_ptr.offset` lands exactly on the record table in all three
binaries, `modules_ptr.length` is always an exact multiple of the record size,
and the recovered name pointers resolve to the `/$bunfs/root/...` string pool.

The +20 mirror of `byte_count` and the +24/+28 words were not needed; they are
left unread.

## Record table

`modules_ptr` addresses a packed array of **52-byte** records
(`records = modules_ptr.length / 52`: 11, 2813 and 159 respectively — always
integral, which is the main cross-check that 52 is right).

| Offset | Field | Notes |
|---|---|---|
| +0  | `name` (StringPointer) | the `/$bunfs/root/...` path the module is addressed by |
| +8  | `contents` (StringPointer) | the file's exact bytes |
| +16 | `sourcemap` (StringPointer) | `(0,0)` in every build seen |
| +24 | *bun-internal* (StringPointer) | only ever non-zero on the entry record |
| +32 | *unknown* (8 bytes) | zero throughout |
| +40 | `source_path` (StringPointer) | pre-bundle path, e.g. `/$bunfs/root/src/entrypoints/cli.js`; `(0,0)` for assets |
| +48 | `flags` (u32) | byte 0 = loader, byte 1 = encoding, byte 2 = module format |

`flags` byte 2 is the useful one: `2` = CJS (2.1.241's `@bun-cjs` entry), `1` = ESM
(2.1.312, 2.1.346). Assets carry `0x01000500` / `0x01000A00` (loader byte 0).

The record stride was established empirically rather than guessed: scanning the
table for every known name offset in 2.1.312 produced exactly 5392 hits for 5392
pooled names, with inter-hit deltas of only 40, 12 and 52 — i.e. a 52-byte record
holding two name pointers 40 bytes apart (`name` at +0, `source_path` at +40),
and 52 where `source_path` is null.

**The entry point is `records[entry_point_id]`**, not record 0 — it is 0 in
2.1.241/2.1.346 but 7 in 2.1.312.

## Layout differences between versions

| | 2.1.241 | 2.1.312 | 2.1.346 |
|---|---|---|---|
| Records | 11 | 2813 | 159 |
| Embedded bytes | 38.0 MB | 54.5 MB | 3.75 MB |
| Entry module format | CJS | ESM | ESM |
| Entry `contents` length | 28249679 | 26491 | **0** |
| JS source present | yes, one bundle | yes, 2585 chunks | **no** |
| Name strings | interleaved before each module's contents | pooled in one run before the table | pooled |

- **2.1.241** stores each module as `name\0[source_path\0]contents`, so the names sit
  next to the data. Its single entry module is CJS-wrapped: 87 bytes of
  `// @bun @bytecode @bun-cjs\n(function(exports, require, module, __filename, __dirname) {`
  then the bundle, then `})\n`.
- **2.1.312** pools all 5392 name strings contiguously (at 293195034..293364579)
  immediately before the record table, and splits the program into 2585 ESM
  chunks that import each other by absolute specifier,
  e.g. `import{b}from"/$bunfs/root/chunk-4zjjmes2.js"` and
  `await import("/$bunfs/root/chunk-z0by9v9h.js")`. Any attempt to run the
  recovered tree must therefore either materialise `/$bunfs/root/` or rewrite
  those specifiers — the paths are absolute, not relative.
- **2.1.346** keeps the same container but the entry record's `contents` is
  zero-length: only JSC bytecode ships. Just 6 `.js` files remain (native-addon
  loader shims plus vendored assets like `mermaid.min.js`). The bytecode is not
  reachable through `contents`; it presumably hangs off the +24 or +32 pointer,
  which this unpacker does not decode.

## Validation performed

- `unpack.mjs` on 2.1.241 writes 11 files; the recovered entry `cli` is 28249679
  bytes and **contains the known range `[304557420, 332807009)` at offset 87 with
  a byte-exact match**, bracketed by the 87-byte CJS wrapper prefix and `})\n`.
- 2.1.312: 2813 files written, 0 duplicate names, all 2813 on-disk sizes match
  their recorded lengths, 61 MB on disk.
