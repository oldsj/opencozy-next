// Runs before first/up.mjs in its test (`node --import`): whatever that asks outside goes to the test, and it waits only a moment.
import http2 from "node:http2";
import { syncBuiltinESMExports } from "node:module";
import timers from "node:timers/promises";

const { STAND_IN, STAND_IN_APPLE } = process.env;
const { fetch } = globalThis;
globalThis.fetch = (url, { headers, ...options } = {}) => fetch(STAND_IN, { ...options, headers: { ...headers, "X-Url": String(url) } });

const { connect } = http2;
http2.connect = (url) => {
  if (url !== "https://api.sandbox.push.apple.com") throw new Error("the iPads get the app from Xcode");
  return connect(STAND_IN_APPLE);
};
const { setTimeout: wait } = timers;
timers.setTimeout = (ms, ...more) => wait(Math.min(ms, 20), ...more);
syncBuiltinESMExports();
