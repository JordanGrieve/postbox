import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { neonConfig } from "@neondatabase/serverless";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  LOCAL_PROXY_HOST,
  LOCAL_PROXY_PORT,
  localProxySettings,
  pointAtLocalProxy,
} from "../db/local-proxy";

/**
 * The local Docker database (docker-compose.yml) is reached by changing the
 * Neon driver's global config. That is the one thing in this change that
 * could reach production, so most of what follows proves the negative: a
 * Neon URL, production's included, changes nothing at all.
 *
 * Then the positive, at each place the setting has to land: db/index.ts for
 * the app, and the preload that db:local:migrate gives drizzle-kit, which
 * loads a different copy of the driver (see db/local-proxy-preload.mts).
 */

const LOCAL = "postgres://postgres:postgres@db.localtest.me:4444/postbox";
// The shape of production's: a pooled Neon endpoint.
const NEON =
  "postgresql://neondb_owner:secret@ep-cool-glade-12345-pooler.eu-central-1.aws.neon.tech/neondb?sslmode=require";

const root = process.cwd();

describe("which connection strings are the local stack", () => {
  it("sends the local stack's to the proxy on loopback", () => {
    const s = localProxySettings(LOCAL);
    expect(s).not.toBeNull();
    expect(s!.fetchEndpoint).toBe("http://127.0.0.1:4444/sql");
    expect(s!.wsProxy("db.localtest.me", 4444)).toBe("127.0.0.1:4444/v2");
    expect(s!.useSecureWebSocket).toBe(false);
  });

  it("takes the port from the connection string, and 4444 when it has none", () => {
    expect(
      localProxySettings("postgres://u:p@db.localtest.me:5544/x")!.fetchEndpoint,
    ).toBe("http://127.0.0.1:5544/sql");
    expect(localProxySettings("postgres://u:p@db.localtest.me/x")!.fetchEndpoint).toBe(
      `http://127.0.0.1:${LOCAL_PROXY_PORT}/sql`,
    );
  });

  it("accepts postgresql:// and any case in the host", () => {
    expect(localProxySettings("postgresql://u:p@DB.LocalTest.ME:4444/x")).not.toBeNull();
  });

  it.each([
    ["production's shape", NEON],
    ["an unpooled Neon endpoint", "postgresql://u:p@ep-x-1.eu-west-2.aws.neon.tech/neondb"],
    ["the apex domain", "postgres://u:p@localtest.me:4444/x"],
    ["a longer name ending in it", "postgres://u:p@evil-db.localtest.me:4444/x"],
    ["a name that starts with it", "postgres://u:p@db.localtest.me.example.com:4444/x"],
    ["localhost", "postgres://u:p@localhost:4444/x"],
    ["127.0.0.1", "postgres://u:p@127.0.0.1:4444/x"],
    ["the name as the user, not the host", "postgres://db.localtest.me:p@ep-x.aws.neon.tech/x"],
    ["the name in the query string", "postgres://u:p@ep-x.aws.neon.tech/x?host=db.localtest.me"],
    ["an empty string", ""],
    ["unset", undefined],
    ["not a URL", "db.localtest.me"],
  ])("leaves %s alone", (_label, url) => {
    expect(localProxySettings(url)).toBeNull();
  });
});

describe("pointAtLocalProxy", () => {
  it("assigns nothing for a Neon URL", () => {
    // Frozen: any assignment would throw in a module, which is strict mode.
    const config = Object.freeze({
      fetchEndpoint: "untouched",
      wsProxy: "untouched",
      useSecureWebSocket: true,
    } satisfies Parameters<typeof pointAtLocalProxy>[0]);
    expect(pointAtLocalProxy(config, NEON)).toBe(false);
    expect(pointAtLocalProxy(config, undefined)).toBe(false);
  });

  it("sets all three for the local stack", () => {
    const config: Parameters<typeof pointAtLocalProxy>[0] = {
      fetchEndpoint: "untouched",
      wsProxy: "untouched",
      useSecureWebSocket: true,
    };
    expect(pointAtLocalProxy(config, LOCAL)).toBe(true);
    expect(config.fetchEndpoint).toBe("http://127.0.0.1:4444/sql");
    expect(typeof config.wsProxy).toBe("function");
    expect(config.useSecureWebSocket).toBe(false);
  });
});

