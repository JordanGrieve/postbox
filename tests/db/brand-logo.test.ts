import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import { db } from "@/db";
import { brandLogos, workspaces } from "@/db/schema";
import { LOGOS_KEPT_MAX } from "@/lib/brand-logo";
import { readBrandLogo, removeBrandLogo, saveBrandLogo } from "@/lib/brand-logo-store";
import { pngOf } from "../png";
import { throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/** A workspace's two logos against real tables. */

const PNG = pngOf(60, 20);
const SIZE = { width: 60, height: 20 };

let ws: ThrowawayWorkspace;
let other: ThrowawayWorkspace;

beforeAll(async () => {
  ws = await throwawayWorkspace("logo");
  other = await throwawayWorkspace("logo-other");
});
afterAll(async () => {
  await ws?.remove();
  await other?.remove();
});

async function stored(id: number) {
  const [row] = await db.select({ logo: workspaces.brandLogo }).from(workspaces).where(eq(workspaces.id, id));
  return row!.logo;
}

describe("a workspace's logos", () => {
  it("are kept one for each background, and removed one at a time", async () => {
    expect(await stored(ws.id)).toBeNull();

    const dark = await saveBrandLogo(ws.id, "dark", PNG, SIZE);
    expect(dark).toEqual({ key: expect.stringMatching(/^[0-9a-f]{32}$/), ...SIZE });
    expect(await stored(ws.id)).toEqual({ dark });

    const light = await saveBrandLogo(ws.id, "light", PNG, SIZE);
    expect(await stored(ws.id)).toEqual({ dark, light });
    expect(await readBrandLogo(light!.key)).toEqual(PNG);

    const newer = await saveBrandLogo(ws.id, "light", pngOf(30, 30), { width: 30, height: 30 });
    expect(await stored(ws.id)).toEqual({ dark, light: newer });
    expect(await readBrandLogo(light!.key), "an email already sent lost its logo").toEqual(PNG);

    await removeBrandLogo(ws.id, "dark");
    expect(await stored(ws.id)).toEqual({ light: newer });
    await removeBrandLogo(ws.id, "light");
    expect(await stored(ws.id)).toBeNull();
    expect(await readBrandLogo(dark!.key), "an email already sent lost its logo").toEqual(PNG);

    expect(await stored(other.id), "another workspace's was changed").toBeNull();
  });

  it("stop being added once the workspace has all it may, and only that workspace", async () => {
    const full = await throwawayWorkspace("logo-full");
    try {
      await db.insert(brandLogos).values(
        Array.from({ length: LOGOS_KEPT_MAX - 1 }, (_, i) => ({
          key: `full-${full.id}-${i}`,
          workspaceId: full.id,
          png: "",
        })),
      );
      const last = await saveBrandLogo(full.id, "light", PNG, SIZE);
      expect(last).not.toBeNull();
      expect(await saveBrandLogo(full.id, "light", PNG, SIZE)).toBeNull();
      expect(await stored(full.id), "the refused one replaced it").toEqual({ light: last });
      expect(await saveBrandLogo(other.id, "light", PNG, SIZE)).not.toBeNull();
    } finally {
      await full.remove();
    }
  });

  it("go with their workspace", async () => {
    const gone = await throwawayWorkspace("logo-gone");
    const logo = await saveBrandLogo(gone.id, "light", PNG, SIZE);
    expect(await readBrandLogo(logo!.key)).toEqual(PNG);
    await gone.remove();
    expect(await readBrandLogo(logo!.key)).toBeNull();

    expect(await saveBrandLogo(gone.id, "light", PNG, SIZE), "no such workspace").toBeNull();
    const [left] = await db
      .select({ n: sql<number>`count(*)::int` })
      .from(brandLogos)
      .where(eq(brandLogos.workspaceId, gone.id));
    expect(left!.n).toBe(0);
  });
});
