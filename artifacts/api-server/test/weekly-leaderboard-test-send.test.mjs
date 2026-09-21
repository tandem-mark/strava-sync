import { build } from "esbuild";
import { test } from "node:test";
import assert from "node:assert/strict";

async function bundle(entryPoint, stubs = {}) {
  const result = await build({
    entryPoints: [entryPoint],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      {
        name: "test-stubs",
        setup(pluginBuild) {
          for (const [filter, contents] of Object.entries(stubs)) {
            pluginBuild.onResolve({ filter: new RegExp(filter) }, () => ({
              path: filter,
              namespace: "stub",
            }));
          }
          pluginBuild.onLoad({ filter: /.*/, namespace: "stub" }, (args) => ({
            contents: stubs[args.path],
            loader: "js",
          }));
        },
      },
    ],
  });
  const source = result.outputFiles[0]?.text;
  assert.ok(source);
  return import(`data:text/javascript;base64,${Buffer.from(source).toString("base64")}`);
}

test("signed test-send auth accepts fresh requests and rejects expiry/tampering", async () => {
  const auth = await bundle("src/lib/weeklyLeaderboardTestAuth.ts");
  const secret = "unit-test-session-secret";
  const requestId = "1ad87cf8-8239-4e31-9328-32e18a13c057";
  const timestamp = "1711962000";
  const signature = auth.signWeeklyLeaderboardTestRequest(
    secret,
    timestamp,
    requestId,
  );
  const now = new Date(1711962000 * 1000);

  assert.equal(
    auth.verifyWeeklyLeaderboardTestRequest({
      sessionSecret: secret,
      timestamp,
      requestId,
      signature,
      now,
    }).ok,
    true,
  );
  assert.deepEqual(
    auth.verifyWeeklyLeaderboardTestRequest({
      sessionSecret: secret,
      timestamp,
      requestId,
      signature,
      now: new Date((1711962000 + 121) * 1000),
    }),
    { ok: false, reason: "expired" },
  );
  assert.deepEqual(
    auth.verifyWeeklyLeaderboardTestRequest({
      sessionSecret: secret,
      timestamp,
      requestId: "0ad87cf8-8239-4e31-9328-32e18a13c057",
      signature,
      now,
    }),
    { ok: false, reason: "invalid" },
  );
  assert.deepEqual(
    auth.verifyWeeklyLeaderboardTestRequest({
      sessionSecret: secret,
      timestamp: String(Number(timestamp) + 1),
      requestId,
      signature,
      now,
    }),
    { ok: false, reason: "invalid" },
  );
});

test("test-send claims once, uses only fixed destination, and never uses weekly claims", async () => {
  globalThis.__testSendState = { claims: [], messages: [] };
  const dbStub = `
    const state = () => globalThis.__testSendState;
    export const weeklyLeaderboardTestSendClaimsTable = {
      requestId: { name: "requestId" },
      status: { name: "status" },
    };
    export const db = {
      insert(table) {
        if (table !== weeklyLeaderboardTestSendClaimsTable) throw new Error("wrong table");
        return { values(values) { return { onConflictDoNothing() { return {
          returning() {
            if (state().claims.some((row) => row.requestId === values.requestId)) {
              return Promise.resolve([]);
            }
            state().claims.push({ ...values });
            return Promise.resolve([values]);
          }
        }; } }; } };
      },
      update(table) {
        if (table !== weeklyLeaderboardTestSendClaimsTable) throw new Error("wrong table");
        return { set(values) { return { where(condition) {
          const row = state().claims.find((item) =>
            item.requestId === condition.conditions[0].right &&
            item.status === condition.conditions[1].right);
          if (row) Object.assign(row, values);
          return Promise.resolve([]);
        } }; } };
      },
    };
  `;
  const drizzleStub = `
    export function eq(left, right) { return { left, right }; }
    export function and(...conditions) { return { conditions }; }
  `;
  const slackStub = `
    const state = () => globalThis.__testSendState;
    export async function getSlackToken() { return "slack-token"; }
    export async function postSlackMessage(token, channel, text, blocks) {
      state().messages.push({ token, channel, text, blocks });
    }
  `;
  const weeklyStub = `
    export function getCurrentWeeklyWindow() {
      return {
        weekKey: "2024-04-01",
        start: new Date("2024-03-25T08:00:00Z"),
        end: new Date("2024-04-01T07:00:00Z"),
      };
    }
    export async function collectWeeklyActivities() {
      return { runners: [], failures: [] };
    }
    export function buildWeeklyLeaderboardMessage() {
      return { text: "fresh leaderboard", blocks: [] };
    }
  `;
  const loggerStub = `export const logger = { error() {} };`;
  const service = await bundle("src/services/weeklyLeaderboardTestSend.ts", {
    "@workspace/db": dbStub,
    "drizzle-orm": drizzleStub,
    "\\.\\./lib/slack": slackStub,
    "\\.\\/weeklyLeaderboard": weeklyStub,
    "\\.\\./lib/logger": loggerStub,
  });
  const oldNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const options = {
      requestId: "1ad87cf8-8239-4e31-9328-32e18a13c057",
      requestedAt: new Date(),
      now: new Date("2024-04-01T07:00:00Z"),
    };
    assert.equal((await service.runWeeklyLeaderboardTestSend(options)).status, "sent");
    assert.equal(
      (await service.runWeeklyLeaderboardTestSend(options)).status,
      "already-claimed",
    );
  } finally {
    if (oldNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = oldNodeEnv;
  }

  assert.equal(globalThis.__testSendState.claims.length, 1);
  assert.equal(globalThis.__testSendState.messages.length, 1);
  assert.equal(
    globalThis.__testSendState.messages[0].channel,
    service.WEEKLY_LEADERBOARD_TEST_CHANNEL_ID,
  );
  assert.equal(service.WEEKLY_LEADERBOARD_TEST_CHANNEL_ID, "C0AMCRPF6H4");
});