/** Existing feature tests isolate scheduling; scheduler tests exercise real locks. */
export const syncStubs = {
  name: "sync-isolation",
  setup(build) {
    build.onResolve({ filter: /\/(syncExecution|stravaRateLimit)$/ }, (args) => ({
      path: args.path.endsWith("syncExecution") ? "execution" : "quota", namespace: "sync-isolation",
    }));
    build.onLoad({ filter: /.*/, namespace: "sync-isolation" }, ({ path }) => ({
      contents: path === "execution"
        ? `export const withSyncLock = async f => f(); export function assertSyncActive() {}
           export const syncFetch = (...args) => fetch(...args);`
        : `export class StravaRateLimitError extends Error {}
           export async function checkStravaCooldown() {}
           export async function recordStravaRateLimit() { throw new StravaRateLimitError("quota"); }`,
      loader: "js",
    }));
  },
};
