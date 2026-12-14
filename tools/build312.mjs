// build312.mjs SRCDIR OUTROOT
// Turns the files recovered from a bun --compile binary into a tree Node can
// run: absolute $bunfs specifiers repointed at OUTROOT, Bun-only syntax and
// Bun-only APIs rewritten onto the polyfill.
import fs from 'node:fs';
import path from 'node:path';

// outDir is where files are written; bakePrefix is the absolute path baked
// into the 237k module specifiers, i.e. where the tree will finally live.
const [src, outDir, bakeArg] = process.argv.slice(2);
const outRoot = bakeArg || outDir;
const isText = f => /\.(js|mjs)$/.test(f) || f === 'cli';
const prewarm = new Set();
const stats = { files: 0, rewritten: 0, usingDecls: 0, metaRequire: 0, bareRequire: 0, specifiers: 0, jsRequires: 0, cycleFixes: 0 };

function transform(s) {
  const before = s;
  const n = (re) => (s.match(re) || []).length;
  stats.specifiers += n(/\/\$bunfs\/root\//g);
  s = s.split('/$bunfs/root/').join(outRoot + '/');
  // Node has no explicit resource management; these spans' dispose is a no-op here.
  stats.usingDecls += n(/\bawait using [A-Za-z_$][\w$]*=/g) + n(/\busing [A-Za-z_$][\w$]*=/g);
  s = s.replace(/\bawait using ([A-Za-z_$][\w$]*)=/g, 'const $1 =')
       .replace(/\busing ([A-Za-z_$][\w$]*)=/g, 'const $1 =');
  // import.meta.dir is Bun's spelling of import.meta.dirname.
  s = s.replace(/import\.meta\.dirname/g, '\x00DIRNAME\x00')
       .replace(/import\.meta\.dir\b/g, '\x00DIRNAME\x00')
       .split('\x00DIRNAME\x00').join('import.meta.dirname');
  stats.metaRequire += n(/import\.meta\.require/g);
  s = s.split('import.meta.require').join('__bunRequire');
  stats.bareRequire += n(/\brequire\s*\(/g);
  s = s.replace(/\brequire\s*\(/g, '__bunRequire(');
  s = s.split('"bun:jsc"').join(`"${outRoot}/bun_jsc_stub.mjs"`)
       .split("'bun:jsc'").join(`'${outRoot}/bun_jsc_stub.mjs'`)
       .split('"bun:ffi"').join(`"${outRoot}/bun_ffi_stub.mjs"`)
       .split("'bun:ffi'").join(`'${outRoot}/bun_ffi_stub.mjs'`);
  // Bun's require() of an ESM module is lazy, synchronous and cycle-tolerant.
  // Node's require(esm) is lazy and synchronous but throws on a cycle, so the
  // targets are pre-evaluated at startup (see bun_prewarm.mjs) and the call
  // sites stay lazy — hoisting them to static imports would reorder evaluation.
  for (const m of s.match(/__bunRequire\("([^"]*\.m?js)"\)/g) || []) {
    stats.jsRequires++;
    prewarm.add(m.slice(15, -2));
  }
  if (s.includes('__bunRequire'))
    s = `import{makeRequire as __mr}from"${outRoot}/bun_require.mjs";const __bunRequire=__mr(import.meta.url);\n` + s;
  if (s !== before) stats.rewritten++;
  return s;
}

// Sites where Bun's cycle-tolerant require() has to become a static import:
// the module is required at top level while already mid-evaluation, which
// Node's require(esm) rejects. Found by running the CLI, not by guessing —
// see fixcycles.mjs. Keyed by file, value is the required module's basename.
const CYCLE_FIXES = { 'chunk-7dmym6x9.js': ['chunk-z0r64vv7.js'], 'chunk-e7v5b1rc.js': ['chunk-dsvx113c.js'] };

function applyCycleFixes(name, s) {
  for (const target of CYCLE_FIXES[name] ?? []) {
    const call = new RegExp(`([A-Za-z_$][\\w$]*)\\("${outRoot.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/${target}"\\)`);
    const hit = call.exec(s);
    if (!hit) { console.error(`cycle fix for ${name} -> ${target} did not apply`); process.exitCode = 1; continue; }
    const id = '__cyc_' + target.replace(/[^\w]/g, '_');
    s = `import*as ${id} from"${outRoot}/${target}";\n` + s.slice(0, hit.index) + id + s.slice(hit.index + hit[0].length);
    stats.cycleFixes++;
  }
  return s;
}

function walk(dir, rel = '') {
  for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
    const r = path.join(rel, e.name);
    if (e.isDirectory()) { fs.mkdirSync(path.join(outDir, r), { recursive: true }); walk(dir, r); continue; }
    if (e.name === '_manifest.json') continue;
    stats.files++;
    const from = path.join(dir, r), to = path.join(outDir, r);
    if (isText(e.name)) fs.writeFileSync(to, Buffer.from(applyCycleFixes(e.name, transform(fs.readFileSync(from, 'latin1'))), 'latin1'));
    else fs.copyFileSync(from, to);
  }
}

fs.rmSync(outDir, { recursive: true, force: true });
fs.mkdirSync(outDir, { recursive: true });
walk(src);
fs.writeFileSync(path.join(outDir, 'bun_require.mjs'), `// Bun's require() also loads non-JS embedded files, returning text for text
// loaders. Node would try to parse those as JavaScript, so serve them here.
import { createRequire } from 'node:module';
import fs from 'node:fs';
const TEXT = /\\.(txt|md|html|htm|css|svg|py|sh|bash|ts|tsx|jsx|yaml|yml|toml|xml|csv)$/i;
export function makeRequire(url) {
  const req = createRequire(url);
  return (id) => (typeof id === 'string' && TEXT.test(id) ? fs.readFileSync(id, 'utf8') : req(id));
}
`);
fs.writeFileSync(path.join(outDir, 'bun_jsc_stub.mjs'), `// Stand-in for bun:jsc — Claude Code uses it only for heap and bytecode stats.
export const heapStats = () => ({ heapSize: 0, heapCapacity: 0, objectCount: 0, objectTypeCounts: {}, protectedObjectTypeCounts: {} });
export const bytecodeOrderStats = () => null;
export const edenGC = () => { if (typeof global.gc === 'function') global.gc(); };
export const fullGC = edenGC;
export const memoryUsage = () => process.memoryUsage();
export default { heapStats, bytecodeOrderStats, edenGC, fullGC, memoryUsage };
`);
fs.writeFileSync(path.join(outDir, 'bun_ffi_stub.mjs'), `// Stand-in for bun:ffi — no FFI under Node.
export const dlopen = () => { throw new Error('bun:ffi is not available under Node'); };
export const suffix = '.so';
export const FFIType = {};
export const read = {};
export default { dlopen, suffix, FFIType, read };
`);
fs.writeFileSync(path.join(outDir, 'bun_prewarm.mjs'), `// Every module reached through Bun's require(). Fully evaluating them before
// the entry point runs keeps Node's require(esm) from ever landing on a module
// that is still mid-evaluation, which it rejects as a cycle.
const mods = ${JSON.stringify([...prewarm], null, 1)};
for (const m of mods) { try { await import(m); } catch (e) { if (process.env.CLAUDE_312_DEBUG) console.error('prewarm', m, e.message); } }
`);
// .js files in this tree are ESM.
fs.writeFileSync(path.join(outDir, 'package.json'), JSON.stringify({ type: 'module' }, null, 2) + '\n');
// Node needs a known extension on the entry it is handed.
fs.copyFileSync(path.join(outDir, 'cli'), path.join(outDir, 'cli.mjs'));
console.log(stats);
