import { build } from "esbuild";
import { test } from "node:test";
import assert from "node:assert/strict";

async function load(path, stubs = {}) {
  const result = await build({
    entryPoints: [path], bundle: true, platform: "node", format: "esm", write: false,
    plugins: [{
      name: "scheduler-test",
      setup(b) {
        for (const [pattern, contents] of Object.entries(stubs)) {
          b.onResolve({ filter: new RegExp(pattern) }, () => ({ path: pattern, namespace: "stub" }));
          b.onLoad({ filter: new RegExp(".*"), namespace: "stub" }, args =>
            args.path === pattern ? { contents, loader: "js" } : undefined);
        }
      },
    }],
  });
  return import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
}

test("scheduler token authentication fails closed and accepts only exact Bearer secret", async () => {
  const { validSchedulerToken } = await load("src/lib/schedulerAuth.ts");
  const secret = "test-secret-".repeat(4);
  assert.equal(validSchedulerToken(undefined, secret), false);
  assert.equal(validSchedulerToken(`Bearer ${secret}`, undefined), false);
  assert.equal(validSchedulerToken("Bearer short", "short"), false);
  assert.equal(validSchedulerToken(`Basic ${secret}`, secret), false);
  assert.equal(validSchedulerToken(`Bearer ${secret}x`, secret), false);
  assert.equal(validSchedulerToken(`Bearer ${secret}`, secret), true);
});

test("database sync lock blocks competitors, permits nested work and releases on errors", async () => {
  const state = { held: false, released: 0 };
  globalThis.__lockState = state;
  const { withSyncLock, SyncBusyError } = await load("src/lib/syncExecution.ts", {
    "^@workspace/db$": `export const pool = { async connect() {
      let owns = false;
      return { on() {}, async query() {
        owns = !globalThis.__lockState.held;
        if (owns) globalThis.__lockState.held = true;
        return {rows:[{locked: owns}]};
      }, release() {
        if (owns) globalThis.__lockState.held = false;
        globalThis.__lockState.released++;
      }};
    }};`,
  });
  let unblock;
  const gate = new Promise(resolve => { unblock = resolve; });
  const first = withSyncLock(async () => {
    await withSyncLock(async () => assert.equal(state.held, true));
    await gate;
  });
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(withSyncLock(async () => {}), SyncBusyError);
  unblock();
  await first;
  assert.equal(state.held, false);
  await assert.rejects(withSyncLock(async () => { throw Error("failure"); }), /failure/);
  assert.equal(state.held, false);
});

test("Strava cooldown persists and respects daily, quarter-hour, and Retry-After limits", async () => {
  globalThis.__quota = null;
  const quota = await load("src/lib/stravaRateLimit.ts", {
    "^@workspace/db$": `
      export const syncStateTable = { key: "key" };
      export const db = {
        select() { return {from() {return {where() { return Promise.resolve(globalThis.__quota ? [globalThis.__quota] : []); }}}}; },
        insert() { return {values(v) { return {onConflictDoUpdate() { globalThis.__quota = v; return Promise.resolve(); }}; }}; }
      };`,
    "^drizzle-orm$": "export const eq = () => ({});",
  });
  const now = Date.parse("2026-11-15T12:04:00Z");
  assert.equal(quota.rateLimitReset(new Headers(), now).toISOString(), "2026-11-15T12:15:05.000Z");
  assert.equal(quota.rateLimitReset(new Headers({
    "x-readratelimit-limit": "100,1000", "x-readratelimit-usage": "30,1000",
  }), now).toISOString(), "2026-11-16T00:00:05.000Z");
  assert.equal(quota.rateLimitReset(new Headers({ "Retry-After": "7200" }), now).getTime(), now + 7200000);
  await assert.rejects(quota.recordStravaRateLimit(new Headers()), quota.StravaRateLimitError);
  await assert.rejects(quota.checkStravaCooldown(), quota.StravaRateLimitError);
  globalThis.__quota.retryAfter = new Date(0);
  await quota.checkStravaCooldown();
});

test("scheduler awaits weekly check and runs; pause and duplicate calls do not send", async () => {
  const state = { enabled: true, last: null, calls: [] };
  globalThis.__scheduled = state;
  const { runScheduledSync } = await load("src/services/scheduledSync.ts", {
    "^@workspace/db$": `
      export const syncStateTable = {key:"key"};
      export const db = {
        select: () => ({from: () => ({where: async () => globalThis.__scheduled.last ? [globalThis.__scheduled.last] : []})}),
        insert() {return {values(v) {return {onConflictDoUpdate() {globalThis.__scheduled.last=v;}};}};}
      };`,
    "^drizzle-orm$": "export const eq = () => ({});",
    "/syncExecution$": "export const withSyncLock = f => f(); export function assertSyncActive() {}",
    "/stravaRateLimit$": "export async function checkStravaCooldown() {}",
    "/config$": "export async function getBotConfig() { return {pollingEnabled:globalThis.__scheduled.enabled, slackChannelId:'official',pollIntervalMinutes:10}; }",
    "/poller$": "export async function pollClubActivities() { globalThis.__scheduled.calls.push('runs'); return {checked:2,posted:1}; }",
    "/weeklyLeaderboard$": "export async function runWeeklyLeaderboard() { globalThis.__scheduled.calls.push('weekly'); return {status:'already-claimed'}; }",
    "/logger$": "export const logger = {info() {}};",
  });
  assert.equal((await runScheduledSync()).status, "completed");
  assert.deepEqual(state.calls, ["weekly", "runs"]);
  assert.equal((await runScheduledSync()).status, "not-due");
  state.enabled = false;
  state.last = null;
  assert.equal((await runScheduledSync()).status, "paused");
  assert.deepEqual(state.calls, ["weekly", "runs", "weekly"]);
});
