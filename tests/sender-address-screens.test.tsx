import { expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { Workspace } from "../db/schema";
import type { Viewer } from "../lib/viewer";

/** The screens that print the address emails come from print the one in use. */

const h = vi.hoisted(() => ({ senderEmail: null as string | null }));

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`unexpected redirect to ${to}`);
  },
  useRouter: () => ({ refresh: () => {}, push: () => {}, replace: () => {} }),
  usePathname: () => "/settings/install",
  useSearchParams: () => new URLSearchParams(""),
}));

vi.mock("@/lib/viewer", () => ({
  resolveViewer: async () => ({
    isAdmin: false,
    email: "owner@bakery.example",
    agentEmail: "owner@bakery.example",
    agentRole: "owner",
    workspace: {
      id: 3,
      name: "Open Door Bakery",
      apiKey: "cli_abc123def456",
      inboundEmail: "bakery@inbound.postbox.help",
      senderEmail: h.senderEmail,
      requireSignupConfirmation: false,
      legalName: null,
      postalAddress: "12 Mill Lane",
      brandAccentHex: null,
      brandSignOff: null,
      brandLogo: null,
    } satisfies Partial<Workspace> as Workspace,
  }) satisfies Viewer,
}));

vi.mock("@/lib/welcome-store", async () => ({
  ...(await vi.importActual<typeof import("../lib/welcome-store")>("@/lib/welcome-store")),
  getWelcomeEmail: vi.fn<typeof import("../lib/welcome-store").getWelcomeEmail>(async () => null),
}));

import InstallPage from "../app/(dashboard)/settings/install/page";
import WelcomePage from "../app/(dashboard)/newsletters/welcome/page";
import { EMAIL_FROM_ADDRESS } from "../lib/config";

it.each([
  ["Setup steps", InstallPage],
  ["Welcome email", WelcomePage],
])("%s shows the shop's own address once it works, and ours until then", async (_name, Page) => {
  const own = "hello@bakery.example";

  h.senderEmail = null;
  const before = renderToStaticMarkup(await Page());
  expect(before).toContain(EMAIL_FROM_ADDRESS);
  expect(before).not.toContain(own);

  h.senderEmail = own;
  const after = renderToStaticMarkup(await Page());
  expect(after).toContain(own);
  expect(after).not.toContain(EMAIL_FROM_ADDRESS);
});
