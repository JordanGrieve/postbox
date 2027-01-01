import { logoKeyFromFile } from "@/lib/brand-logo";
import { readBrandLogo } from "@/lib/brand-logo-store";

/**
 * GET /logo/<key>.png: a client's logo, for the newsletters it is in.
 *
 * Public: the reader is a mail app, or the service that fetches pictures for
 * one, with no session. The key is random and says nothing about whose it is.
 *
 * ── VERCEL ANSWERS MOST OF THESE ITSELF ──
 * A new logo gets a new key, so an address never changes what it shows and a
 * reader's app can keep it for good. s-maxage has Vercel keep a copy too, so a
 * newsletter opened by thousands of people costs a handful of database reads.
 * That copy lasts a day, and so does a logo whose workspace is deleted.
 *
 * Anything after a "?" would be a different address to Vercel, and a new read
 * each time, so it is sent back to the plain one.
 *
 * ── NO RATE LIMIT, ON PURPOSE ──
 * Gmail fetches every reader's pictures from a few addresses of its own, so a
 * limit by address would blank the logo for the people it was sent to. A
 * made-up key costs one indexed lookup; counting it would cost a write.
 */
export async function GET(req: Request, ctx: RouteContext<"/logo/[file]">) {
  const { file } = await ctx.params;
  const key = logoKeyFromFile(file);
  if (key && new URL(req.url).search) {
    return new Response(null, { status: 308, headers: { Location: `/logo/${key}.png` } });
  }
  const png = key ? await readBrandLogo(key) : null;
  if (!png) {
    return new Response(null, { status: 404, headers: { "Cache-Control": "no-store" } });
  }
  return new Response(png, {
    headers: {
      "Content-Type": "image/png",
      "Cache-Control": "public, max-age=31536000, s-maxage=86400, immutable",
    },
  });
}
