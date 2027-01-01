import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Workspace } from "@/db/schema";
import type { Viewer } from "@/lib/viewer";

/**
 * A workspace's logos reach the three screens that show them: Settings, and
 * the two newsletter previews. Each page is the real one, handed a stored
 * workspace, so a page or a preview that dropped the logo on the way fails.
 *
 * The emails themselves are checked where each is sent: tests/db/campaign-sweep,
 * tests/outbound-gate-wiring (the welcome) and tests/test-send-entitlement.
 */

const h = vi.hoisted(() => ({ resolveViewer: vi.fn<() => Promise<Viewer>>() }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/",
  useSearchParams: () => new URLSearchParams(""),
  useRouter: () => ({ push: () => {}, replace: () => {}, refresh: () => {} }),
  redirect: (to: string) => {
    throw new Error(`unexpected redirect to ${to}`);
  },
}));
vi.mock("@/lib/viewer", () => ({ resolveViewer: h.resolveViewer }));
vi.mock("@clerk/nextjs/server", () => ({ auth: async () => ({ userId: "user_1" }) }));
vi.mock("@/lib/campaign-send", async (real) => ({
  ...(await real<typeof import("@/lib/campaign-send")>()),
  listCampaigns: async () => [],
}));
vi.mock("@/lib/welcome-store", async (real) => ({
  ...(await real<typeof import("@/lib/welcome-store")>()),
  getWelcomeEmail: async () => null,
}));

const { default: SettingsPage } = await import("@/app/(dashboard)/settings/page");
const { default: WritePage } = await import("@/app/(dashboard)/newsletters/write/page");
const { default: WelcomePage } = await import("@/app/(dashboard)/newsletters/welcome/page");

const LIGHT = "0123456789abcdef0123456789abcdef";
const DARK = "fedcba9876543210fedcba9876543210";

const workspace = {
  id: 3,
  name: "Open Door Bakery",
  legalName: "Open Door Bakery Ltd",
  postalAddress: "12 Mill Lane\nStroud\nGL5 1AB",
  brandAccentHex: null,
  brandSignOff: null,
  brandLogo: {
    light: { key: LIGHT, width: 648, height: 198 },
    dark: { key: DARK, width: 648, height: 198 },
  },
  accent: "light",
} satisfies Partial<Workspace> as Workspace;

beforeEach(() => {
  h.resolveViewer.mockResolvedValue({
    isAdmin: false,
    email: "hello@opendoorbakery.co.uk",
    workspace,
    agentEmail: "hello@opendoorbakery.co.uk",
    agentRole: "owner",
  });
});

describe("a workspace's logos", () => {
  it("are both in Settings", async () => {
    const html = renderToStaticMarkup(await SettingsPage());
    expect(html).toContain(`/logo/${LIGHT}.png`);
    expect(html).toContain(`/logo/${DARK}.png`);
  });

  it.each([
    ["a newsletter", () => WritePage({ searchParams: Promise.resolve({}) })],
    ["the welcome email", () => WelcomePage()],
  ])("start the preview of %s", async (_, page) => {
    const html = renderToStaticMarkup(await page());
    // Inside the frame's srcdoc, so escaped.
    expect(html).toMatch(new RegExp(`srcDoc="[^"]*/logo/${LIGHT}\\.png&quot;`, "i"));
  });
});
