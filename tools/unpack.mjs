// unpack.mjs BINARY OUTDIR [--dry]
//
// Recovers every file embedded in a `bun build --compile` executable by parsing
// Bun's standalone module graph: a 32-byte Offsets struct sits immediately before
// the "\n---- Bun! ----\n" trailer, and points at a table of 52-byte records.
//
// Offsets struct (little endian, at P = trailer - 32):
//   +0  byte_count      u64   size of the serialized blob; blob starts at P - byte_count
//   +8  modules.offset  u32   blob-relative offset of the record table
//   +12 modules.length  u32   table size in bytes (always a multiple of 52)
//   +16 entry_point_id  u32   index of the entry record
//   +20 (byte_count-1)  u32   mirror of byte_count, purpose unclear
//   +24 unknown         u32
//   +28 unknown         u32   varies per build (15 / 15359 / 16767)
//
// Record (52 bytes; all pointers are blob-relative StringPointer{offset,length}):
//   +0  name        the /$bunfs/root/... path the module is addressed by
//   +8  contents    the file's bytes
//   +16 sourcemap
//   +24 (bun-internal; only ever set on the entry record)
//   +32 unknown
//   +40 source_path the original pre-bundle path, when recorded
//   +48 flags       byte 0 looks like the loader, byte 1 the encoding/format
import fs from 'node:fs';
import path from 'node:path';

const [binPath, outDir, ...flags] = process.argv.slice(2);
if (!binPath) { console.error('usage: unpack.mjs BINARY OUTDIR [--dry]'); process.exit(2); }
const dry = flags.includes('--dry');

const buf = fs.readFileSync(binPath);
const T = buf.lastIndexOf(Buffer.from('\n---- Bun! ----\n', 'latin1'));
if (T < 0) throw new Error('no Bun standalone trailer');
const P = T - 32;
const byteCount = Number(buf.readBigUInt64LE(P));
const blob = P - byteCount;
const tableOff = blob + buf.readUInt32LE(P + 8);
const tableLen = buf.readUInt32LE(P + 12);
const entryId = buf.readUInt32LE(P + 16);
if (tableLen % 52) throw new Error(`table length ${tableLen} is not a multiple of 52`);
if (blob < 0 || tableOff < blob || tableOff + tableLen > T) throw new Error('offsets out of range');
const count = tableLen / 52;

const ptr = (r, k) => [buf.readUInt32LE(r + k), buf.readUInt32LE(r + k + 4)];
const text = ([o, l]) => (l ? buf.subarray(blob + o, blob + o + l).toString('latin1') : '');

const files = [];
for (let i = 0; i < count; i++) {
  const r = tableOff + i * 52;
  const name = text(ptr(r, 0));
  const [co, cl] = ptr(r, 8);
  files.push({
    i, name,
    start: blob + co, length: cl,
    sourcemap: ptr(r, 16),
    sourcePath: text(ptr(r, 40)),
    flags: buf.readUInt32LE(r + 48),
    isEntry: i === entryId,
  });
}

console.log(`binary=${path.basename(binPath)} trailer=${T} blob_start=${blob} byte_count=${byteCount}`);
console.log(`table=${tableOff}+${tableLen} records=${count} entry_point_id=${entryId}`);
const entry = files[entryId];
console.log(`entry=${entry ? entry.name : '<out of range>'}${entry?.sourcePath ? ' (source: ' + entry.sourcePath + ')' : ''}`);
const total = files.reduce((a, f) => a + f.length, 0);
console.log(`total embedded bytes=${total}`);

if (!dry) {
  fs.mkdirSync(outDir, { recursive: true });
  for (const f of files) {
    const rel = f.name.startsWith('/$bunfs/root/') ? f.name.slice('/$bunfs/root/'.length) : f.name.replace(/^\/+/, '');
    const dest = path.join(outDir, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, buf.subarray(f.start, f.start + f.length));
  }
  fs.writeFileSync(path.join(outDir, '_manifest.json'), JSON.stringify(
    { binary: path.basename(binPath), blob, byteCount, tableOff, tableLen, count, entryId, files }, null, 1));
  console.log(`wrote ${files.length} files to ${outDir}`);
}
