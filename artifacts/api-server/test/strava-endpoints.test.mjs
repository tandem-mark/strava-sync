import { build } from "esbuild";
import { test } from "node:test";
import assert from "node:assert/strict";
import { syncStubs } from "./sync-stubs.mjs";

let strava;

async function loadStravaModule() {
  if (strava) return strava;

  const result = await build({
    entryPoints: ["src/lib/strava.ts"],
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    plugins: [
      syncStubs,
      {
        name: "stub-logger",
        setup(pluginBuild) {
          pluginBuild.onResolve({ filter: /\/logger$/ }, () => ({
            path: "logger-stub",
            namespace: "logger-stub",
          }));
          pluginBuild.onLoad(
            { filter: /.*/, namespace: "logger-stub" },
            () => ({
              contents:
                "export const logger = { warn() {}, error() {}, info() {} };",
              loader: "js",
            }),
          );
        },
      },
    ],
  });

  const source = result.outputFiles[0]?.text;
  assert.ok(source, "Strava module should compile for endpoint tests");
  strava = await import(
    `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`,
  );
  return strava;
}

test("direct polling reads /athlete/activities and preserves activity IDs", async () => {
  const { listOwnActivities } = await loadStravaModule();
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(input);
    requests.push(url);
    assert.match(url, /https:\/\/www\.strava\.com\/api\/v3\/athlete\/activities/);
    assert.doesNotMatch(url, /\/clubs\/.+\/activities/);
    return new Response(
      JSON.stringify([
        {
          id: 12345,
          name: "Morning run",
          sport_type: "Run",
          distance: 5000,
          moving_time: 1500,
          elapsed_time: 1600,
          total_elevation_gain: 42,
          start_date: "2026-07-28T06:00:00Z",
          map: { summary_polyline: "encoded-route" },
        },
      ]),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  try {
    const activities = await listOwnActivities("mock-token", {
      sinceMs: Date.parse("2026-07-27T00:00:00Z"),
    });
    assert.equal(requests.length, 1);
    assert.equal(activities[0]?.id, 12345);
    assert.equal(activities[0]?.polyline, "encoded-route");
    assert.equal(
      activities[0]?.startDate?.toISOString(),
      "2026-07-28T06:00:00.000Z",
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("activity:read permission failures are distinguishable from retired feed failures", async () => {
  const { listOwnActivities, isActivityReadPermissionError } =
    await loadStravaModule();
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({ message: "activity:read_permission missing" }),
      { status: 401, headers: { "content-type": "application/json" } },
    );

  try {
    await assert.rejects(
      () => listOwnActivities("mock-token"),
      (error) => {
        assert.equal(isActivityReadPermissionError(error), true);
        return true;
      },
    );
    assert.equal(
      isActivityReadPermissionError(
        new Error(
          "Strava API /clubs/42/activities failed (404): endpoint removed",
        ),
      ),
      false,
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("an authorized DB athlete can be polled without the server token", async () => {
  const {
    getAvailableStravaTokens,
    listOwnActivities,
  } = await loadStravaModule();
  const tokens = getAvailableStravaTokens(null, ["authorized-db-athlete"]);
  assert.deepEqual([...tokens], ["authorized-db-athlete"]);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    assert.match(String(input), /\/athlete\/activities/);
    return new Response("[]", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };
  try {
    await listOwnActivities([...tokens][0]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("poll token resolution requires an individual authorization when none exist", async () => {
  const { requireAvailableStravaTokens } = await loadStravaModule();
  assert.throws(
    () => requireAvailableStravaTokens(null, []),
    /individual Strava authorization is required/i,
  );
});