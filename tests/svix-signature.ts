import { createHmac } from "node:crypto";

/** A signing secret in the shape Resend issues them. */
export const svixSecret = (seed: string) => `whsec_${Buffer.from(seed).toString("base64")}`;

/** The headers Resend sends with a webhook, signed for real (lib/svix.ts checks them). */
export function svixHeaders(secret: string, body: string, ageSeconds = 0) {
  const id = "msg_test";
  const timestamp = String(Math.floor(Date.now() / 1000) - ageSeconds);
  const signature = createHmac("sha256", Buffer.from(secret.slice("whsec_".length), "base64"))
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64");
  return { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": `v1,${signature}` };
}
