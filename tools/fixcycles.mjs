// Repair the one semantic gap between Bun's require() and Node's: a top-level
// require of a module that is already mid-evaluation. Bun hands back the
// partial namespace; Node throws ERR_REQUIRE_CYCLE_MODULE. A static import has
// Bun's behaviour, so each site Node reports is converted into one — and only
// those sites, so every other require stays lazy and evaluation order holds.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const D = process.argv[2] || '/boot/home/config/non-packaged/data/claude_code_312';
const CMDS = [['--version'], ['--help'], ['mcp', 'list'], ['plugin', 'list'], ['config', 'list'], ['doctor'],
              ['--print', '--model', 'sonnet', 'hi']];
const CALL = /([A-Za-z_$][\w$]*)\("(\/boot\/[^"]+\.m?js)"\)/g;
let fixed = 0;

function run(argv) {
  try {
    execFileSync('node', ['--stack-trace-limit=60', '--import', `${D}/bun-polyfill.mjs`, `${D}/root/cli.mjs`, ...argv],
      { stdio: ['ignore', 'pipe', 'pipe'], timeout: 240000 });
    return '';
  } catch (e) { return (e.stderr || '').toString() + (e.stdout || '').toString(); }
}

for (let i = 0; i < 500; i++) {
  let err = '', which = '';
  for (const argv of CMDS) {
    const t = run(argv);
    if (/ERR_REQUIRE_CYCLE_MODULE/.test(t)) { err = t; which = argv.join(' '); break; }
  }
  if (!err) { console.log(`no require-cycle failures left after ${fixed} fixes`); break; }
  // The caller is the frame just below bun_require.mjs.
  const frames = err.split('\n');
  const k = frames.findIndex(l => l.includes('/bun_require.mjs:'));
  const m = k < 0 ? null : /\/root\/([A-Za-z0-9_.-]+):(\d+):(\d+)/.exec(frames[k + 1] || '');
  if (!m) { console.log(`stopped after ${fixed}: cannot find caller frame (${which})\n` + frames.slice(0, 20).join('\n')); break; }
  const [, file, lineNo, colNo] = m;
  const p = `${D}/root/${file}`;
  const src = fs.readFileSync(p, 'latin1');
  // Byte index of the reported line/column.
  const lines = src.split('\n');
  let base = 0;
  for (let j = 0; j < Number(lineNo) - 1; j++) base += lines[j].length + 1;
  const at = base + Number(colNo) - 1;
  CALL.lastIndex = Math.max(0, at - 80);
  const hit = CALL.exec(src);
  if (!hit || hit.index > at + 400) { console.log(`stopped after ${fixed}: no require call near ${file}:${lineNo}:${colNo}`); break; }
  const id = `__cyc${fixed}`;
  const patched = `import*as ${id} from"${hit[2]}";\n` + src.slice(0, hit.index) + id + src.slice(hit.index + hit[0].length);
  fs.writeFileSync(p, Buffer.from(patched, 'latin1'));
  fixed++;
  console.log(`${fixed}: ${file} -> ${hit[2].split('/').pop()}   (surfaced by: ${which})`);
}
