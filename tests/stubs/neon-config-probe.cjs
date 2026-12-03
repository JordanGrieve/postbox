// Stands in for drizzle-kit's bin.cjs in tests/local-proxy.test.ts: a
// CommonJS file that loads the Neon driver with import(), which is how
// drizzle-kit loads it. Prints the neonConfig that copy of the driver sees,
// on a line of its own after the PROBE marker (dotenv prints to stdout too).
import("@neondatabase/serverless").then(({ neonConfig }) => {
  const ws = neonConfig.wsProxy;
  process.stdout.write(
    "\nPROBE " +
    JSON.stringify({
      fetchEndpoint: neonConfig.fetchEndpoint,
      useSecureWebSocket: neonConfig.useSecureWebSocket,
      wsProxy: typeof ws === "function" ? ws("db.localtest.me", 4444) : ws,
    }),
  );
});
