/**
 * Send the Neon driver to the local Docker stack (docker-compose.yml), and
 * nowhere else.
 *
 * ── WHY ──
 * The app talks to Neon over HTTP (@neondatabase/serverless with
 * drizzle-orm/neon-http), and drizzle-kit over a WebSocket. Both default to
 * Neon's hosted endpoints: https on 443, with a certificate Neon owns. The
 * local stack puts Neon's own proxy in front of a Postgres container on
 * plain http, port 4444, so the driver has to be told where it is. That is
 * all this file does.
 *
 * ── THE RULE ──
 * Only a connection string whose host is exactly db.localtest.me changes
 * anything. For every other URL, production's included, nothing is assigned
 * and the driver keeps its own defaults, so the path every deployed query
 * takes is the one it took before this file existed.
 *
 * Matching the host is safe here in a way it would not be in db/guard.ts.
 * This decides WHERE the driver sends a query, not WHETHER to connect: that
 * is still the guard's call, and on a laptop it still wants
 * DATABASE_ENV=development. A
 * host this does not recognise fails closed: the driver then tries Neon's
 * https endpoint for that host, which a local container does not answer.
 *
 * ── WHY THE NAME IS NOT LOOKED UP ──
 * db.localtest.me is the name the proxy's certificate is issued for, and the
 * proxy reads it from the connection string to decide which database is
 * meant. It is also a public DNS name for 127.0.0.1, but home routers with
 * DNS-rebinding protection refuse to resolve it (Jordan's does, 2 Dec 2026),
 * so the driver is sent to 127.0.0.1 itself. The name stays in the
 * connection string as a label; nothing depends on resolving it, and no
 * query can go anywhere but this machine.
 *
 * The port comes from the connection string, so a stack moved off 4444
 * needs one edit, not two.
 */
import type { neonConfig } from "@neondatabase/serverless";

export const LOCAL_PROXY_HOST = "db.localtest.me";
export const LOCAL_PROXY_PORT = "4444";
/** Where docker-compose.yml publishes the proxy. Loopback, never a name. */
const LOCAL_PROXY_ADDRESS = "127.0.0.1";

export type LocalProxySettings = {
  /** Where neon() posts each query. */
  fetchEndpoint: string;
  /** Where a Pool (drizzle-kit) opens its WebSocket. */
  wsProxy: (host: string, port: number | string) => string;
  /** The proxy is plain http on loopback; its TLS stops inside the container. */
  useSecureWebSocket: false;
};

/** The settings for the local stack, or null for any other database. */
export function localProxySettings(
  databaseUrl: string | undefined,
): LocalProxySettings | null {
  if (!databaseUrl) return null;

  let url: URL;
  try {
    url = new URL(databaseUrl);
  } catch {
    return null;
  }
  // A postgres:// URL has an opaque host, which URL does not lowercase.
  if (url.hostname.toLowerCase() !== LOCAL_PROXY_HOST) return null;

  const origin = `${LOCAL_PROXY_ADDRESS}:${url.port || LOCAL_PROXY_PORT}`;
  return {
    fetchEndpoint: `http://${origin}/sql`,
    wsProxy: () => `${origin}/v2`,
    useSecureWebSocket: false,
  };
}

type DriverConfig = Pick<
  typeof neonConfig,
  "fetchEndpoint" | "wsProxy" | "useSecureWebSocket"
>;

/**
 * Point `config` (the driver's `neonConfig`) at the local stack when the URL
 * is the local stack's. Returns whether it did. Assigns nothing otherwise.
 *
 * Process-wide, like every neonConfig setting: once set, every neon() client
 * in the process posts to the local proxy. db/index.ts makes the only one.
 */
export function pointAtLocalProxy(
  config: DriverConfig,
  databaseUrl: string | undefined,
): boolean {
  const settings = localProxySettings(databaseUrl);
  if (!settings) return false;
  config.fetchEndpoint = settings.fetchEndpoint;
  config.wsProxy = settings.wsProxy;
  config.useSecureWebSocket = settings.useSecureWebSocket;
  return true;
}
