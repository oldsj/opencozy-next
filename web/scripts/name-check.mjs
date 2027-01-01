#!/usr/bin/env node
// Fails when a text that people see has the app's name typed in. It comes from name.xcconfig (AGENTS.md, "The name").
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

process.chdir(new URL('../..', import.meta.url).pathname);
const [, name] = /^APP_NAME = (.+)$/m.exec(readFileSync('name.xcconfig', 'utf8'));

const places = [
  'web/index.html', 'web/src', 'web/demo', 'web/design/src', 'web/design/.design-sync/previews',
  'cloud/crates/*/src',
  'ios/project.yml', 'ios/App', 'ios/Shared', 'ios/Monitor', 'ios/ShieldAction', 'ios/ShieldConfiguration', 'ios/Phone', 'ios/NotificationService',
  'android/app/build.gradle', 'android/app/src/main',
  // Tests, and what is generated from the contract, show nobody anything.
  ':!*.test.ts', ':!*.test.tsx', ':!web/src/api/schema.gen.ts', ':!cloud/crates/api/src/generated',
];
// Xcode's names for the project, its targets and its files.
const xcode = /^\s*(name: |- target: |PRODUCT_NAME: |TEST_TARGET_NAME: |TEST_HOST: |(path|Debug|Release): \S+$|\w+:( all)?$)/;

// On its own only: not in X-OpenCozy-Device, OpenCozyApp or OpenCozy-iOS/1.
const typed = new RegExp(`(?<![\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w-])`);
const comment = /^\s*(\/\/|\/?\*|#(?!\w)|<!--)|(?<=\s)(\/\/|#) .*$/;

const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...places], { encoding: 'utf8' }).split('\0').filter(Boolean);
const found = files.flatMap((file) =>
  readFileSync(file, 'utf8').split('\n').flatMap((line, at) => {
    const start = comment.exec(line)?.index ?? line.length;
    return typed.test(line.slice(0, start)) && !(file === 'ios/project.yml' && xcode.test(line)) ? [`${file}:${at + 1}`] : [];
  }));
if (found.length) {
  console.error(`The app's name is typed in here. Take it from name.xcconfig (AGENTS.md, "The name"):\n  ${found.join('\n  ')}`);
  process.exit(1);
}
