import { createHmac, randomUUID } from "node:crypto";

const PATH = "/api/admin/weekly-leaderboard/test";
const PURPOSE = "weekly-leaderboard-test-send:v1";

function usage(): never {
  throw new Error(
    "Usage: pnpm --filter @workspace/scripts test-send-weekly-leaderboard --url https://production.example/api/admin/weekly-leaderboard/test",
  );
}

function readUrl(): URL {
  const index = process.argv.indexOf("--url");
  const raw = index >= 0 ? process.argv[index + 1] : undefined;
  if (!raw) usage();
  const url = new URL(raw);
  if (url.protocol !== "https:" || url.pathname !== PATH || url.search || url.hash) {
    throw new Error(`URL must be an HTTPS URL with the exact path ${PATH}`);
  }
  return url;
}

async function main(): Promise<void> {
  const sessionSecret = process.env.SESSION_SECRET;
  if (!sessionSecret) throw new Error("SESSION_SECRET is required");
  const url = readUrl();
  const timestamp = String(Math.floor(Date.now() / 1000));
  const requestId = randomUUID();
  const derivedKey = createHmac("sha256", sessionSecret).update(PURPOSE).digest();
  const payload = `POST\n${PATH}\n${timestamp}\n${requestId}`;
  const signature = createHmac("sha256", derivedKey).update(payload).digest("hex");

  const response = await fetch(url, {
    method: "POST",
    headers: {
      "x-leaderboard-timestamp": timestamp,
      "x-leaderboard-request-id": requestId,
      "x-leaderboard-signature": signature,
    },
  });
  let result: unknown;
  try {
    result = await response.json();
  } catch {
    result = { error: "Production endpoint returned a non-JSON response" };
  }
  process.stdout.write(
    `${JSON.stringify({ httpStatus: response.status, requestId, result })}\n`,
  );
  if (!response.ok) process.exitCode = 1;
}

main().catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "Unknown error";
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});