import { logoKeyFromFile } from "@/lib/brand-logo";
import { readBrandLogo } from "@/lib/brand-logo-store";

/**
 * GET /logo/<key>.png: a client's logo, for the newsletters it is in.
 *
 * Public: the reader is a mail app, or the service that fetches pictures for
 * one, with no session. The key is random and says nothing about whose it is.
 *
 * ── KEPT FOR GOOD BY WHOEVER ASKS ──
 * A new logo gets a new key, so an address never changes what it shows. With
 * s-maxage Vercel answers from its own copy, and a newsletter opened by
 * thousands of people costs a handful of database reads.
 *
 * ── NO RATE LIMIT, ON PURPOSE ──
 * Gmail fetches every reader's pictures from a few addresses of its own, so a
 * limit by address would blank the logo for the people it was sent to.
 */
export async function GET(_req: Request, ctx: RouteContext<"/logo/[file]">) {
  const { file } = await ctx.params;
  const key = logoKeyFromFile(file);
  const png = key ? await readBrandLogo(key) : null;
  if (!png) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  return new Response(png, {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=31536000, s-maxage=31536000, immutable",
    },
  });
}
