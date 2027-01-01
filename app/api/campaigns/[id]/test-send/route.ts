import { auth } from "@clerk/nextjs/server";
import { json } from "@/lib/http";
import { parseId } from "@/lib/ids";
import { rateLimitDurable } from "@/lib/rate-limit-store";
import { emailLogos } from "@/lib/brand-logo";
import { APP_URL } from "@/lib/config";
import { resolveViewer } from "@/lib/viewer";
import { checkOutbound } from "@/lib/outbound-gate-store";
import { recordUsage } from "@/lib/usage-store";
import { getCampaign } from "@/lib/campaign-send";
import { generateUnsubscribeToken } from "@/lib/tokens";
import {
  createCampaignDeliverer,
  deliveryModeFromEnv,
  isLiveDeliveryMode,
} from "@/lib/deliver";
import { recordTransactionalSend } from "@/lib/email-quota-store";
import { envelopeFromEnv } from "@/lib/campaign-cron";
import { senderFor } from "@/lib/sender";
import { retireSender } from "@/lib/sending-domain-store";
import {
  listUnsubscribeHeaders,
  mailableSender,
  renderCampaign,
  safeImageUrl,
  sanitiseStoredProducts,
  unsubscribeUrl,
} from "@/lib/newsletter";

/**
 * POST /api/campaigns/:id/test-send — send this campaign to YOURSELF, once.
 *
 * ── WHY THIS EXISTS ──
 * Until it did, the only way to make a real message leave the building was to
 * arm a real campaign at a real audience. Open Door Bakery's audience is one
 * confirmed subscriber, and the campaign machinery is one-way: a rejected
 * address is written `failed`, `settleCampaign` counts failed rows as drained
 * and marks the campaign `sent`, and there is no re-queue path anywhere in the
 * product. So "just try a send" costs the only real subscriber this product
 * has, permanently, and the UI reports it as success.
 *
 * ── IT TOUCHES NO CAMPAIGN STATE ──
 * No campaign_recipients row, no status transition, no unsubscribe token that
 * belongs to anybody. It reads the campaign and sends one message. Running it
 * a hundred times leaves the database exactly as it found it, which is the
 * property that makes it safe to reach for.
 *
 * ── YOU CAN ONLY SEND IT TO YOURSELF ──
 * The recipient is the authenticated viewer's own address, taken from the
 * session. It is NOT read from the request body, and there is no parameter to
 * override it. That is deliberate: a "send a test to this address" endpoint
 * behind a login is a spam relay with an audit trail. Restricting it
 * to the caller removes the abuse case rather than policing it.
 */

// Node, not edge: the deliverer uses node:crypto for SigV4.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

// One parser for every id from a request: int4, digits only (lib/ids.ts).
const idFrom = parseId;

