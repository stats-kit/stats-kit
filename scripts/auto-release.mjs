// Prepares an automatic release (workflow release.yml): when the packages or their dependencies changed on main since the last
// version tag, makes sure package.json carries a version without a tag. If a pull request already changed the version, it is kept;
// otherwise the patch number is raised, with the changelog and the README. The caller commits and runs publish-tag.mjs.
//   node scripts/auto-release.mjs          → edits the files
//   node scripts/auto-release.mjs --check  → only says what it would do
// Output `version=X.Y.Z` (and `bumped=true|false`), or `version=` when there is nothing to release; also written to $GITHUB_OUTPUT.
import { execFileSync } from 'node:child_process';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trim();
const output = (version, bumped) => {
  const text = `version=${version}\nbumped=${bumped}\n`;
  process.stdout.write(text);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, text);
};

const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
const tags = git('tag', '-l', 'v*', '--sort=-v:refname').split('\n').filter((t) => /^v\d+\.\d+\.\d+$/.test(t));
const last = tags[0];
if (!last) throw new Error('No version tag found: fetch the tags first.');
// A tag sits on a commit of its own (built packages): its parent is the released commit of main. Documentation, CI, tests of the
// .NET server and demo are not part of what is released.
const base = git('rev-parse', `${last}^{commit}~1`);
const changed = git('diff', '--name-only', base, 'HEAD', '--', 'package.json', 'package-lock.json', 'packages', ':(exclude)packages/dotnet/test');

if (!changed) {
  console.log(`Nothing to release since ${last}.`);
  output('', false);
} else if (!tags.includes(`v${pkg.version}`)) {
  console.log(`Version ${pkg.version} has no tag yet: released as it is.`);
  output(pkg.version, false);
} else {
  const [major, minor, patch] = last.slice(1).split('.').map(Number);
  const version = `${major}.${minor}.${patch + 1}`;
  const subjects = git('log', '--format=%s', `${base}..HEAD`, '--', 'package.json', 'package-lock.json', 'packages').split('\n');
  console.log(`${changed.split('\n').length} file(s) changed since ${last}: version ${version}.`);
  if (!process.argv.includes('--check')) {
    const edit = (file, change) => {
      const before = readFileSync(file, 'utf8');
      const after = change(before);
      if (after === before) throw new Error(`${file}: nothing to change for version ${version}`);
      writeFileSync(file, after);
    };
    edit('package.json', (s) => s.replace(`"version": "${pkg.version}"`, () => `"version": "${version}"`));
    edit('package-lock.json', (s) => {
      const lock = JSON.parse(s);
      lock.version = version;
      lock.packages[''].version = version;
      return JSON.stringify(lock, null, 2) + '\n';
    });
    edit('README.md', (s) => s.replace(`npm i github:stats-kit/stats-kit#v${pkg.version}`, () => `npm i github:stats-kit/stats-kit#v${version}`));
    const notes = subjects.map((l) => `- ${l}`).join('\n');
    edit('CHANGELOG.md', (s) => s.replace(/\r?\n## /, () => `\n## ${version}\n\nAutomatic release.\n\n${notes}\n\n## `));
  }
  output(version, true);
}
