import { logger } from "./logger";
import { syncFetch } from "./syncExecution";

interface ConnectionSettings {
  settings?: Record<string, unknown>;
  [key: string]: unknown;
}

async function fetchConnection(
  connectorName: string,
): Promise<ConnectionSettings | null> {
  const hostname = process.env.REPLIT_CONNECTORS_HOSTNAME;
  const xReplitToken = process.env.REPL_IDENTITY
    ? "repl " + process.env.REPL_IDENTITY
    : process.env.WEB_REPL_RENEWAL
      ? "depl " + process.env.WEB_REPL_RENEWAL
      : null;

  if (!hostname || !xReplitToken) {
    return null;
  }

  try {
    const res = await syncFetch(
      `https://${hostname}/api/v2/connection?include_secrets=true&connector_names=${encodeURIComponent(connectorName)}`,
      {
        headers: {
          Accept: "application/json",
          X_REPLIT_TOKEN: xReplitToken,
        },
      },
    );
    if (!res.ok) {
      logger.warn(
        { connectorName, status: res.status },
        "Connector lookup failed",
      );
      return null;
    }
    const data = (await res.json()) as { items?: ConnectionSettings[] };
    return data.items?.[0] ?? null;
  } catch (err) {
    logger.warn({ err, connectorName }, "Connector lookup error");
    return null;
  }
}

function extractToken(conn: ConnectionSettings | null): string | null {
  if (!conn) return null;
  const settings = (conn.settings ?? {}) as Record<string, unknown>;
  const candidates: unknown[] = [
    settings.access_token,
    (settings.oauth as Record<string, unknown> | undefined)?.credentials &&
      (
        (settings.oauth as Record<string, Record<string, unknown>>)
          .credentials as Record<string, unknown>
      ).access_token,
    settings.api_key,
    settings.token,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.length > 0) return c;
  }
  return null;
}

export async function getConnectorToken(
  connectorNames: string[],
): Promise<string | null> {
  for (const name of connectorNames) {
    const conn = await fetchConnection(name);
    const token = extractToken(conn);
    if (token) return token;
  }
  return null;
}
