// Bun global polyfill for running Claude Code 2.1.312 under Node.js on Haiku/Renku.
// Only the APIs this build actually reaches are implemented. Anything that is
// feature-detected upstream (Image, WebView, Terminal) is deliberately left
// undefined so Claude Code takes its own "not available" path instead of
// hitting a throwing stub.
import crypto from 'node:crypto';
import child_process from 'node:child_process';
import zlib from 'node:zlib';
import fs from 'node:fs';
import stripAnsi from 'strip-ansi';
import stringWidth from 'string-width';
import wrapAnsi from 'wrap-ansi';
import semver from 'semver';
import YAMLmod from 'yaml';

const notImpl = (name) => (...args) => {
  throw Object.assign(new Error(`Bun.${name} is not implemented in this Node polyfill`), { code: 'ERR_BUN_UNSUPPORTED' });
};

function hashImpl(input) {
  const buf = Buffer.from(input);
  return crypto.createHash('sha256').update(buf).digest().readBigUInt64BE(0);
}

// Slice by visible column range, keeping every escape sequence. Used by the TUI
// renderer on every frame, so it must not drop styling or miscount wide glyphs.
function sliceAnsi(input, begin, end) {
  const s = String(input ?? '');
  let out = '', col = 0, i = 0;
  while (i < s.length) {
    if (s[i] === '\x1b') {
      const m = /^\x1b(?:\[[0-9;:?]*[ -\/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])/.exec(s.slice(i));
      if (m) { out += m[0]; i += m[0].length; continue; }
    }
    const cp = String.fromCodePoint(s.codePointAt(i));
    const w = stringWidth(cp);
    if (col >= begin && col + w <= end) out += cp;
    col += w;
    i += cp.length;
    if (col >= end) break;
  }
  return out;
}

const BunPolyfill = {
  version: process.versions.node + ' (node-polyfill)',
  revision: 'node-polyfill',
  main: process.argv[1] ?? '',
  isStandaloneExecutable: false,
  stringWidth: (s) => stringWidth(String(s ?? '')),
  wrapAnsi: (s, cols, opts) => wrapAnsi(String(s ?? ''), cols, opts),
  stripANSI: (s) => stripAnsi(String(s ?? '')),
  sliceAnsi,
  hash: Object.assign(hashImpl, {
    wyhash: hashImpl,
    adler32: (b) => { const buf = Buffer.from(b); let a = 1, c = 0; for (const x of buf) { a = (a + x) % 65521; c = (c + a) % 65521; } return ((c << 16) | a) >>> 0; },
    crc32: (b) => { const buf = Buffer.from(b); let crc = ~0 >>> 0; for (const x of buf) { crc ^= x; for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xEDB88320 & -(crc & 1)); } return (~crc) >>> 0; },
  }),
  SHA256: Object.assign(
    class SHA256 {
      constructor() { this._h = crypto.createHash('sha256'); }
      update(d) { this._h.update(Buffer.from(d)); return this; }
      digest(enc) { return enc ? this._h.digest(enc) : new Uint8Array(this._h.digest()); }
    },
    { hash: (d, enc) => { const h = crypto.createHash('sha256').update(Buffer.from(d)); return enc ? h.digest(enc) : new Uint8Array(h.digest()); } },
  ),
  semver: {
    satisfies: (v, r) => { try { return semver.satisfies(v, r); } catch { return false; } },
    order: (a, b) => semver.compare(a, b),
  },
  YAML: { parse: (s) => YAMLmod.parse(s), stringify: (o) => YAMLmod.stringify(o) },
  TOML: { parse: notImpl('TOML.parse') },
  JSONL: {
    parse: (s) => String(s).split(/\r?\n/).filter(Boolean).map((l) => JSON.parse(l)),
    stringify: (arr) => arr.map((x) => JSON.stringify(x)).join('\n') + '\n',
  },
  deepEquals: (a, b) => { try { return JSON.stringify(a) === JSON.stringify(b); } catch { return a === b; } },
  which: (name) => {
    try {
      const out = child_process.execSync(`which ${name}`, { stdio: ['ignore', 'pipe', 'ignore'] }).toString().trim();
      return out || null;
    } catch { return null; }
  },
  sleepSync: (ms) => { const end = Date.now() + Number(ms); while (Date.now() < end) {} },
  zstdDecompressSync: (b) => new Uint8Array(zlib.zstdDecompressSync(Buffer.from(b))),
  zstdDecompress: (b) => new Promise((res, rej) =>
    zlib.zstdDecompress(Buffer.from(b), (e, r) => (e ? rej(e) : res(new Uint8Array(r))))),
  zstdCompressSync: (b) => new Uint8Array(zlib.zstdCompressSync(Buffer.from(b))),
  file: (p) => ({
    name: String(p),
    text: async () => fs.promises.readFile(p, 'utf8'),
    json: async () => JSON.parse(await fs.promises.readFile(p, 'utf8')),
    arrayBuffer: async () => (await fs.promises.readFile(p)).buffer,
    bytes: async () => new Uint8Array(await fs.promises.readFile(p)),
    exists: async () => fs.promises.access(p).then(() => true, () => false),
    get size() { try { return fs.statSync(p).size; } catch { return 0; } },
  }),
  gc: () => { if (typeof global.gc === 'function') global.gc(); },
  generateHeapSnapshot: () => ({ nodes: [], edges: [] }),
  embeddedFiles: [],
  get stdin() { return process.stdin; },
  unsafe: { arrayBufferToString: (b) => Buffer.from(b).toString('latin1'), gcAggressionLevel: () => 0 },
  spawn: notImpl('spawn'),
  spawnSync: notImpl('spawnSync'),
  serve: notImpl('serve'),
  listen: notImpl('listen'),
  connect: notImpl('connect'),
  FetchSession: notImpl('FetchSession'),
  SQL: notImpl('SQL'),
  Transpiler: class { transformSync(s) { return s; } },
  // Deliberately NOT defined, all three are feature-detected upstream:
  //   Image, WebView, Terminal
};

