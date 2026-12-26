import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('private-check.mjs', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'private-check-'));
const list = join(dir, 'words.txt');
writeFileSync(list, '# made up\nZorba\n10.99.7.\n');

const git = (...args) =>
  spawnSync('git', ['-c', 'user.name=T', '-c', 'user.email=t@example.test', ...args], { cwd: dir, encoding: 'utf8' });
const check = (args, input = '', file = list) =>
  spawnSync(process.execPath, [script, ...args], {
    cwd: dir,
    input,
    encoding: 'utf8',
    env: { ...process.env, PRIVATE_WORDS_FILE: file },
  });

test('a private word is refused in any form, and never printed', () => {
  for (const text of ["Zorba's list", 'zorbaHours', 'ZorbaBuilds', 'forZorba', 'at 10.99.7.12']) {
    const run = check(['text'], text);
    assert.equal(run.status, 1, text);
    assert.doesNotMatch(run.stderr, /zorba|10\.99/i);
  }
  for (const text of ['Zorbas', 'azorba', '110.99.7.1', `${'x'.repeat(30)}/Zorba/${'y'.repeat(30)}`]) {
    assert.equal(check(['text'], text).status, 0, text);
  }
});

test('a push is refused for an earlier commit, even when a later one takes the word out', () => {
  git('init', '-q');
  for (const text of ['for Zorba', 'for Robin']) {
    writeFileSync(join(dir, 'page.txt'), `${text}\n`);
    git('add', 'page.txt');
    git('commit', '-qm', 'A page');
  }
  const head = git('rev-parse', 'HEAD').stdout.trim();
  const push = check(['push'], `refs/heads/x ${head} refs/heads/x ${'0'.repeat(40)}\n`);
  assert.equal(push.status, 1);
  assert.match(push.stderr, /page\.txt/);
});

test('without the list nothing goes through', () => {
  assert.equal(check(['text'], 'anything', join(dir, 'missing')).status, 2);
});
