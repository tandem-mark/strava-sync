import { build } from "esbuild";
import { test } from "node:test";
import assert from "node:assert/strict";
import { syncStubs } from "./sync-stubs.mjs";

let poller;

const dbStub = `
  const state = () => globalThis.__pollerTestState;
  export const botConfigTable = { id: { name: "id" } };
  export const syncStateTable = { key: { name: "key" } };
  export const postedRunsTable = {
    id: { name: "id" },
    stravaActivityId: { name: "stravaActivityId" },
    fingerprint: { name: "fingerprint" },
  };
  export const db = {
    select() {
      return {
        from(table) {
          const query = {
            where(condition) {
              if (table === syncStateTable) return Promise.resolve(
                (state().cursors ?? []).filter(row => row.key === condition.right));
              return {
                limit() {
                  const rows = table === postedRunsTable
                    ? state().posted.filter((row) =>
                        condition?.right === undefined ||
                        row.stravaActivityId === condition.right)
                    : [];
                  return Promise.resolve(rows.slice(0, 1).map((row) => ({
                    id: row.id,
                  })));
                },
            };
          },
          then(resolve, reject) {
            const rows = table === postedRunsTable
              ? [{ count: state().posted.length }]
              : [];
            return Promise.resolve(rows).then(resolve, reject);
          },
        };
          return query;
        },
      };
    },
    insert(table) {
      return {
        values(values) {
          if (table === syncStateTable) {
            const upsert = () => {
              state().cursors ??= [];
              const old = state().cursors.find(row => row.key === values.key);
              if (old) Object.assign(old, values); else state().cursors.push(values);
            };
            return {
              onConflictDoNothing() { upsert(); return Promise.resolve(); },
              onConflictDoUpdate() { upsert(); return Promise.resolve(); },
            };
          }
          return {
            onConflictDoNothing() {
              return {
                returning() {
                  if (table !== postedRunsTable) return Promise.resolve([]);
                  if (state().posted.some((row) => row.fingerprint === values.fingerprint)) {
                    return Promise.resolve([]);
                  }
                  const row = {
                    ...values,
                    id: state().posted.length + 1,
                  };
                  state().posted.push(row);
                  return Promise.resolve([{ id: row.id }]);
                },
              };
            },
          };
        },
      };
    },
    update() {
      return {
        set(values) {
          state().lastPollUpdate = values;
          return {
            where() {
              return Promise.resolve([]);
            },
          };
        },
      };
    },
  };
`;

const drizzleStub = `
  export function eq(left, right) {
    return { left, right };
  }
  export function sql() {
    return {};
  }
`;

const stravaStub = `
  export const NO_INDIVIDUAL_AUTHORIZATION_ERROR =
    "Individual Strava authorization is required before syncing activities.";
  const state = () => globalThis.__pollerTestState;
  export async function getStravaToken() {
    return state().serverToken;
  }
  export async function listOwnActivities(token) {
    state().activityRequests.push("/athlete/activities");
    if (state().activityError) throw state().activityError;
    return state().activitiesByToken[token] ?? [];
  }
  export async function getAthleteProfile(token) {
    if (state().profileError) throw state().profileError;
    return state().profilesByToken[token] ?? {
      id: "db-athlete",
      firstname: "Authorized",
      lastname: "Athlete",
    };
  }
  export function isActivityReadPermissionError(error) {
    return /\\/athlete\\/activities/.test(String(error?.message ?? error)) &&
      /activity:read(?:_permission)?/i.test(String(error?.message ?? error));
  }
  export function requireAvailableStravaTokens(serverToken, athleteTokens) {
    const tokens = new Set(athleteTokens);
    if (serverToken) tokens.add(serverToken);
    if (tokens.size === 0) throw new Error(NO_INDIVIDUAL_AUTHORIZATION_ERROR);
    return tokens;
  }
`;

const athletesStub = `
  const state = () => globalThis.__pollerTestState;
  export async function listAthletesWithTokens() {
    if (state().athleteLoadError) throw state().athleteLoadError;
    return state().athletes;
  }
  export function toShortName(name) {
    const parts = name.trim().split(/\\s+/);
    return parts.length < 2 ? name.trim() : parts.slice(0, -1).join(" ") + " " + parts.at(-1)[0] + ".";
  }
`;

