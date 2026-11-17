import { build } from "esbuild";
import { test } from "node:test";
import assert from "node:assert/strict";
import { syncStubs } from "./sync-stubs.mjs";

let leaderboard;

const dbStub = `
  const state = () => globalThis.__weeklyLeaderboardTestState;
  export const weeklyLeaderboardClaimsTable = {
    weekKey: { name: "weekKey" },
    status: { name: "status" },
  };
  export const db = {
    select() {
      return {
        from() {
          return {
            where(condition) {
              return {
                limit() {
                  return Promise.resolve(
                    state().claims.filter(
                      (claim) => claim.weekKey === condition?.right,
                    ).slice(0, 1),
                  );
                },
              };
            },
          };
        },
      };
    },
    insert() {
      return {
        values(values) {
          return {
            onConflictDoNothing() {
              return {
                returning() {
                  if (state().claims.some((claim) => claim.weekKey === values.weekKey)) {
                    return Promise.resolve([]);
                  }
                  const row = {
                    ...values,
                    claimedAt: new Date(),
                    id: state().claims.length + 1,
                  };
                  state().claims.push(row);
                  return Promise.resolve([row]);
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
          return {
            where(condition) {
              const row = state().claims.find((claim) =>
                claim.weekKey === condition?.conditions?.[0]?.right &&
                claim.status === condition?.conditions?.[1]?.right);
              if (row) Object.assign(row, values);
              return Promise.resolve([]);
            },
          };
        },
      };
    },
  };
`;

const drizzleStub = `
  export function eq(left, right) { return { left, right }; }
  export function and(...conditions) { return { conditions }; }
`;

const stravaStub = `
  export const NO_INDIVIDUAL_AUTHORIZATION_ERROR =
    "Individual Strava authorization is required before syncing activities.";
  const state = () => globalThis.__weeklyLeaderboardTestState;
  export function isActivityReadPermissionError(error) {
    return /activity:read/i.test(String(error?.message ?? error));
  }
  export async function getStravaToken() {
    return state().serverToken ?? null;
  }
  export async function getAthleteProfile(token) {
    if (state().profileErrors?.[token]) throw state().profileErrors[token];
    return state().profilesByToken?.[token] ?? {
      id: "server-owner",
      firstname: "Server",
      lastname: "Owner",
    };
  }
  export async function listOwnActivities(token, options) {
    state().feedRequests.push({ token, options });
    return state().activitiesByToken?.[token] ?? [];
  }
`;

const athletesStub = `
  const state = () => globalThis.__weeklyLeaderboardTestState;
  export async function listAthletesWithTokenStatus() {
    state().statusRequests += 1;
    return {
      athletes: state().athletes ?? [],
      failures: state().tokenFailures ?? [],
    };
  }
  export function toShortName(name) { return name; }
`;

const slackStub = `
  export async function getSlackToken() { return "test-token"; }
  export async function postSlackMessage() {}
`;

const loggerStub = `
  export const logger = { warn() {}, error() {}, info() {} };
`;

const configStub = `
  export async function getBotConfig() {
    return { slackChannelId: "C-test" };
  }
`;

