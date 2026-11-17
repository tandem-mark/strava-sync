import { AsyncLocalStorage } from "node:async_hooks";
import { pool } from "@workspace/db";

const context = new AsyncLocalStorage<AbortSignal>();
export class SyncBusyError extends Error {
  constructor() { super("Another sync is already running"); }
}

/** A session lock cannot expire while an old worker is still sending to Slack. */
export async function withSyncLock<T>(work: () => Promise<T>): Promise<T> {
  if (context.getStore()) return work();
  const client = await pool.connect();
  const lostConnection = new AbortController();
  client.on("error", () => lostConnection.abort(new Error("Sync lock connection lost")));
  let locked = false;
  try {
    const result = await client.query("SELECT pg_try_advisory_lock(2223402, 1) AS locked");
    locked = result.rows[0]?.locked === true;
    if (!locked) throw new SyncBusyError();
    return await context.run(AbortSignal.any([
      AbortSignal.timeout(25_000), lostConnection.signal,
    ]), work);
  } finally {
    // Destroy this dedicated connection rather than ever returning a locked session.
    client.release(true);
  }
}

export function assertSyncActive(): void {
  context.getStore()?.throwIfAborted();
}

/** Applies both a per-request deadline and the enclosing job deadline. */
export function syncFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const signals = [AbortSignal.timeout(10_000)];
  const job = context.getStore();
  if (job) signals.push(job);
  if (init.signal) signals.push(init.signal);
  return fetch(input, { ...init, signal: AbortSignal.any(signals) });
}