export async function POST(
  req: Request,
  ctx: { params: Promise<{ id: string }> },
) {
  const { userId } = await auth();
  if (!userId) return json({ error: "Unauthorized" }, { status: 401 });

  const campaignId = idFrom((await ctx.params).id);
  if (campaignId === null) {
    return json({ error: "Invalid campaign id" }, { status: 400 });
  }

  const viewer = await resolveViewer();
  if (!viewer.workspace) {
    return json({ error: "Select a client workspace first." }, { status: 400 });
  }
  const workspace = viewer.workspace;

  const to = (viewer.email ?? "").trim();
  if (!to) {
    // Nothing to fall back to, and nothing worth guessing at. An account with
    // no address on it cannot be the recipient of its own test.
    return json(
      { error: "Your account has no email address on it." },
      { status: 400 },
    );
  }

  // Per-viewer, not per-IP. The address is fixed to the caller, so this is not
  // holding back abuse — it is stopping a stuck button from sending forty
  // copies of the same draft to somebody's own inbox, and from spending the
  // shared daily Resend allowance on tests.
  const limit = await rateLimitDurable(`test-send:${userId}`, { max: 6, windowMs: 600_000 });
  if (!limit.ok) {
    return json(
      {
        error: `Too many test sends. Try again in ${Math.ceil(
          limit.retryAfterSeconds / 60,
        )} minute(s).`,
      },
      { status: 429, headers: { "Retry-After": String(limit.retryAfterSeconds) } },
    );
  }

  const campaign = await getCampaign(workspace.id, campaignId);
  if (!campaign) return json({ error: "Not found" }, { status: 404 });

  // The same gate as the real send, on purpose. A test that skipped it would
  // render a footer the real message cannot legally carry, which makes the
  // test worth less than not running it.
  const sender = mailableSender({
    workspaceName: workspace.name,
    legalName: workspace.legalName,
    postalAddress: workspace.postalAddress,
  });
  if (!sender) {
    return json(
      {
        error:
          "Add your postal address in Settings first — a test should look exactly like the real message, and the real message cannot go out without one.",
      },
      { status: 409 },
    );
  }

  const envelope = envelopeFromEnv(process.env);
  if (!envelope.ok) {
    console.error(`[test-send] ${envelope.error}`);
    return json(
      { error: "Campaign sending is not configured yet." },
      { status: 503 },
    );
  }

  let deliver;
  try {
    // A test send is a real email out of the shared Resend account, so it
    // spends a real unit of the daily ceiling. Counting it is the difference
    // between the health check's number matching the provider's and drifting
    // a little further from it every time somebody presses the button.
    deliver = createCampaignDeliverer({
      onSent: recordTransactionalSend,
      onSenderRefused: retireSender,
    });
  } catch (err) {
    console.error("[test-send] deliverer refused to construct:", err);
    return json({ error: "Delivery is misconfigured." }, { status: 503 });
  }

  // A real-shaped token belonging to no recipient row. Shaped correctly so the
  // footer and the List-Unsubscribe headers are byte-identical in structure to
  // a real send — that is half of what this test is for. Pressing it resolves
  // to nothing, which app/u/[token] already handles without revealing whether
  // a token was ever valid.
  const url = unsubscribeUrl(APP_URL, generateUnsubscribeToken());

  const rendered = renderCampaign({
    campaign: {
      subject: campaign.subject,
      preheader: campaign.preheader,
      templateKey: campaign.templateKey,
      body: campaign.body,
    },
    recipient: { email: to, name: null },
    workspaceName: workspace.name,
    unsubscribeUrl: url,
    // The test send is for checking what real recipients get, so it must use
    // the real branding. Defaulting here would make the one feature this
    // endpoint exists to verify the one thing it could not show.
    brand: {
      accentHex: workspace.brandAccentHex,
      signOff: workspace.brandSignOff,
      logo: emailLogos(workspace.brandLogo, APP_URL),
    },
    sender,
    // The image and the products, for the same reason as the branding above:
    // a test send that quietly left them out would be a preview of a
    // DIFFERENT email from the one the campaign will send, which is the one
    // thing this endpoint must never be. Re-validated here exactly as
    // sendCampaignBatch re-validates them.
    hero:
      campaign.heroImageUrl && campaign.heroImageAlt
        ? (() => {
            const src = safeImageUrl(campaign.heroImageUrl);
            return src ? { url: src, alt: campaign.heroImageAlt } : null;
          })()
        : null,
    products: sanitiseStoredProducts(campaign.products),
  });

  const mode = deliveryModeFromEnv(process.env);

  /*
    The question every send asks (lib/outbound-gate-store.ts), last, right
    before the provider: an operator's pause, billing (the same rules as the
    real send — without them an expired trial or a lapsed card could still
    make mail leave, one message per call), this month's allowance, and a
    trial's daily cap. Last because it takes a slot of that day's count, which
    a test refused above for a missing address must not spend.
  */
  const gate = await checkOutbound(workspace.id, "test_send");
  if (!gate.ok) {
    return json({ error: gate.message }, { status: gate.status });
  }

  try {
    const res = await deliver({
      to,
      // The same From a real recipient gets. The whole point of this route is
      // that a client inspects the real thing before it goes out, and the
      // sender line is the first thing anybody reads — a test that showed a
      // different one would hide exactly the detail it exists to show.
      ...senderFor(workspace, envelope.envelope.from),
      // The same Reply-To as the real send, so replying to the test shows the
      // client where their subscribers' replies will land.
      replyTo: workspace.inboundEmail,
      // Prefixed so a test can never be mistaken for the real campaign sitting
      // in the same inbox. The BODY is left exactly as it will be sent — the
      // point is to inspect the real thing.
      subject: `[TEST] ${rendered.subject}`,
      text: rendered.text,
      html: rendered.html,
      headers: listUnsubscribeHeaders({
        url,
        mailto: envelope.envelope.unsubscribeMailto,
      }),
      retryKey: null,
    });

    // A transmitted test is an email on this workspace's bill like any other
    // (lib/usage.ts counts "every email leaving on a workspace's behalf"). It
    // went through the campaign deliverer, which counts only the provider's
    // day, so it is counted here. Log mode transmitted nothing.
    if (isLiveDeliveryMode(mode)) {
      await recordUsage(workspace.id, "emails_sent", 1);
    }

    return json({
      ok: true,
      to,
      mode,
      messageId: res.id ?? null,
      // Stated rather than implied. In log mode nothing was transmitted, and a
      // green tick that means "written to a log file" is the exact dishonesty
      // this whole screen was built to avoid.
      transmitted: isLiveDeliveryMode(mode),
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    // The provider's own words go to the log, not the browser (21 Nov 2026).
    // They can name our sending account, region or configuration, which is
    // ours to read and not a client's; Postbox staff find them in the logs.
    console.error("[test-send] delivery failed:", message);
    return json(
      { error: "The test email could not be sent. Try again, or contact Postbox if it keeps failing." },
      { status: 502 },
    );
  }
}
