// The safety rules have to answer at once whatever a command looks like: they run before it does, on the same thread
// as everything else, so a pattern that backtracks freezes the whole assistant. Run: npm test
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { ASK, BLOCK, SAFE, classifyCommand } from '../safety.mjs';

const LIMIT = 2000; // ms for one command: far more than it takes, far less than a freeze
const sp = (n) => ' '.repeat(n);
const slow = {
  'a loop over file names': 'for f in alpha.txt beta.txt gamma.txt delta.txt; do cp $f b; echo $f; done',
  'a loop over many names': `for f in ${'some-long-file-name.txt '.repeat(500)}; do cp $f b; echo $f; done`,
  'a loop over one long name': `for f in ${'a'.repeat(5000)}; do cp $f b; echo $f; done`,
  'spaces before the loop': `cd a${sp(5000)}&& for f in a b; do cp $f b; done`,
  'spaces after cd': `cd ${sp(5000)}x`,
  'spaces in the loop': `for f in a b; do echo${sp(5000)}|`,
  'spaces after the loop': `for f in a b; do echo $f > $f.txt; done &&${sp(5000)}|`,
  'backslashes after a stray quote': `echo it' "${'\\w'.repeat(2000)} '`,
  'many quotes after a stray one': `echo it' ${'"\\"'.repeat(2000)} '`,
  'a loop with many lines': `for f in a b; do echo $f > $f${'\n done x'.repeat(2000)}`,
  'the start of a fork bomb, many times': ':(){'.repeat(3000) + ':|:'.repeat(3000),
};
// Shells in shells: each level is judged once, however many ways it's reached.
const wrap = (list, n, end) => { let s = end; for (let i = 0; i < n; i++) s = `${list[i % list.length]} '${s.replace(/'/g, "'\\''")}'`; return s; };
const mixed = ['env bash -c', 'nohup sh -c', 'env -S bash -c', 'nice zsh -c', 'env -C /tmp sh -c', 'exec sh -c'];
Object.assign(slow, {
  'env bash -c, 20 deep': `${'env bash -c '.repeat(20)}ls`,
  'nohup bash -c, 20 deep': `${'nohup bash -c '.repeat(20)}ls`,
  'bash -c, 20 deep, around env': `${'bash -c '.repeat(20)}env`,
  'env -S bash -c, 16 deep': `${'env -S bash -c '.repeat(16)}ls`,
  'env bash -c, 100 deep': `${'env bash -c '.repeat(100)}ls`,
  'many wrappers mixed, 100 deep': `${mixed.join(' ')} `.repeat(17) + 'ls',
  'many wrappers mixed, quoted at each level': wrap(mixed, 9, 'ls'),
  'shells in substitutions': `${'env bash -c "$(nohup sh -c '.repeat(8)}ls`,
});
const time = (c) => { const t = performance.now(); classifyCommand(c, '/Users/ken'); return Math.round(performance.now() - t); };

// All of them in a process of its own first: a pattern that hangs can't be stopped from inside.
if (process.argv[2] === 'time') {
  for (const [label, c] of Object.entries(slow)) { console.log(label); const ms = time(c); assert.ok(ms < LIMIT, `${label}: ${ms} ms`); }
  process.exit(0);
}
const r = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'time'], { encoding: 'utf8', timeout: 30_000 });
assert.equal(r.status, 0, `too slow at "${r.stdout?.trim().split('\n').pop()}" ${r.stderr}`);

// What loops, quotes and fork bombs mean is as before.
const fresh = { exists: () => false };
for (const [c, want] of [
  ['for i in 1 2 3; do echo $i > ~/n$i.txt; done', SAFE], ['for i in $(seq 1 5); do echo "n $i" > ~/n${i}.txt; done', SAFE],
  ['mkdir -p ~/out && cd ~/out && for f in a.b c-d; do printf hi > $f.txt; done && ls -la', SAFE],
  ['for i in 1 2; do echo $i > ~/.ssh/k$i; done', BLOCK], ['for i in 1 2; do rm $i; done', ASK], ['for i in 1 2; do echo $(date) > ~/n$i; done', ASK],
  ['for i in $(seq 1 500); do echo $i > ~/n$i.txt; done', ASK], ['for i in *; do echo $i > ~/n.txt; done', ASK],
  ['rm ~/x && for i in 1 2; do echo $i > ~/n$i.txt; done', ASK], ['for i in 1 2; do echo $i > ~/n$i.txt; done && rm x', ASK],
  // With done on a line of its own.
  ['for i in 1 2 3; do\n echo $i > ~/n$i.txt\ndone', SAFE], ['for i in 1 2 3; do echo $i > ~/n$i.txt\n  done && ls', SAFE], ['for i in 1 2 3; do\n rm $i\ndone', ASK], ['for i in 1 2; do\n echo $i > ~/n$i.txt\n rm x\ndone', ASK], ['for i in 1 2; do\n echo $i > ~/n$i.txt\ndone\nrm x', ASK],
  // A line that goes on inside quotes is one word.
  ['bash -c "sudo \\\n ls"', BLOCK], ['bash -c "rm -rf \\\n ~"', BLOCK], ['"rm\\\n" -rf Documents', ASK], ['cat "/Users/ken/a b\\\n/fake.jks"', BLOCK],
  [':(){ :|:& };:', BLOCK], [': ( ) { : | : & } ; :', BLOCK], ['grep "a \\"b\\" c" notes.txt', SAFE],
]) assert.equal(classifyCommand(c, '/Users/ken', fresh).level, want, c);
// However deep, what's refused stays refused, and one command's answers don't stand in for another's.
for (const w of ['env bash -c ', 'nohup bash -c ', 'bash -c env ']) for (const n of [1, 5, 20, 100]) assert.equal(classifyCommand(`${w.repeat(n)}sudo ls`, '/Users/ken').level, BLOCK, `${w}x${n}`);
assert.notEqual(classifyCommand(`${'env bash -c '.repeat(20)}ls`, '/Users/ken').level, SAFE);
assert.equal(classifyCommand("env sh -c 'touch _raw/x'", '/Users/ken', { readOnly: ['/Users/ken/_raw'] }).level, BLOCK);
assert.equal(classifyCommand("env sh -c 'touch _raw/x'", '/Users/ken').level, ASK);
assert.equal(classifyCommand("env sh -c 'cat id_rsa'; cd ~/.ssh && env sh -c 'cat id_rsa'", '/Users/ken').level, BLOCK, 'the same text in another folder');
console.log('safety speed ok');
