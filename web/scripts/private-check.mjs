#!/usr/bin/env node
// Refuses private words before they leave this machine: this repository is public.
//
//   private-check.mjs push                git's pre-push hook, refs on stdin (`make hooks` installs it)
//   private-check.mjs commits <range...>  every commit in a range: messages, file names, added lines
//   private-check.mjs text [file]         a pull request's title or text; stdin without a file
//
// The words are one per line in ~/.config/opencozy-next/private-words.txt, or PRIVATE_WORDS_FILE, and
// never in the repository. The output names the place, never the word.
// Exits with 1 when it finds something and 2 when it can't check.

import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const LOCK_FILES = /(^|\/)(Cargo\.lock|package-lock\.json|pnpm-lock\.yaml|go\.sum)$/;
const escape = (word) => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A name also counts inside `nameHours`, `NameBuilds` and `forName`; the rest only on its own. */
function patterns(word) {
  const before = /^\w/.test(word) ? '(?<![A-Za-z0-9])' : '';
  const after = /\w$/.test(word) ? '(?![A-Za-z0-9])' : '';
  const all = [new RegExp(`${before}${escape(word)}${after}`, 'i')];
  if (/^[A-Za-z]+$/.test(word)) {
    const small = word.toLowerCase();
    const big = small[0].toUpperCase() + small.slice(1);
    all.push(new RegExp(`(?<![A-Za-z0-9])(${small}|${big})(?=[A-Z][a-z])|(?<=[a-z])${big}(?![a-z])`));
  }
  return all;
}

function fail(why) {
  console.error(`Private words: ${why}`);
  process.exit(2);
}

function words() {
  const file = process.env.PRIVATE_WORDS_FILE ?? join(homedir(), '.config/opencozy-next/private-words.txt');
  let text;
  try {
    text = readFileSync(file, 'utf8');
  } catch {
    fail("can't read the word list, so nothing was checked. AGENTS.md says where it goes.");
  }
  const list = text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));
  if (list.length === 0) fail('the word list is empty, so nothing was checked.');
  return list.map((word) => ({ plain: word.toLowerCase(), forms: patterns(word) }));
}

function git(...args) {
  const run = spawnSync('git', args, { encoding: 'utf8', maxBuffer: 1 << 30 });
  if (run.status !== 0) fail(`git ${args[0]} failed, so nothing was checked.`);
  return run.stdout;
}

const list = words();
const found = new Set();

function scan(where, text) {
  const lower = text.toLowerCase();
  const near = list.filter(({ plain }) => lower.includes(plain));
  if (near.length === 0) return;
  text.split('\n').forEach((line, i) => {
    // Hashes and packed data are long unbroken strings.
    const read = line.replace(/[A-Za-z0-9+/=]{40,}/g, ' ');
    if (near.some(({ forms }) => forms.some((form) => form.test(read)))) found.add(`${where}, line ${i + 1}`);
  });
}

function commits(...range) {
  for (const id of git('rev-list', ...range).split('\n').filter(Boolean)) {
    const short = id.slice(0, 9);
    const tree = ['diff-tree', '--root', '--no-commit-id', '-r', '-m'];
    scan(`${short} message`, git('log', '-1', '--format=%B', id));
    const paths = git(...tree, '--name-only', '--diff-filter=d', '-z', id);
    if (!paths) continue;
    scan(`${short} a file name`, paths.replaceAll('\0', '\n'));
    let path = '';
    const added = new Map();
    for (const line of git(...tree, '-p', '--text', '-U0', id).split('\n')) {
      if (line.startsWith('+++ ')) path = line.slice(6);
      else if (line.startsWith('+') && !LOCK_FILES.test(path)) {
        if (!added.has(path)) added.set(path, []);
        added.get(path).push(line.slice(1));
      }
    }
    for (const [file, lines] of added) scan(`${short} ${file}, added text`, lines.join('\n'));
  }
}

const [mode, ...rest] = process.argv.slice(2);
if (mode === 'push') {
  for (const ref of readFileSync(0, 'utf8').split('\n').filter(Boolean)) {
    const [, local, remoteRef] = ref.split(' ');
    if (!/[^0]/.test(local)) continue; // a branch being deleted
    scan('a branch name', remoteRef);
    commits(local, '--not', '--remotes');
  }
} else if (mode === 'commits' && rest.length > 0) commits(...rest);
else if (mode === 'text' && rest.length < 2) scan('the text', readFileSync(rest[0] ?? 0, 'utf8'));
else fail('usage: private-check.mjs push | commits <range...> | text [file]');

if (found.size > 0) {
  console.error('Refused, a private word in:');
  for (const where of found) console.error(`  ${where}`);
  if (mode !== 'text') console.error("A later commit doesn't remove it: rewrite the commit that holds it.");
  process.exit(1);
}