globalThis.Bun = BunPolyfill;

// ---------------------------------------------------------------------------
// Explicit resource management. Node 22 has Symbol.dispose and
// Symbol.asyncDispose but not SuppressedError, DisposableStack or
// AsyncDisposableStack — V8 only exposes those from Node 24. Claude Code 2.1.337
// constructs AsyncDisposableStack directly in 14 chunks, which the `using` ->
// `const` rewrite in build312.mjs does not cover, so these have to work rather
// than merely exist. Semantics follow the explicit-resource-management
// proposal's DisposeResources: entries run in reverse, and a second failure
// wraps the pending one as SuppressedError{error: newest, suppressed: previous}.
if (typeof globalThis.SuppressedError !== 'function') {
  globalThis.SuppressedError = class SuppressedError extends Error {
    constructor(error, suppressed, message) {
      super(message);
      this.name = 'SuppressedError';
      this.error = error;
      this.suppressed = suppressed;
    }
  };
}

const SUPPRESS_MSG = 'An error was suppressed during disposal';

function takeDisposeMethod(value, async) {
  if (value === null || value === undefined) return null;
  if (async) {
    const m = value[Symbol.asyncDispose];
    if (m !== null && m !== undefined) {
      if (typeof m !== 'function') throw new TypeError('Symbol.asyncDispose is not a function');
      return () => m.call(value);
    }
  }
  const d = value[Symbol.dispose];
  if (d !== null && d !== undefined) {
    if (typeof d !== 'function') throw new TypeError('Symbol.dispose is not a function');
    return () => d.call(value);
  }
  throw new TypeError('Object is not disposable');
}

function disposeSync(entries) {
  let has = false, pending;
  for (let i = entries.length - 1; i >= 0; i--) {
    try { entries[i](); }
    catch (e) { pending = has ? new globalThis.SuppressedError(e, pending, SUPPRESS_MSG) : e; has = true; }
  }
  if (has) throw pending;
}

async function disposeAsync(entries) {
  let has = false, pending;
  for (let i = entries.length - 1; i >= 0; i--) {
    try { await entries[i](); }
    catch (e) { pending = has ? new globalThis.SuppressedError(e, pending, SUPPRESS_MSG) : e; has = true; }
  }
  if (has) throw pending;
}

function makeStack(async) {
  const entries = new WeakMap();
  const state = new WeakMap();
  const live = (self) => {
    if (!entries.has(self)) throw new TypeError('Receiver is not a disposable stack');
    if (state.get(self)) throw new ReferenceError('Disposable stack is already disposed');
    return entries.get(self);
  };
  class Stack {
    constructor() { entries.set(this, []); state.set(this, false); }
    get disposed() { return state.get(this) === true; }
    use(value) { const d = takeDisposeMethod(value, async); if (d) live(this).push(d); else live(this); return value; }
    defer(onDispose) {
      if (typeof onDispose !== 'function') throw new TypeError('onDispose is not a function');
      live(this).push(onDispose);
    }
    adopt(value, onDispose) {
      if (typeof onDispose !== 'function') throw new TypeError('onDispose is not a function');
      live(this).push(() => onDispose(value));
      return value;
    }
    move() {
      const taken = live(this);
      const next = new Stack();
      entries.set(next, taken);
      entries.set(this, []);
      state.set(this, true);
      return next;
    }
  }
  const finish = function () {
    if (state.get(this)) return async ? Promise.resolve() : undefined;
    const taken = entries.get(this);
    state.set(this, true);
    entries.set(this, []);
    return async ? disposeAsync(taken) : disposeSync(taken);
  };
  Object.defineProperty(Stack.prototype, async ? 'disposeAsync' : 'dispose', { value: finish, writable: true, configurable: true });
  Object.defineProperty(Stack.prototype, async ? Symbol.asyncDispose : Symbol.dispose, { value: finish, writable: true, configurable: true });
  return Stack;
}

if (typeof globalThis.DisposableStack !== 'function') {
  globalThis.DisposableStack = Object.defineProperty(makeStack(false), 'name', { value: 'DisposableStack' });
}
if (typeof globalThis.AsyncDisposableStack !== 'function') {
  globalThis.AsyncDisposableStack = Object.defineProperty(makeStack(true), 'name', { value: 'AsyncDisposableStack' });
}
