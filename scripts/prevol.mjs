#!/usr/bin/env node
// Pre-flight: replays locally, quickly, what the CI (.github/workflows/ci.yml) would fail on, restricted to what the branch changes
// compared with origin/main (git merge-base). Run by the global pre-push hook through `npm run prevol`; also runnable by hand.
//   npm run prevol                 checks chosen from the changed files
//   PREVOL_ALL=1 npm run prevol    every check, whatever the changes
// Every check gives its verdict even if a previous one failed; exit code 1 if any is red. See README, "Pre-flight".
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

// Upper-case drive letter: Vitest started from "d:\" loads itself twice on Windows ("failed to find the runner").
const root = path.resolve(fileURLToPath(new URL('..', import.meta.url))).replace(/^[a-z]:/, (d) => d.toUpperCase());
process.chdir(root);

// Success marker: a pre-push hook may not trust exit code 0 alone (a pre-flight killed from outside can return it). It passes
// PREVOL_TEMOIN=<file>, written at the very end of a green run. Removed from the environment so that child processes do not inherit it.
const successMarker = process.env.PREVOL_TEMOIN;
delete process.env.PREVOL_TEMOIN;

const git = (...args) => {
  try {
    return execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
};
const base = git('merge-base', 'HEAD', 'origin/main');
const all = process.env.PREVOL_ALL === '1' || !base;
const changed = base
  ? [...new Set([...git('diff', '--name-only', '--no-renames', base).split('\n'), ...git('ls-files', '--others', '--exclude-standard').split('\n')])].filter(Boolean)
  : [];

const t0 = Date.now();
console.log(`pre-flight: ${all ? 'every check' : `${changed.length} file(s) changed since ${base.slice(0, 7)} (merge-base with origin/main)`}`);
if (!base) console.log('  origin/main not found: every check is run.');

// Which checks a file calls for. A file outside the documentation that matches no rule runs every check (safe default).
const DOCS = /^(docs\/|screenshots\/|LICENSE$|CHANGELOG\.md$)|\.md$/;
const DEPS = /^(package\.json|package-lock\.json|\.nvmrc|tsconfig[^/]*\.json)$/;
const rules = {
  types: /\.(ts|mts|json)$/,
  schema: /^(packages\/contract\/|scripts\/schema\.mjs$)/,
  unit: /^(packages\/(contract|server)\/|demo\/fake\/|vitest\.config\.ts$)/, // the server tests import demo/fake
  angular: /^(packages\/(angular|contract)\/|angular\.json$)/,
  build: /^(packages\/(contract|server|angular)\/|angular\.json$)/,
  dotnet: /^(packages\/(contract|server|dotnet)\/|demo\/fake\/|scripts\/dotnet-)/, // the golden fixtures come from demo/fake
  e2e: /^(e2e\/|demo\/|packages\/(contract|server|angular)\/|playwright\.config\.ts$|angular\.json$)/,
};
const known = /^(packages\/(contract|server|angular|dotnet)\/|e2e\/|demo\/|scripts\/(schema\.mjs|dotnet-)|vitest\.config\.ts$|playwright\.config\.ts$|angular\.json$)/;
const code = changed.filter((f) => !DOCS.test(f));
const everything = all || code.some((f) => DEPS.test(f) || !known.test(f));
const needs = (k) => everything || code.some((f) => rules[k].test(f));
// Only end-to-end specifications changed: just those; anything else the e2e depend on: the whole suite (under a minute).
const e2eOnlySpecs = !everything && code.filter((f) => rules.e2e.test(f)).every((f) => /^e2e\/.*\.spec\.ts$/.test(f));
const specs = code.filter((f) => /^e2e\/.*\.spec\.ts$/.test(f) && existsSync(f));

const results = [];
const notes = [];
function step(name, command, env = {}) {
  const start = Date.now();
  console.log(`\n▶ ${name}\n  $ ${command}`);
  const r = spawnSync(command, { stdio: 'inherit', shell: true, cwd: root, env: { ...process.env, ...env } });
  const s = Math.round((Date.now() - start) / 1000);
  const ok = r.status === 0;
  results.push({ name, ok, s });
  console.log(`${ok ? '✔' : '✘'} ${name}: ${ok ? 'green' : `RED (exit ${r.status ?? r.signal})`} in ${s} s`);
  return ok;
}
const has = (cmd) => spawnSync(`${cmd} --version`, { stdio: 'ignore', shell: true }).status === 0;

if (!all && code.length === 0) notes.push('documentation only: no build or test to replay.');

// CI job "Secret scanning (gitleaks)": here only the commits of the branch (the CI scans the whole history).
if (base && git('rev-list', '--count', `${base}..HEAD`) !== '0') {
  if (has('gitleaks')) step('Secrets (gitleaks, commits of the branch)', `gitleaks git --no-banner --redact --config .gitleaks.toml --log-opts="${base}..HEAD" .`);
  else notes.push('gitleaks is not installed: secret scanning is left to the CI.');
}
// CI job "Tests (server, contract, components) and build", same order.
if (needs('types')) step('Types (tsc)', 'npm run --silent typecheck');
if (needs('schema')) step('JSON schema up to date', 'npm run --silent schema:check');
if (needs('unit')) step('Server and contract (Vitest, coverage thresholds)', 'npm test');
if (needs('angular')) step('Angular components (coverage)', 'npm run --silent test:angular');
if (needs('build')) step('Build the packages', 'npm run --silent build');
// CI job ".NET server".
if (needs('dotnet')) {
  step('.NET data and contract fixtures up to date', 'npm run --silent dotnet:check');
  if (has('dotnet')) step('.NET server (xUnit)', 'cd packages/dotnet && dotnet test --project test/StatsKit.Server.Tests');
  else notes.push('dotnet is not installed: the .NET tests are left to the CI.');
}
// CI job "End to end (Playwright, Chrome)". CI=1 as on GitHub: test.only forbidden, servers never reused, one retry.
if (needs('e2e')) {
  if (step('Demo build', 'npm run --silent demo:build')) {
    const target = e2eOnlySpecs && specs.length ? specs.join(' ') : '';
    step(`End to end (Playwright${target ? `: ${specs.length} changed spec(s)` : ', whole suite'})`, `npx playwright test ${target}`.trim(), { CI: '1' });
  }
}
if (code.some((f) => f.startsWith('.github/'))) notes.push('workflow changes (.github/) cannot be run locally: the CI tells.');

const total = Math.round((Date.now() - t0) / 1000);
const red = results.filter((r) => !r.ok);
console.log('\npre-flight summary');
for (const r of results) console.log(`  ${r.ok ? '✔' : '✘'} ${r.name} (${r.s} s)`);
for (const n of notes) console.log(`  · ${n}`);
console.log(red.length ? `pre-flight: RED in ${total} s (${red.map((r) => r.name).join(', ')})` : `pre-flight: green in ${total} s`);
if (!red.length && successMarker) writeFileSync(successMarker, '');
process.exit(red.length ? 1 : 0);