async function loadLeaderboardModule() {
  if (leaderboard) return leaderboard;
  const result = await build({
    entryPoints: ["src/services/weeklyLeaderboard.ts"],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      syncStubs,
      {
        name: "weekly-leaderboard-test-stubs",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /^@workspace\/db$/ }, () => ({
            path: "db-stub",
            namespace: "weekly-test",
          }));
          pluginBuild.onResolve({ filter: /^drizzle-orm$/ }, () => ({
            path: "drizzle-stub",
            namespace: "weekly-test",
          }));
          pluginBuild.onResolve({ filter: /\/lib\/strava$/ }, () => ({
            path: "strava-stub",
            namespace: "weekly-test",
          }));
          pluginBuild.onResolve({ filter: /\/lib\/stravaAthletes$/ }, () => ({
            path: "athletes-stub",
            namespace: "weekly-test",
          }));
          pluginBuild.onResolve({ filter: /\/lib\/slack$/ }, () => ({
            path: "slack-stub",
            namespace: "weekly-test",
          }));
          pluginBuild.onResolve({ filter: /\/lib\/logger$/ }, () => ({
            path: "logger-stub",
            namespace: "weekly-test",
          }));
          pluginBuild.onResolve({ filter: /(^|\/)config$/ }, () => ({
            path: "config-stub",
            namespace: "weekly-test",
          }));
          pluginBuild.onLoad(
            { filter: /^db-stub$/, namespace: "weekly-test" },
            () => ({ contents: dbStub, loader: "js" }),
          );
          pluginBuild.onLoad(
            { filter: /^drizzle-stub$/, namespace: "weekly-test" },
            () => ({ contents: drizzleStub, loader: "js" }),
          );
          pluginBuild.onLoad(
            { filter: /^strava-stub$/, namespace: "weekly-test" },
            () => ({ contents: stravaStub, loader: "js" }),
          );
          pluginBuild.onLoad(
            { filter: /^athletes-stub$/, namespace: "weekly-test" },
            () => ({ contents: athletesStub, loader: "js" }),
          );
          pluginBuild.onLoad(
            { filter: /^slack-stub$/, namespace: "weekly-test" },
            () => ({ contents: slackStub, loader: "js" }),
          );
          pluginBuild.onLoad(
            { filter: /^logger-stub$/, namespace: "weekly-test" },
            () => ({ contents: loggerStub, loader: "js" }),
          );
          pluginBuild.onLoad(
            { filter: /^config-stub$/, namespace: "weekly-test" },
            () => ({ contents: configStub, loader: "js" }),
          );
        },
      },
    ],
  });
  const source = result.outputFiles[0]?.text;
  assert.ok(source, "weekly leaderboard bundle should compile");
  leaderboard = await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`,
  );
  return leaderboard;
}

function activity(
  stravaActivityId,
  athleteId,
  athleteName,
  distanceMeters,
  activityType = "Run",
) {
  return {
    stravaActivityId,
    athleteId,
    athleteName,
    activityType,
    distanceMeters,
    startDate: new Date("2024-03-20T08:00:00Z"),
  };
}

test("Berlin weekly window uses local Monday 09:00 across DST", async () => {
  const {
    getCurrentMondayAnchor,
    getCurrentWeeklyWindow,
  } = await loadLeaderboardModule();

  const springNow = new Date("2024-04-01T07:00:00Z");
  const springWindow = getCurrentWeeklyWindow(springNow);
  assert.equal(
    getCurrentMondayAnchor(springNow)?.end.toISOString(),
    "2024-04-01T07:00:00.000Z",
  );
  assert.equal(springWindow.start.toISOString(), "2024-03-25T08:00:00.000Z");
  assert.equal(springWindow.end.toISOString(), "2024-04-01T07:00:00.000Z");
  assert.equal(springWindow.end - springWindow.start, 6 * 24 * 60 * 60 * 1000 + 23 * 60 * 60 * 1000);

  const autumnWindow = getCurrentWeeklyWindow(new Date("2024-10-28T08:00:00Z"));
  assert.equal(autumnWindow.start.toISOString(), "2024-10-21T07:00:00.000Z");
  assert.equal(autumnWindow.end.toISOString(), "2024-10-28T08:00:00.000Z");
  assert.equal(autumnWindow.end - autumnWindow.start, 7 * 24 * 60 * 60 * 1000 + 60 * 60 * 1000);
  assert.equal(
    getCurrentWeeklyWindow(new Date("2024-03-25T06:59:59Z")),
    null,
  );
});

test("weekly ranking deduplicates activity IDs before grouping and sums km", async () => {
  const { rankWeeklyActivities } = await loadLeaderboardModule();
  const runners = rankWeeklyActivities([
    activity("run-1", "athlete-a", "Alice", 5_000),
    activity("run-1", "athlete-b", "Bob", 100_000),
    activity("run-2", "athlete-a", "Alice", 3_000),
    activity("run-3", "athlete-b", "Bob", 8_000),
    activity("walk-1", "athlete-c", "Cara", 500_000, "Walk"),
  ]);

  assert.deepEqual(
    runners.map((runner) => [runner.athleteId, runner.distanceKm, runner.activityCount]),
    [
      ["athlete-a", 8, 2],
      ["athlete-b", 8, 1],
    ],
  );
});

test("weekly ranking keeps a top 10 by distance", async () => {
  const { rankWeeklyActivities } = await loadLeaderboardModule();
  const activities = Array.from({ length: 12 }, (_, index) =>
    activity(
      `run-${index}`,
      `athlete-${index}`,
      `Runner ${index}`,
      (12 - index) * 1_000,
    ),
  );

  const runners = rankWeeklyActivities(activities);
  assert.equal(runners.length, 10);
  assert.deepEqual(
    runners.map((runner) => runner.athleteId),
    Array.from({ length: 10 }, (_, index) => `athlete-${index}`),
  );
});

test("weekly leaderboard message medals the top 3 names", async () => {
  const { buildWeeklyLeaderboardMessage, getCurrentWeeklyWindow } =
    await loadLeaderboardModule();
  const window = getCurrentWeeklyWindow(new Date("2024-04-01T07:00:00Z"));
  const runners = [
    { athleteId: "1", athleteName: "Alice", distanceKm: 21.1, activityCount: 2 },
    { athleteId: "2", athleteName: "Bob", distanceKm: 18, activityCount: 1 },
    { athleteId: "3", athleteName: "Cara", distanceKm: 12.5, activityCount: 3 },
    { athleteId: "4", athleteName: "Dan", distanceKm: 10, activityCount: 1 },
  ];

  const message = buildWeeklyLeaderboardMessage(runners, window);
  assert.match(message.text, /1\. Alice 🥇 — 21\.10 km \(2 runs\)/);
  assert.match(message.text, /2\. Bob 🥈 — 18\.00 km \(1 run\)/);
  assert.match(message.text, /3\. Cara 🥉 — 12\.50 km \(3 runs\)/);
  assert.match(message.text, /4\. Dan — 10\.00 km \(1 run\)/);
  assert.doesNotMatch(message.text, /4\. Dan .*[🥇🥈🥉]/);

  const rankingBlocks = message.blocks.filter((block) => block.type === "rich_text");
  assert.equal(rankingBlocks.length, 1);
  const lists = rankingBlocks[0].elements;
  assert.equal(lists.length, 2);
  assert.equal(lists[0].type, "rich_text_list");
  assert.equal(lists[0].style, "ordered");
  assert.equal(lists[0].elements.length, 3);
  assert.equal(lists[1].type, "rich_text_list");
  assert.equal(lists[1].style, "ordered");
  assert.equal(lists[1].offset, 3);
  assert.equal(lists[1].elements.length, 1);
  assert.deepEqual(
    lists[0].elements.map((item) =>
      item.elements.filter((part) => part.type === "emoji").map((part) => part.name),
    ),
    [["first_place_medal"], ["second_place_medal"], ["third_place_medal"]],
  );
  assert.equal(
    lists[1].elements[0].elements.find((part) => part.type === "text" && part.text === "Dan")
      ?.text,
    "Dan",
  );
});

test("weekly leaderboard keeps top 10 in one block as two lists", async () => {
  const { buildWeeklyLeaderboardMessage, getCurrentWeeklyWindow } =
    await loadLeaderboardModule();
  const window = getCurrentWeeklyWindow(new Date("2024-04-01T07:00:00Z"));
  const runners = Array.from({ length: 10 }, (_, index) => ({
    athleteId: String(index + 1),
    athleteName: `Runner ${index + 1}`,
    distanceKm: 20 - index,
    activityCount: 1,
  }));

  const message = buildWeeklyLeaderboardMessage(runners, window);
  const rankingBlocks = message.blocks.filter((block) => block.type === "rich_text");
  assert.equal(rankingBlocks.length, 1);
  const [top, rest] = rankingBlocks[0].elements;
  assert.equal(top.elements.length, 3);
  assert.equal(rest.elements.length, 7);
  assert.equal(rest.offset, 3);
  assert.deepEqual(
    rest.elements.map((item) => item.elements[0].text),
    [
      "Runner 4",
      "Runner 5",
      "Runner 6",
      "Runner 7",
      "Runner 8",
      "Runner 9",
      "Runner 10",
    ],
  );
  assert.match(message.text, /10\. Runner 10 — 11\.00 km \(1 run\)/);
});

test("weekly leaderboard with 3 or fewer runners is still one block", async () => {
  const { buildWeeklyLeaderboardMessage, getCurrentWeeklyWindow } =
    await loadLeaderboardModule();
  const window = getCurrentWeeklyWindow(new Date("2024-04-01T07:00:00Z"));
  const message = buildWeeklyLeaderboardMessage(
    [{ athleteId: "1", athleteName: "Alice", distanceKm: 5, activityCount: 1 }],
    window,
  );
  const rankingBlocks = message.blocks.filter((block) => block.type === "rich_text");
  assert.equal(rankingBlocks.length, 1);
  assert.equal(rankingBlocks[0].elements.length, 1);
  assert.equal(rankingBlocks[0].elements[0].elements.length, 1);
});

test("weekly collection includes env owner, prefers stored auth by athlete ID, and overlaps Strava after", async () => {
  const { collectWeeklyActivities, getCurrentWeeklyWindow } =
    await loadLeaderboardModule();
  const window = getCurrentWeeklyWindow(new Date("2024-04-01T07:00:00Z"));
  globalThis.__weeklyLeaderboardTestState = {
    claims: [],
    statusRequests: 0,
    feedRequests: [],
    athletes: [
      { athleteId: "stored-owner", name: "Stored Owner", token: "stored-token" },
      { athleteId: "stored-two", name: "Stored Two", token: "stored-two-token" },
    ],
    serverToken: "env-token",
    profilesByToken: {
      "env-token": { id: "env-owner", firstname: "Env", lastname: "Owner" },
    },
    activitiesByToken: {},
  };

  await collectWeeklyActivities(window);
  assert.deepEqual(
    globalThis.__weeklyLeaderboardTestState.feedRequests.map((request) => request.token),
    ["stored-token", "stored-two-token", "env-token"],
  );
  assert.ok(
    globalThis.__weeklyLeaderboardTestState.feedRequests.every(
      (request) => request.options.sinceMs === window.start.getTime() - 1000,
    ),
  );

  globalThis.__weeklyLeaderboardTestState.profilesByToken["env-token"] = {
    id: "stored-owner",
    firstname: "Env",
    lastname: "Owner",
  };
  globalThis.__weeklyLeaderboardTestState.feedRequests = [];
  await collectWeeklyActivities(window);
  assert.deepEqual(
    globalThis.__weeklyLeaderboardTestState.feedRequests.map((request) => request.token),
    ["stored-token", "stored-two-token"],
  );
});

test("existing weekly claim is checked before any feed collection", async () => {
  const { getCurrentWeeklyWindow, runWeeklyLeaderboard } =
    await loadLeaderboardModule();
  const window = getCurrentWeeklyWindow(new Date("2024-04-01T07:00:00Z"));
  globalThis.__weeklyLeaderboardTestState = {
    claims: [{ weekKey: window.weekKey, status: "sent" }],
    statusRequests: 0,
    feedRequests: [],
    athletes: [],
  };

  const result = await runWeeklyLeaderboard({
    now: new Date("2024-04-01T07:00:00Z"),
    allowNonProductionForTests: true,
  });
  assert.deepEqual(result, {
    status: "already-claimed",
    weekKey: window.weekKey,
  });
  assert.equal(globalThis.__weeklyLeaderboardTestState.statusRequests, 0);
  assert.deepEqual(globalThis.__weeklyLeaderboardTestState.feedRequests, []);
});

test("durable weekly claim allows one sender and blocks restart/concurrent retries", async () => {
  const { claimWeeklyLeaderboard, getCurrentWeeklyWindow, markWeeklyLeaderboardAmbiguous } =
    await loadLeaderboardModule();
  globalThis.__weeklyLeaderboardTestState = { claims: [] };
  const window = getCurrentWeeklyWindow(new Date("2024-04-01T07:00:00Z"));

  const first = await claimWeeklyLeaderboard(window);
  const concurrent = await claimWeeklyLeaderboard(window);
  assert.equal(first.status, "claimed");
  assert.equal(concurrent.status, "already-claimed");

  await markWeeklyLeaderboardAmbiguous(window.weekKey, "Slack response was ambiguous");
  const afterRestart = await claimWeeklyLeaderboard(window);
  assert.equal(afterRestart.status, "already-claimed");
  assert.equal(globalThis.__weeklyLeaderboardTestState.claims.length, 1);
});