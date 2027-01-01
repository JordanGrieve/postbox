import "server-only";
import { randomBytes } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { brandLogos, type BrandLogo, type LogoGround } from "@/db/schema";
import { LOGOS_KEPT_MAX } from "./brand-logo";

/** The database half of a workspace's logos. The rules are in lib/brand-logo.ts. */

/**
 * Keep a logo and make it the workspace's for that kind of background, in one
 * statement: a picture with no workspace pointing at it, or the other way
 * round, would each be a logo nobody sees. Takes the bytes readLogoPng has
 * already accepted. Null when the workspace has added all it may
 * (LOGOS_KEPT_MAX), or has gone.
 */
export async function saveBrandLogo(
  workspaceId: number,
  ground: LogoGround,
  png: Uint8Array,
  size: Omit<BrandLogo, "key">,
): Promise<BrandLogo | null> {
  const logo: BrandLogo = { key: randomBytes(16).toString("hex"), ...size };
  const res = await db.execute(sql`
    WITH kept AS (
      INSERT INTO brand_logos (key, workspace_id, png)
      SELECT ${logo.key}, id, ${Buffer.from(png).toString("base64")}
      FROM workspaces WHERE id = ${workspaceId}
        AND (SELECT count(*) FROM brand_logos WHERE workspace_id = ${workspaceId})
          < ${LOGOS_KEPT_MAX}
      RETURNING workspace_id
    )
    UPDATE workspaces
    SET brand_logo = coalesce(brand_logo, '{}'::jsonb)
      || ${JSON.stringify({ [ground]: logo })}::jsonb
    FROM kept WHERE kept.workspace_id = workspaces.id
    RETURNING workspaces.id
  `);
  return res.rows.length === 1 ? logo : null;
}

/** Stop using a logo. Its picture stays, for the emails already sent with it. */
export async function removeBrandLogo(workspaceId: number, ground: LogoGround): Promise<void> {
  await db.execute(sql`
    UPDATE workspaces
    SET brand_logo = nullif(brand_logo - ${ground}::text, '{}'::jsonb)
    WHERE id = ${workspaceId}
  `);
}

/**
 * The picture behind a logo's address, or null. Not scoped to a workspace on
 * purpose: whoever reads a client's newsletter has no session, and the key is
 * the whole of what they know.
 */
export async function readBrandLogo(key: string): Promise<Uint8Array<ArrayBuffer> | null> {
  const [row] = await db
    .select({ png: brandLogos.png })
    .from(brandLogos)
    .where(eq(brandLogos.key, key))
    .limit(1);
  return row ? new Uint8Array(Buffer.from(row.png, "base64")) : null;
}
