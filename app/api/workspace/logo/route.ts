import { auth } from "@clerk/nextjs/server";
import { json } from "@/lib/http";
import { activeWorkspace } from "@/lib/viewer";
import { isLogoGround, readLogoPng } from "@/lib/brand-logo";
import { removeBrandLogo, saveBrandLogo } from "@/lib/brand-logo-store";
import { recordOperatorAction } from "@/lib/operator-actions";
import { rateLimitDurable } from "@/lib/rate-limit-store";

/**
 * PUT /api/workspace/logo?ground=light  (authed)
 * Body: the PNG itself, as lib/logo-file.ts made it in the browser.
 *
 * ground is the kind of background the logo is for, light or dark.
 */
export async function PUT(req: Request) {
  const { userId } = await auth();
  if (!userId) return json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await activeWorkspace();
  if (!workspace) {
    return json({ error: "Select a client workspace first." }, { status: 400 });
  }
  const ground = new URL(req.url).searchParams.get("ground");
  if (!isLogoGround(ground)) return json({ error: "Nothing to update." }, { status: 400 });

  // saveBrandLogo stops at LOGOS_KEPT_MAX, but uploads that arrive together
  // are all counted before any is added. This one counts them in turn.
  const limit = await rateLimitDurable(`logo:${workspace.id}`, {
    max: 20,
    windowMs: 60 * 60_000,
  });
  if (!limit.ok) {
    return json({ error: "Too many changes at once. Try again in an hour." }, { status: 429 });
  }

  const png = new Uint8Array(await req.arrayBuffer());
  const size = readLogoPng(png);
  if (!size) {
    return json({ error: "That picture can’t be used. Try a PNG or a JPG." }, { status: 400 });
  }

  // A Postbox operator changing this as the client is recorded first, or
  // refused (lib/operator-actions.ts).
  const unrecorded = await recordOperatorAction(
    "operator_settings_changed",
    "Your business: brandLogo",
  );
  if (unrecorded) return json({ error: unrecorded }, { status: 503 });

  const logo = await saveBrandLogo(workspace.id, ground, png, size);
  if (!logo) {
    return json(
      { error: "That’s as many logos as Postbox can keep for you. Get in touch to add another." },
      { status: 409 },
    );
  }
  return json({ ok: true });
}

/** DELETE /api/workspace/logo?ground=light  (authed): stop using that one. */
export async function DELETE(req: Request) {
  const { userId } = await auth();
  if (!userId) return json({ error: "Unauthorized" }, { status: 401 });

  const workspace = await activeWorkspace();
  if (!workspace) {
    return json({ error: "Select a client workspace first." }, { status: 400 });
  }
  const ground = new URL(req.url).searchParams.get("ground");
  if (!isLogoGround(ground)) return json({ error: "Nothing to update." }, { status: 400 });

  const unrecorded = await recordOperatorAction(
    "operator_settings_changed",
    "Your business: brandLogo removed",
  );
  if (unrecorded) return json({ error: unrecorded }, { status: 503 });

  await removeBrandLogo(workspace.id, ground);
  return json({ ok: true });
}