const slackStub = `
  export class SlackDeliveryUncertainError extends Error {}
  const state = () => globalThis.__pollerTestState;
  export async function getSlackToken() {
    return state().slackToken;
  }
  export async function postSlackMessage(...args) {
    state().slackPosts.push(args);
  }
`;

const loggerStub = `
  export const logger = { warn() {}, error() {}, info() {} };
`;

const formatStub = `
  export function buildSlackMessage(activity) {
    return { text: activity.activityName, blocks: [] };
  }
`;

const configStub = `
  const state = () => globalThis.__pollerTestState;
  export async function getBotConfig() {
    return {
      stravaClubId: "legacy-club",
      stravaClubName: "Legacy club",
      slackChannelId: "C123",
      slackChannelName: "runs",
      runsOnly: true,
      pollingEnabled: true,
      pollIntervalMinutes: 5,
      ...state().config,
    };
  }
`;

async function loadPollerModule() {
  if (poller) return poller;
  const result = await build({
    entryPoints: ["src/services/poller.ts"],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      syncStubs,
      {
        name: "poller-test-stubs",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^@workspace\/db$/ }, () => ({
            path: "db-stub",
            namespace: "poller-test",
          }));
          pluginBuild.onResolve({ filter: /^drizzle-orm$/ }, () => ({
            path: "drizzle-stub",
            namespace: "poller-test",
          }));
          pluginBuild.onResolve({ filter: /\/lib\/strava$/ }, () => ({
            path: "strava-stub",
            namespace: "poller-test",
          }));
          pluginBuild.onResolve({ filter: /\/lib\/stravaAthletes$/ }, () => ({
            path: "athletes-stub",
            namespace: "poller-test",
          }));
          pluginBuild.onResolve({ filter: /\/lib\/slack$/ }, () => ({
            path: "slack-stub",
            namespace: "poller-test",
          }));
          pluginBuild.onResolve({ filter: /\/lib\/logger$/ }, () => ({
            path: "logger-stub",
            namespace: "poller-test",
          }));
          pluginBuild.onResolve({ filter: /(^|\/)format$/ }, () => ({
            path: "format-stub",
            namespace: "poller-test",
          }));
          pluginBuild.onResolve({ filter: /(^|\/)config$/ }, () => ({
            path: "config-stub",
            namespace: "poller-test",
          }));
          pluginBuild.onLoad(
            { filter: /^db-stub$/, namespace: "poller-test" },
            () => ({ contents: dbStub, loader: "js" }),
          );
          pluginBuild.onLoad(
            { filter: /^drizzle-stub$/, namespace: "poller-test" },
            () => ({ contents: drizzleStub, loader: "js" }),
          );
          pluginBuild.onLoad(
            { filter: /^strava-stub$/, namespace: "poller-test" },
            () => ({ contents: stravaStub, loader: "js" }),
          );
          pluginBuild.onLoad(
            { filter: /^athletes-stub$/, namespace: "poller-test" },
            () => ({ contents: athletesStub, loader: "js" }),
          );
          pluginBuild.onLoad(
            { filter: /^slack-stub$/, namespace: "poller-test" },
            () => ({ contents: slackStub, loader: "js" }),
          );
          pluginBuild.onLoad(
            { filter: /^logger-stub$/, namespace: "poller-test" },
            () => ({ contents: loggerStub, loader: "js" }),
          );
          pluginBuild.onLoad(
            { filter: /^format-stub$/, namespace: "poller-test" },
            () => ({ contents: formatStub, loader: "js" }),
          );
          pluginBuild.onLoad(
            { filter: /^config-stub$/, namespace: "poller-test" },
            () => ({ contents: configStub, loader: "js" }),
          );
        },
      },
    ],
  });
  const source = result.outputFiles[0]?.text;
  assert.ok(source, "poller bundle should compile for regression tests");
  poller = await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`,
  );
  return poller;
}

function state(overrides = {}) {
  const current = {
    serverToken: null,
    slackToken: "slack-token",
    athletes: [{ athleteId: "db-athlete", name: "Authorized Athlete", token: "db-athlete-token" }],
    profilesByToken: {},
    activitiesByToken: {},
    activityRequests: [],
    slackPosts: [],
    posted: [],
    ...overrides,
  };
  globalThis.__pollerTestState = current;
  return current;
}

function activity(id, endOffsetMs, name = "Run") {
  const elapsedTimeSeconds = 600;
  const startDate = new Date(Date.now() - endOffsetMs - elapsedTimeSeconds * 1000);
  return {
    id,
    name,
    activityType: "Run",
    distanceMeters: 5000,
    movingTimeSeconds: 1500,
    elapsedTimeSeconds,
    elevationGainMeters: 20,
    startDate,
    polyline: "route",
  };
}

test("poller never calls a club endpoint and holds a recent run for 30 minutes", async () => {
  const { pollClubActivities } = await loadPollerModule();
  const current = state();
  current.activitiesByToken["db-athlete-token"] = [activity("recent", 10 * 60 * 1000)];

  const result = await pollClubActivities({ manual: true, lookbackMs: 24 * 60 * 60 * 1000 });

  assert.deepEqual(result, { checked: 1, posted: 0 });
  assert.deepEqual(current.activityRequests, ["/athlete/activities"]);
  assert.equal(current.activityRequests.some((path) => path.includes("/clubs/")), false);
  assert.equal(current.slackPosts.length, 0);
  assert.equal(current.posted.length, 0);
});

test("poller posts an older run after the delay", async () => {
  const { pollClubActivities } = await loadPollerModule();
  const current = state();
  current.activitiesByToken["db-athlete-token"] = [activity("old", 2 * 60 * 60 * 1000)];

  const result = await pollClubActivities({ manual: true, lookbackMs: 24 * 60 * 60 * 1000 });

  assert.deepEqual(result, { checked: 1, posted: 1 });
  assert.equal(current.posted[0]?.stravaActivityId, "old");
  assert.equal(current.slackPosts.length, 1);
});

test("poller activity-ID dedup suppresses a renamed existing run", async () => {
  const { pollClubActivities } = await loadPollerModule();
  const current = state({
    posted: [{
      id: 1,
      stravaActivityId: "existing",
      fingerprint: "old-title-fingerprint",
    }],
  });
  current.activitiesByToken["db-athlete-token"] = [
    activity("existing", 2 * 60 * 60 * 1000, "Renamed run"),
  ];

  const result = await pollClubActivities({ manual: true, lookbackMs: 24 * 60 * 60 * 1000 });

  assert.deepEqual(result, { checked: 1, posted: 0 });
  assert.equal(current.posted.length, 1);
  assert.equal(current.slackPosts.length, 0);
});

test("poller status identifies missing activity:read permission", async () => {
  const { getActivityReadStatus, pollClubActivities } = await loadPollerModule();
  const current = state({
    activityError: new Error(
      "Strava API /athlete/activities failed (401): activity:read_permission missing",
    ),
  });

  const result = await pollClubActivities({ manual: true, lookbackMs: 24 * 60 * 60 * 1000 });
  const status = getActivityReadStatus();

  assert.deepEqual(result, { checked: 0, posted: 0 });
  assert.equal(status.permission, "missing");
  assert.match(status.error, /activity:read permission is missing/i);
  assert.match(current.lastPollUpdate.lastPollError, /activity:read permission/i);
});

test("automatic sync recovers a run older than 48 hours using its durable cursor", async () => {
  const { pollClubActivities } = await loadPollerModule();
  const beforeOutage = new Date(Date.now() - 5 * 86400000);
  const current = state({
    posted: [{ id: 1, stravaActivityId: "previous", fingerprint: "previous" }],
    cursors: [{ key: "athlete:db-athlete", completedThrough: beforeOutage }],
  });
  current.activitiesByToken["db-athlete-token"] = [activity("missed", 3 * 86400000)];
  const result = await pollClubActivities();
  assert.equal(result.posted, 1);
  assert.equal(current.slackPosts.length, 1);
  assert.ok(current.cursors[0].completedThrough > beforeOutage);
});

test("failed feed and narrow manual sync do not advance a catch-up cursor", async () => {
  const { pollClubActivities } = await loadPollerModule();
  const beforeOutage = new Date(Date.now() - 5 * 86400000);
  const current = state({
    activityError: new Error("feed temporarily unavailable"),
    cursors: [{ key: "athlete:db-athlete", completedThrough: beforeOutage }],
  });
  await pollClubActivities();
  assert.equal(current.cursors[0].completedThrough, beforeOutage);
  delete current.activityError;
  await pollClubActivities({ manual: true, lookbackMs: 86400000 });
  assert.equal(current.cursors[0].completedThrough, beforeOutage);
});