describe("db/index.ts", () => {
  // The driver's config is global to this file's copy of the driver; put back
  // whatever these tests set, so no later test inherits it.
  const before = { ...neonConfig.opts };
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });
  afterAll(() => {
    neonConfig.opts = before;
  });

  /** Imports the real module (the unit config stubs only `@/db`). */
  async function loadDb(env: Record<string, string>) {
    for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
    await import("../db/index");
  }

  it("leaves the driver's config exactly as it was with production's environment", async () => {
    const opts = { ...neonConfig.opts };
    await loadDb({ DATABASE_URL: NEON, VERCEL: "1", VERCEL_ENV: "production" });
    expect(neonConfig.opts).toEqual(opts);
  });

  it("points the driver at the proxy for the local stack", async () => {
    await loadDb({ DATABASE_URL: LOCAL, DATABASE_ENV: "development" });
    expect(neonConfig.fetchEndpoint).toBe("http://127.0.0.1:4444/sql");
    expect(neonConfig.useSecureWebSocket).toBe(false);
  });
});

describe("db:local:migrate", () => {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as {
    scripts: Record<string, string>;
  };
  const tsx = createRequire(import.meta.url).resolve("tsx/cli");

  /** Runs the preload in front of a stand-in for drizzle-kit, as the script does. */
  function preloadWith(databaseUrl: string) {
    return spawnSync(
      process.execPath,
      [tsx, "--import", "./db/local-proxy-preload.mts", "tests/stubs/neon-config-probe.cjs"],
      {
        cwd: root,
        encoding: "utf8",
        env: { ...process.env, DATABASE_URL: databaseUrl, DATABASE_ENV: "development" },
      },
    );
  }

  it("runs drizzle-kit behind the preload, and db:migrate (production's) does not", () => {
    expect(pkg.scripts["db:local:migrate"]).toBe(
      "tsx --import ./db/local-proxy-preload.mts node_modules/drizzle-kit/bin.cjs migrate",
    );
    expect(pkg.scripts["db:migrate"]).toBe("drizzle-kit migrate");
  });

  /** What the stand-in printed, or null if it never ran. */
  function probed(stdout: string): unknown {
    const line = stdout.split("\n").find((l) => l.startsWith("PROBE "));
    return line === undefined ? null : JSON.parse(line.slice("PROBE ".length));
  }

  it("reaches the copy of the driver that drizzle-kit loads", () => {
    const run = preloadWith(LOCAL);
    expect(run.stderr).toBe("");
    expect(run.status).toBe(0);
    expect(probed(run.stdout)).toEqual({
      fetchEndpoint: "http://127.0.0.1:4444/sql",
      useSecureWebSocket: false,
      wsProxy: "127.0.0.1:4444/v2",
    });
  });

  it("refuses any database but the local stack, before drizzle-kit starts", () => {
    const run = preloadWith(NEON);
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("db:local:migrate migrates the Docker database");
    expect(probed(run.stdout)).toBeNull();
  });
});

describe("docker-compose.yml", () => {
  const compose = readFileSync(join(root, "docker-compose.yml"), "utf8");

  it("publishes nothing but the proxy, on loopback, on the default port", () => {
    // Compose publishes a port only under a ports: key (short, quoted or
    // not, flow or long syntax), or skips them all with host networking. So
    // there must be one ports: key, holding one entry, and no network_mode.
    const keys = [...compose.matchAll(/^( *)ports:(.*)$/gm)];
    expect(keys).toHaveLength(1);
    const [whole, indent, rest] = keys[0]!;
    expect(rest!.trim(), "a flow-form ports list").toBe("");

    const entries: string[] = [];
    const after = compose.slice(keys[0]!.index! + whole.length).split("\n").slice(1);
    for (const line of after) {
      const text = line.trim();
      if (text === "" || text.startsWith("#")) continue;
      if (line.length - line.trimStart().length <= indent!.length) break;
      entries.push(text);
    }
    expect(entries).toEqual([`- "127.0.0.1:${LOCAL_PROXY_PORT}:4444"`]);
    expect(compose).not.toMatch(/network_mode/);
  });

  it("refuses any request a web page could send", () => {
    // Neon's proxy answers every origin with Access-Control-Allow-Origin: *.
    // The Caddyfile it is mounted over refuses anything carrying an Origin.
    expect(compose).toMatch(/^ +target: \/app\/Caddyfile$/m);
    expect(compose).toMatch(/^ +@browser header Origin \*$/m);
    expect(compose).toMatch(/^ +respond @browser ".+" 403$/m);
  });

  it("checks its health through the same hostname the app uses", () => {
    expect(compose).toContain(`postgres://postgres:postgres@${LOCAL_PROXY_HOST}:`);
  });

  it("pins every image by digest", () => {
    const images = [...compose.matchAll(/^\s+image: (\S+)$/gm)].map((m) => m[1]);
    expect(images).toHaveLength(2);
    for (const image of images) expect(image).toMatch(/@sha256:[0-9a-f]{64}$/);
  });
});
