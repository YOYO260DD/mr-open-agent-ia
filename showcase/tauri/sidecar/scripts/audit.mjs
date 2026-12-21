// Cheap bug report for the sidecar: syntax of every file, failing tests only, and known Windows pitfalls.
// Prints a short list (file:line + why) so nobody has to read the whole code. Run: node scripts/audit.mjs [--no-tests]
import { readdirSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const files = readdirSync(root).filter((f) => f.endsWith('.mjs'));
const out = [];

// 1. Syntax.
for (const f of files) {
  const r = spawnSync(process.execPath, ['--check', join(root, f)], { encoding: 'utf8' });
  if (r.status) out.push(`SYNTAXE ${f}: ${r.stderr.split('\n').find((l) => /Error/.test(l)) ?? 'erreur'}`);
}

// 2. Known pitfalls, line by line.
const RULES = [
  [/\$input\s*\|/, 'PowerShell lit stdin dans la page de code console : accents cassés (passer en base64/UTF-8)'],
  [/execSync\(`[^`]*\$\{/, 'commande shell construite avec ${} : injection possible'],
  [/catch\s*\{\s*\}/, 'erreur avalée sans trace'],
  [/\bTODO\b|\bFIXME\b/, 'TODO/FIXME restant'],
  [/console\.log\(/, 'console.log oublié (le stdout sert au protocole)'],
];
for (const f of files) {
  readFileSync(join(root, f), 'utf8').split('\n').forEach((line, i) => {
    for (const [re, why] of RULES) if (re.test(line)) out.push(`${f}:${i + 1} ${why}`);
  });
}

// 3. Tests: only the failing ones.
if (!process.argv.includes('--no-tests')) {
  const r = spawnSync('npm', ['test', '--silent'], { cwd: root, encoding: 'utf8', shell: true, timeout: 600_000 });
  const fails = `${r.stdout}\n${r.stderr}`.split('\n').filter((l) => /^\s*(not ok|✖)|Error \[|AssertionError|^\S+\.test\.mjs.*(fail|FAIL)|^# fail [1-9]/.test(l));
  if (r.status && !fails.length) fails.push(`npm test a échoué (code ${r.status}) : ${`${r.stdout}${r.stderr}`.trim().split('\n').slice(-3).join(' | ')}`);
  for (const l of [...new Set(fails)].slice(0, 60)) out.push(`TEST ${l.trim()}`);
}

console.log(out.length ? out.join('\n') : 'Aucun problème trouvé.');
console.log(`\n${out.length} signalement(s) sur ${files.length} fichiers.`);
process.exitCode = out.some((l) => l.startsWith('SYNTAXE') || l.startsWith('TEST')) ? 1 : 0;
