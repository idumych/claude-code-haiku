// Self-check for the explicit-resource-management polyfill in bun-polyfill.mjs.
// Run: node tools/check-dispose.mjs   (exits non-zero on failure)
import assert from 'node:assert/strict';
await import(process.env.POLYFILL || '/boot/home/config/non-packaged/data/claude_code_337/bun-polyfill.mjs');

// order: entries dispose in reverse
{
  const log = [];
  const s = new DisposableStack();
  s.use({ [Symbol.dispose]() { log.push('a'); } });
  s.defer(() => log.push('b'));
  s.adopt('c', (v) => log.push(v));
  s.dispose();
  assert.deepEqual(log, ['c', 'b', 'a']);
  assert.equal(s.disposed, true);
}
// use() passes values through and tolerates null/undefined
{
  const s = new DisposableStack();
  const o = { [Symbol.dispose]() {} };
  assert.equal(s.use(o), o);
  assert.equal(s.use(null), null);
  assert.equal(s.use(undefined), undefined);
  s.dispose();
}
// a non-disposable object is a TypeError
{
  const s = new DisposableStack();
  assert.throws(() => s.use({}), TypeError);
  s.dispose();
}
// dispose() is idempotent; use() after disposal throws ReferenceError
{
  let n = 0;
  const s = new DisposableStack();
  s.defer(() => n++);
  s.dispose();
  s.dispose();
  assert.equal(n, 1);
  assert.throws(() => s.defer(() => {}), ReferenceError);
}
// move() transfers entries and disposes the original without running them
{
  const log = [];
  const s = new DisposableStack();
  s.defer(() => log.push('x'));
  const t = s.move();
  assert.equal(s.disposed, true);
  s.dispose();
  assert.deepEqual(log, []);
  t.dispose();
  assert.deepEqual(log, ['x']);
}
// two failures: newest is .error, previous becomes .suppressed
{
  const s = new DisposableStack();
  s.defer(() => { throw new Error('first'); });   // runs last
  s.defer(() => { throw new Error('second'); });  // runs first
  try { s.dispose(); assert.fail('should have thrown'); }
  catch (e) {
    assert.equal(e.name, 'SuppressedError');
    assert.equal(e.error.message, 'first');
    assert.equal(e.suppressed.message, 'second');
  }
}
// async: awaits each entry, in reverse, and prefers Symbol.asyncDispose
{
  const log = [];
  const s = new AsyncDisposableStack();
  s.use({ async [Symbol.asyncDispose]() { await null; log.push('async'); } });
  s.use({ [Symbol.dispose]() { log.push('syncFallback'); } });
  s.defer(async () => { await null; log.push('deferred'); });
  await s.disposeAsync();
  assert.deepEqual(log, ['deferred', 'syncFallback', 'async']);
  assert.equal(s.disposed, true);
}
// async disposal rejects rather than throwing synchronously
{
  const s = new AsyncDisposableStack();
  s.defer(async () => { throw new Error('boom'); });
  await assert.rejects(s.disposeAsync(), /boom/);
}
// the Symbol.dispose / Symbol.asyncDispose protocol methods are wired up
{
  let n = 0;
  const s = new DisposableStack();
  s.defer(() => n++);
  s[Symbol.dispose]();
  assert.equal(n, 1);
  const a = new AsyncDisposableStack();
  a.defer(() => n++);
  await a[Symbol.asyncDispose]();
  assert.equal(n, 2);
}
console.log('dispose polyfill: all checks passed');
