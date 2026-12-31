import { readFileSync } from 'node:fs';

const file = new URL('../../name.xcconfig', import.meta.url);
const name = /^APP_NAME = (.+)$/m.exec(readFileSync(file, 'utf8'))?.[1].trim();
if (!name) throw new Error('name.xcconfig has no APP_NAME');

/** For each Vite config's `define`: the name people see, as `import.meta.env.APP_NAME` and as `%APP_NAME%` in HTML. */
export const appName = { 'import.meta.env.APP_NAME': JSON.stringify(name) };
