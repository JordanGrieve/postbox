import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { eq, inArray, notInArray, sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";
import { db } from "@/db";
import {
  sendingDomainOwners,
  sendingDomains,
  workspaces,
  type DnsRecord,
  type SendingDomain,
} from "@/db/schema";
import { deleteWorkspace, exportWorkspaceData } from "@/lib/data";
import type { DomainProvider } from "@/lib/resend-domains";
import {
  checkSendingDomain,
  dnsSetupLink,
  dropAbandonedDomains,
  forgetAtProvider,
  getSendingDomain,
  refreshSendingDomains,
  removeSendingDomain,
  retireSender,
  setSenderAddress,
} from "@/lib/sending-domain-store";
import { throwawayWorkspace, type ThrowawayWorkspace } from "./throwaway-workspace";

/**
 * A workspace's own sending domain against real tables, with an account at
 * Resend that exists only here (tests/db/setup.ts makes the real one throw).
 *
 * Two workspaces throughout. The scheduled half looks at every row there is and
 * this database is shared, so the pretend account also says what we already
 * think of every domain that is not from this file, and no check changes those.
 * The daily tidy-up does to them what it would on any other day.
 */

let mine: ThrowawayWorkspace;
let theirs: ThrowawayWorkspace;
let resend: ReturnType<typeof pretendResend>;

const records = (found: boolean): DnsRecord[] => [
  { type: "TXT", name: "resend._domainkey", value: "p=abc", priority: null, found },
];

function pretendResend() {
  const account = new Map<string, { name: string; status: string; found: boolean; createdAt: Date }>();
  /** Domains with our signing key in their DNS. Resend losing one, or our
   *  removing it there, does not take it out. */
  const dns = new Set<string>();
  const shown = (id: string) => {
    const domain = account.get(id);
    return domain ? { id, ...domain, records: records(domain.found) } : null;
  };
  const provider = {
    create: vi.fn<DomainProvider["create"]>(async (name) => {
      if ([...account.values()].some((d) => d.name === name)) return { ok: false, reason: "registered" };
      const id = `dom_${randomUUID()}`;
      // By the database's clock. This machine's may be anything.
      const { rows } = await db.execute(sql`SELECT now() AS now`);
      account.set(id, { name, status: "not_started", found: false, createdAt: new Date(rows[0]!.now as string) });
      return { ok: true, domain: shown(id)! };
    }),
    get: vi.fn<DomainProvider["get"]>(async (id) => shown(id)),
    verify: vi.fn<DomainProvider["verify"]>(async (id) => {
      const domain = account.get(id);
      if (domain && domain.status !== "verified") domain.status = "pending";
    }),
    list: vi.fn<DomainProvider["list"]>(async () => [
      ...[...account].map(([id, domain]) => ({ id, ...domain })),
      ...(await notOurs()).map((d) => ({ ...d, name: "another.example.com", createdAt: new Date(0) })),
    ]),
    // One that has gone already counts as removed.
    remove: vi.fn<DomainProvider["remove"]>(async (id) => {
      account.delete(id);
      return true;
    }),
    connectLink: vi.fn<DomainProvider["connectLink"]>(async (id) => ({
      provider: "godaddy",
      url: `https://dns.example.com/${id}`,
    })),
  } satisfies DomainProvider;
  return {
    provider,
    account,
    dns,
    keyIsLive: vi.fn(async (domain: string) => dns.has(domain)),
    /** What Resend now says of a domain, and whether it has found its key. */
    says(name: string, status: string, found = status === "verified") {
      const domain = [...account.values()].find((d) => d.name === name);
      if (!domain) throw new Error(`${name} is not in the pretend account`);
      Object.assign(domain, { status, found });
      if (found) dns.add(name);
    },
  };
}

async function notOurs(): Promise<{ id: string; status: string }[]> {
  const rows = await db
    .select({ id: sendingDomains.providerId, status: sendingDomains.status })
    .from(sendingDomains)
    .where(notInArray(sendingDomains.workspaceId, [mine.id, theirs.id]));
  return rows.flatMap(({ id, status }) => (id === null ? [] : { id, status }));
}

/** Nobody else's, in a database that is shared. */
const shop = () => `shop-${randomUUID()}.example.com`;

async function rowOf(ws: { id: number }): Promise<SendingDomain | null> {
  const [row] = await db.select().from(sendingDomains).where(eq(sendingDomains.workspaceId, ws.id));
  return row ?? null;
}

async function senderOf(ws: { id: number }): Promise<string | null> {
  const [row] = await db
    .select({ senderEmail: workspaces.senderEmail })
    .from(workspaces)
    .where(eq(workspaces.id, ws.id));
  return row!.senderEmail;
}

const add = (ws: { id: number }, domain: string, localPart = "hello") =>
  setSenderAddress(ws.id, { localPart, domain }, resend);

const noWait = async () => {};
const check = (ws: { id: number }) => checkSendingDomain(ws.id, resend.provider, noWait);

/** What is written down about whose it is. */
const noteOf = async (domain: string) =>
  (await db.select().from(sendingDomainOwners).where(eq(sendingDomainOwners.domain, domain)))[0] ?? null;

const remove = (ws: { id: number }) => removeSendingDomain(ws.id, () => resend.provider);

/** The domain this workspace has here is one that Resend has. */
async function stillThere(ws: { id: number }) {
  expect([...resend.account.keys()]).toEqual([(await rowOf(ws))!.providerId]);
}

/** What DEPLOYMENT.md says to run. */
const handOver = (domain: string, ws: { id: number }) =>
  db.execute(sql`
    INSERT INTO sending_domain_owners (domain, workspace_id, proven_at) VALUES (${domain}, ${ws.id}, now())
    ON CONFLICT (domain) DO UPDATE SET workspace_id = excluded.workspace_id, proven_at = now()
  `);

/** The next one asked for gets no answer, whether or not Resend added it. */
function answerIsLost({ added }: { added: boolean }) {
  const create = resend.provider.create.getMockImplementation()!;
  resend.provider.create.mockImplementationOnce(async (name) => {
    if (added) await create(name);
    throw new Error("no answer");
  });
}

/** In our account, and not put there by anything in this product. */
const byHand = (name: string, status = "pending") =>
  resend.account.set("dom_by_hand", { name, status, found: false, createdAt: new Date(Date.now() - 3_600_000) });
const untouched = () => expect([...resend.account.keys()]).toEqual(["dom_by_hand"]);

/** As if the last thing asked for was asked for, and made, this long ago. */
async function ago(domain: string, minutes: number) {
  const back = (date: Date) => new Date(date.getTime() - minutes * 60_000);
  const { askedAt, givenAt } = (await noteOf(domain))!;
  await db
    .update(sendingDomainOwners)
    .set({ askedAt: back(askedAt!), givenAt: back(givenAt) })
    .where(eq(sendingDomainOwners.domain, domain));
  for (const d of resend.account.values()) if (d.name === domain) d.createdAt = back(d.createdAt);
}

const daily = () => dropAbandonedDomains(() => resend.provider);

/** Added, and its records found. */
async function working(ws: { id: number }, domain = shop()): Promise<string> {
  expect(await add(ws, domain)).toMatchObject({ ok: true });
  resend.says(domain, "verified");
  expect(await check(ws)).toMatchObject({ status: "verified" });
  expect(await senderOf(ws)).toBe(`hello@${domain}`);
  return domain;
}

beforeAll(async () => {
  mine = await throwawayWorkspace("own-domain");
  theirs = await throwawayWorkspace("own-domain-other");
});
/** Kept after a workspace is deleted, which is the point of them. */
const forgetOwners = (...ids: number[]) =>
  db.delete(sendingDomainOwners).where(inArray(sendingDomainOwners.workspaceId, ids));

afterAll(async () => {
  await forgetOwners(mine.id, theirs.id);
  await mine?.remove();
  await theirs?.remove();
});
beforeEach(async () => {
  const both = [mine.id, theirs.id];
  await db.delete(sendingDomains).where(inArray(sendingDomains.workspaceId, both));
  await forgetOwners(...both);
  await db.update(workspaces).set({ senderEmail: null }).where(inArray(workspaces.id, both));
  resend = pretendResend();
  vi.restoreAllMocks();
  for (const level of ["warn", "error"] as const) vi.spyOn(console, level).mockImplementation(() => {});
});

describe("adding an address", () => {
  it("keeps what the owner has to do, and sends from ours until it is done", async () => {
    const domain = shop();
    const view = {
      address: `hello@${domain}`,
      domain,
      status: "pending",
      records: records(false),
      dnsProvider: "godaddy",
      workedBefore: false,
    };
    expect(await add(mine, domain)).toEqual({ ok: true, domain: view });
    expect(await getSendingDomain(mine.id)).toEqual(view);
    expect(await senderOf(mine)).toBeNull();
    expect(resend.provider.verify, "nobody asked Resend to look").toHaveBeenCalledTimes(1);

    const { providerId } = (await rowOf(mine))!;
    expect(await dnsSetupLink(mine.id, resend.provider)).toBe(`https://dns.example.com/${providerId}`);
    expect(await getSendingDomain(theirs.id)).toBeNull();
    expect(await dnsSetupLink(theirs.id, resend.provider)).toBeNull();
  });

  it("starts being used in the same write that says it works, for that workspace alone", async () => {
    const domain = await working(mine);
    const row = (await rowOf(mine))!;
    expect(row).toMatchObject({ status: "verified", records: records(true) });
    expect(row.verifiedAt).not.toBeNull();
    expect(row.lastCheckedAt).not.toBeNull();
    expect(await getSendingDomain(mine.id)).toMatchObject({ workedBefore: true });
    expect(await senderOf(theirs)).toBeNull();

    // Postgres stamps a row with the transaction that wrote it.
    const { rows } = await db.execute(sql`
      SELECT d.xmin = w.xmin AS together FROM sending_domains d
      JOIN workspaces w ON w.id = d.workspace_id WHERE d.domain = ${domain}
    `);
    expect(rows).toEqual([{ together: true }]);
  });

  it("is refused to a second workspace, and the first one's is untouched", async () => {
    const domain = await working(mine);
    resend.provider.create.mockClear();
    expect(await add(theirs, domain, "someone-else")).toEqual({ ok: false, reason: "taken" });
    expect(await rowOf(theirs)).toBeNull();
    expect(await senderOf(theirs)).toBeNull();
    expect(resend.provider.create).not.toHaveBeenCalled();
    expect(await senderOf(mine)).toBe(`hello@${domain}`);
  });

  it("goes to one of two workspaces that ask at the same moment", async () => {
    const domain = shop();
    const results = await Promise.all([add(mine, domain), add(theirs, domain)]);
    expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
    expect(results.find((r) => !r.ok)).toEqual({ ok: false, reason: "taken" });
    const rows = await db.select().from(sendingDomains).where(eq(sendingDomains.domain, domain));
    expect(rows).toHaveLength(1);
    expect(resend.account.size).toBe(1);
  });

  it.each([
    ["registered", "taken"],
    ["invalid", "invalid"],
    ["full", "full"],
    ["unavailable", "unavailable"],
  ] as const)("leaves nothing behind when Resend says %s", async (reason, told) => {
    const domain = shop();
    // Twice, because one that is registered already is asked for again.
    for (let i = 0; i < 2; i++) resend.provider.create.mockResolvedValueOnce({ ok: false, reason });
    expect(await add(mine, domain)).toEqual({ ok: false, reason: told });
    expect(await rowOf(mine)).toBeNull();
    // Theirs to add again only if it may be there after all.
    if (reason === "unavailable") {
      expect(await noteOf(domain)).toMatchObject({ workspaceId: mine.id, providerId: null, askedAt: expect.any(Date) });
    }
    else expect(await noteOf(domain)).toBeNull();
    resend.provider.create.mockReset().mockImplementation(pretendResend().provider.create);
    // So the next one, a different name included, is not in its way.
    expect(await add(mine, shop())).toMatchObject({ ok: true });
  });

  it("leaves nothing behind when Resend does not answer", async () => {
    resend.provider.create.mockRejectedValueOnce(new Error("no answer"));
    expect(await add(mine, shop())).toEqual({ ok: false, reason: "unavailable" });
    expect(await rowOf(mine)).toBeNull();
  });

  it("survives Resend failing at the two steps after that", async () => {
    resend.provider.connectLink.mockRejectedValueOnce(new Error("no answer"));
    resend.provider.verify.mockRejectedValueOnce(new Error("too many requests"));
    const domain = shop();
    expect(await add(mine, domain)).toMatchObject({ ok: true, domain: { dnsProvider: null } });
    // The look that was never started, started by the hourly job.
    resend.provider.verify.mockClear();
    await refreshSendingDomains("pending", () => resend.provider);
    const { providerId } = (await rowOf(mine))!;
    expect(resend.provider.verify).toHaveBeenCalledExactlyOnceWith(providerId);
  });

  it("writes Resend's id down before asking it for anything else", async () => {
    resend.provider.connectLink.mockImplementationOnce(async (id) => {
      expect((await rowOf(mine))?.providerId).toBe(id);
      return { provider: "ionos", url: "https://dns.example.com" };
    });
    expect(await add(mine, shop())).toMatchObject({ ok: true, domain: { dnsProvider: "ionos" } });
  });

  it("takes the domain back out of Resend when it was removed meanwhile", async () => {
    const domain = shop();
    const create = resend.provider.create.getMockImplementation()!;
    resend.provider.create.mockImplementationOnce(async (name) => {
      const created = await create(name);
      expect(await removeSendingDomain(mine.id, () => resend.provider)).toBe(true);
      // Somebody else is quick enough to ask for it in that gap.
      await db.insert(sendingDomains).values({ workspaceId: theirs.id, domain, localPart: "hello" });
      return created;
    });
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
    expect(resend.account.size).toBe(0);
    expect(await rowOf(mine)).toBeNull();
    expect((await rowOf(theirs))?.providerId, "given the other one's domain").toBeNull();
    expect(await noteOf(domain), "kept from everybody for having been asked for").toBeNull();
  });

  it("does not take away one added again while the first try was still waiting", async () => {
    const domain = shop();
    const create = resend.provider.create.getMockImplementation()!;
    resend.provider.create.mockImplementationOnce(async (name) => {
      const created = await create(name);
      // Reloaded, removed as the page suggests, and added again.
      await remove(mine);
      expect(await add(mine, domain)).toMatchObject({ ok: true });
      return created;
    });
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
    await stillThere(mine);
  });

  it("does not take away a later one's when an earlier try never heard either", async () => {
    const domain = shop();
    answerIsLost({ added: false });
    await add(mine, domain);
    const create = resend.provider.create.getMockImplementation()!;
    resend.provider.create.mockImplementationOnce(async (name) => {
      await remove(mine);
      expect(await add(mine, domain)).toMatchObject({ ok: true });
      return create(name); // Registered by now, and made since we first asked.
    });
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
    await stillThere(mine);
  });

  it("does not lose track of a later one that never heard, when it is told no itself", async () => {
    const domain = shop();
    const create = resend.provider.create.getMockImplementation()!;
    resend.provider.create.mockImplementationOnce(async () => {
      await remove(mine);
      resend.provider.create.mockImplementationOnce(async (name) => {
        await create(name);
        throw new Error("no answer");
      });
      expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
      return { ok: false, reason: "invalid" };
    });
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "invalid" });
    expect(await noteOf(domain)).toMatchObject({ askedAt: expect.any(Date) });
    await ago(domain, 10);
    expect(await add(mine, domain)).toMatchObject({ ok: true });
    await stillThere(mine);
  });

  it("is refused when somebody else's note of it goes in at the same moment", async () => {
    const domain = shop();
    // Held open until ours has looked for a note and found none.
    const held = db.execute(sql`
      WITH noted AS (
        INSERT INTO sending_domain_owners (domain, workspace_id, proven_at)
        VALUES (${domain}, ${theirs.id}, now()) RETURNING domain
      )
      SELECT pg_sleep(2) FROM noted
    `);
    await new Promise((resolve) => setTimeout(resolve, 700));
    const [, result] = await Promise.all([held, add(mine, domain)]);
    expect(result).toEqual({ ok: false, reason: "taken" });
    expect(await rowOf(mine)).toBeNull();
    expect(resend.provider.create).not.toHaveBeenCalled();
    expect(await noteOf(domain)).toMatchObject({ workspaceId: theirs.id, askedAt: null });
  });

  it("does not take away one added again before the last was out of Resend", async () => {
    const domain = await working(mine);
    resend.provider.remove.mockImplementationOnce(async (id) => {
      expect(await add(mine, domain)).toMatchObject({ ok: true });
      resend.account.delete(id);
      return true;
    });
    await remove(mine);
    await stillThere(mine);
  });
});

describe("a row left by a request that died half-way", () => {
  const halfFinished = (ws: { id: number }, domain: string, minutes: number) =>
    db.insert(sendingDomains).values({
      workspaceId: ws.id,
      domain,
      localPart: "hello",
      createdAt: new Date(Date.now() - minutes * 60_000),
    });

  it("does not stop the next try", async () => {
    const domain = shop();
    await halfFinished(mine, domain, 3);
    await halfFinished(theirs, shop(), 3);
    expect(await add(mine, domain)).toMatchObject({ ok: true, domain: { records: records(false) } });
    expect((await rowOf(mine))!.providerId).not.toBeNull();
    expect(await rowOf(theirs), "another workspace's was cleared").not.toBeNull();
  });

  it("is left alone while it may still be finishing, and says to try again", async () => {
    const domain = shop();
    await halfFinished(mine, domain, 1);
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
    expect(resend.provider.create).not.toHaveBeenCalled();
    expect(await rowOf(mine)).not.toBeNull();
  });
});

/*
  Resend gives a domain the same key each time it is added, and the records of a
  shop that has left are still in its DNS. So whoever added it next would pass
  the check without having touched it, and send as that shop.
*/
describe("a domain somebody else was given the records for", () => {
  it("is not another workspace's to add once they have gone, and is still theirs", async () => {
    const domain = await working(mine);
    await remove(mine);
    resend.provider.create.mockClear();
    expect(await add(theirs, domain)).toEqual({ ok: false, reason: "taken" });
    expect(await rowOf(theirs)).toBeNull();
    expect(resend.provider.create).not.toHaveBeenCalled();
    await working(mine, domain);
  });

  it("is still not when their whole workspace is deleted", async () => {
    const closing = await throwawayWorkspace("own-domain-gone");
    try {
      const domain = await working(closing);
      const gone = await deleteWorkspace(closing.id);
      await forgetAtProvider(gone!.sendingDomainId!, () => resend.provider);
      expect(await add(theirs, domain)).toEqual({ ok: false, reason: "taken" });
    } finally {
      await forgetOwners(closing.id);
      await closing.remove();
    }
  });

  it("is handed over by writing down whose it is now, and not while it is in use", async () => {
    const domain = await working(mine);
    await handOver(domain, theirs);
    expect(await add(theirs, domain)).toEqual({ ok: false, reason: "taken" });
    // Looked at again before the first one has let go of it.
    expect(await check(mine)).toMatchObject({ status: "verified" });
    expect(await senderOf(mine)).toBe(`hello@${domain}`);

    await remove(mine);
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "taken" });
    await working(theirs, domain);
  });

  it("is theirs before it has ever worked, because the records may go in at any time", async () => {
    const domain = shop();
    await add(mine, domain);
    await remove(mine);
    resend.dns.add(domain);
    resend.keyIsLive.mockClear();
    resend.provider.create.mockClear();
    expect(await add(theirs, domain)).toEqual({ ok: false, reason: "taken" });
    expect(resend.provider.create).not.toHaveBeenCalled();
    // They are who put them in, so nobody has to be asked.
    await working(mine, domain);
    expect(resend.keyIsLive).not.toHaveBeenCalled();
  });

  it("is anybody's again ninety days on when it never worked, and never when it did", async () => {
    const given = (domain: string, daysAgo: number) =>
      db
        .update(sendingDomainOwners)
        .set({ givenAt: new Date(Date.now() - daysAgo * 86_400_000) })
        .where(eq(sendingDomainOwners.domain, domain));

    const unused = shop();
    await add(mine, unused);
    await given(unused, 91);
    await daily();
    await remove(mine);
    expect(await add(theirs, unused), "forgotten while it was being set up").toEqual({ ok: false, reason: "taken" });
    await given(unused, 89);
    await daily();
    expect(await add(theirs, unused)).toEqual({ ok: false, reason: "taken" });
    await given(unused, 91);
    await daily();
    expect(await add(theirs, unused)).toMatchObject({ ok: true });
    await remove(theirs);

    const worked = await working(mine);
    await remove(mine);
    await given(worked, 400);
    resend.dns.clear(); // So it is the note that refuses it, and not the key.
    await daily();
    expect(await add(theirs, worked)).toEqual({ ok: false, reason: "taken" });
  });

  it("is no way to keep other people's, one after another", async () => {
    const worked = await working(mine);
    await remove(mine);
    const unfinished = [shop(), shop(), shop(), shop(), shop()];
    for (const domain of unfinished) {
      await add(mine, domain);
      await remove(mine);
    }
    const kept = await Promise.all([worked, ...unfinished].map(async (d) => (await noteOf(d)) !== null));
    expect(kept).toEqual([true, false, false, true, true, true]);
    expect(await add(theirs, unfinished[0]!)).toMatchObject({ ok: true });
  });

  it("is not let go of before we have heard, or while Resend will not let go of it", async () => {
    const [unheard, unremoved] = [shop(), shop()];
    const left = () => [...resend.account.values()].map((d) => d.name);
    answerIsLost({ added: true });
    await add(mine, unheard);
    await add(mine, unremoved);
    resend.provider.remove.mockResolvedValueOnce(false);
    await remove(mine);
    for (let i = 0; i < 2; i++) {
      await add(mine, shop());
      await remove(mine);
    }
    resend.provider.remove.mockResolvedValueOnce(false);
    await add(mine, shop());
    expect(await noteOf(unremoved)).toMatchObject({ workspaceId: mine.id });
    await remove(mine);
    expect(left()).toEqual([unheard, unremoved]);

    await add(mine, shop());
    await remove(mine);
    expect(await noteOf(unremoved)).toBeNull();
    expect(left()).toEqual([unheard]);
    expect(await noteOf(unheard)).toMatchObject({ workspaceId: mine.id });
  });

  it("is counted from the last time they were given them", async () => {
    const domain = shop();
    await add(mine, domain);
    await remove(mine);
    await db
      .update(sendingDomainOwners)
      .set({ givenAt: new Date(Date.now() - 91 * 86_400_000) })
      .where(eq(sendingDomainOwners.domain, domain));
    await add(mine, domain);
    await remove(mine);
    await dropAbandonedDomains(() => resend.provider);
    expect(await add(theirs, domain)).toEqual({ ok: false, reason: "taken" });
  });
});

/*
  The same danger, from a domain nobody here is known to have: the last owner
  used Resend some other way, or had it here before any of this was written down.
*/
describe("a domain that is set up already, and not known to be theirs", () => {
  it("is refused, and leaves nothing behind", async () => {
    const domain = shop();
    resend.dns.add(domain);
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "taken" });
    expect(await rowOf(mine)).toBeNull();
    expect(resend.account.size).toBe(0);
    expect(await add(mine, shop()), "in the way of another one").toMatchObject({ ok: true });
  });

  it("is theirs once we have written down that it is", async () => {
    const domain = shop();
    resend.dns.add(domain);
    await handOver(domain, mine);
    await working(mine, domain);
  });

  it("is refused for now when DNS will not say", async () => {
    resend.keyIsLive.mockRejectedValueOnce(new Error("queryTxt ETIMEOUT"));
    const domain = shop();
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
    expect(await rowOf(mine)).toBeNull();
    expect(resend.account.size).toBe(0);
    expect(await add(mine, domain)).toMatchObject({ ok: true });
  });

  it("is decided before the hourly job could start using it", async () => {
    resend.keyIsLive.mockImplementationOnce(async () => {
      expect((await rowOf(mine))?.providerId).toBeNull();
      return false;
    });
    expect(await add(mine, shop())).toMatchObject({ ok: true });
    expect(resend.keyIsLive).toHaveBeenCalledOnce();
  });

  it("is not asked about one that has worked for them before", async () => {
    const domain = await working(mine);
    await removeSendingDomain(mine.id, () => resend.provider);
    resend.keyIsLive.mockClear();
    await working(mine, domain);
    expect(resend.keyIsLive).not.toHaveBeenCalled();
  });

  it.each(["verified", "pending"])("is refused when it is %s in our own Resend account, and stays there", async (status) => {
    const domain = shop();
    byHand(domain, status);
    // However often they ask.
    for (let i = 0; i < 2; i++) expect(await add(mine, domain)).toEqual({ ok: false, reason: "taken" });
    expect(await rowOf(mine)).toBeNull();
    untouched();
  });

  it("stays there when they ask and hear nothing, and ask again", async () => {
    const domain = shop();
    byHand(domain);
    answerIsLost({ added: false });
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "taken" });
    untouched();
    expect(await noteOf(domain), "theirs for having asked").toBeNull();
  });

  it("stays there when they ask, think better of it, and ask again before the answer", async () => {
    const domain = shop();
    byHand(domain);
    const create = resend.provider.create.getMockImplementation()!;
    resend.provider.create.mockImplementationOnce(async (name) => {
      await remove(mine);
      expect(await add(mine, domain)).toEqual({ ok: false, reason: "taken" });
      return create(name);
    });
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "taken" });
    untouched();
  });

  it("stays there when the daily job looks for the one they never heard about", async () => {
    const domain = shop();
    byHand(domain);
    answerIsLost({ added: false });
    await add(mine, domain);
    await daily();
    untouched();
  });

  it("is refused to somebody who had it before, when it was added again by something else", async () => {
    const domain = await working(mine);
    await remove(mine);
    byHand(domain);
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "taken" });
    untouched();
    // Still theirs, and waiting for nothing: one added by hand tomorrow is not ours.
    expect(await noteOf(domain)).toMatchObject({ workspaceId: mine.id, askedAt: null });
  });

  it("is still asked about when all we know is that they asked", async () => {
    const domain = shop();
    resend.provider.create.mockRejectedValueOnce(new Error("no answer"));
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
    resend.dns.add(domain);
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "taken" });
    expect(resend.account.size).toBe(0);
  });
});

describe("a domain left in our Resend account, with nothing here to show for it", () => {
  it("is cleared out by the next try when the answer never came, and then waits for nothing", async () => {
    const domain = shop();
    answerIsLost({ added: true });
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
    expect(resend.account.size).toBe(1);

    expect(await add(mine, domain)).toMatchObject({ ok: true, domain: { records: records(false) } });
    await stillThere(mine);
    expect(await noteOf(domain)).toMatchObject({ askedAt: null, providerId: (await rowOf(mine))!.providerId });
  });

  it("is still known when it was the first of two tries that got through", async () => {
    const domain = shop();
    answerIsLost({ added: true });
    await add(mine, domain);
    await ago(domain, 10);
    answerIsLost({ added: false });
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
    expect(await add(mine, domain)).toMatchObject({ ok: true });
    await stillThere(mine);
  });

  it("is cleared out for an owner coming back, who has an id written down from the last time", async () => {
    const domain = await working(mine);
    await remove(mine);
    answerIsLost({ added: true });
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
    await working(mine, domain);
    await stillThere(mine);
  });

  it("is cleared out for somebody it has been handed over to", async () => {
    const domain = await working(mine);
    await remove(mine);
    answerIsLost({ added: true });
    await add(mine, domain);
    await handOver(domain, theirs);
    await working(theirs, domain);
    await stillThere(theirs);
  });

  it("is cleared out within the day when nobody tries again", async () => {
    const [first, again] = [shop(), await working(theirs)];
    await remove(theirs);
    for (const [ws, domain] of [[mine, first], [theirs, again]] as const) {
      answerIsLost({ added: true });
      await add(ws, domain);
    }
    expect(resend.account.size).toBe(2);
    await daily();
    expect(resend.account.size).toBe(0);
    expect(await noteOf(first), "Resend may be adding it yet").toMatchObject({ askedAt: expect.any(Date) });

    await ago(first, 61);
    await ago(again, 61);
    await daily();
    expect(await noteOf(first), "kept from everybody for having been asked for").toBeNull();
    expect(await noteOf(again)).toMatchObject({ workspaceId: theirs.id, askedAt: null });
  });

  it("is waited for until Resend has let go of it", async () => {
    const domain = shop();
    answerIsLost({ added: true });
    await add(mine, domain);
    await ago(domain, 61);
    resend.provider.remove.mockResolvedValueOnce(false);
    await daily();
    expect(await noteOf(domain)).toMatchObject({ askedAt: expect.any(Date) });
    await daily();
    expect(resend.account.size).toBe(0);
    expect(await noteOf(domain)).toBeNull();
  });

  it("is not one that somebody is adding while the daily job looks", async () => {
    const domain = shop();
    answerIsLost({ added: false });
    await add(mine, domain);
    await ago(domain, 61);
    const list = resend.provider.list.getMockImplementation()!;
    resend.provider.list.mockImplementationOnce(async () => {
      expect(await add(mine, domain)).toMatchObject({ ok: true });
      return list();
    });
    await daily();
    await stillThere(mine);
    expect(await noteOf(domain)).toMatchObject({ workspaceId: mine.id });
  });

  it("is not one that was asked for again, and not heard about, while the daily job looked", async () => {
    const domain = shop();
    answerIsLost({ added: false });
    await add(mine, domain);
    await ago(domain, 61);
    const list = resend.provider.list.getMockImplementation()!;
    resend.provider.list.mockImplementationOnce(async () => {
      const there = await list();
      answerIsLost({ added: true });
      await add(mine, domain);
      return there;
    });
    await daily();
    expect(resend.account.size).toBe(1);
    expect(await noteOf(domain)).toMatchObject({ askedAt: expect.any(Date) });
  });

  it("is cleared out within the day when they come back for it on the ninetieth", async () => {
    const domain = shop();
    await add(mine, domain);
    await remove(mine);
    await db
      .update(sendingDomainOwners)
      .set({ givenAt: new Date(Date.now() - 91 * 86_400_000) })
      .where(eq(sendingDomainOwners.domain, domain));
    answerIsLost({ added: true });
    await add(mine, domain);
    await daily();
    expect(resend.account.size).toBe(0);
  });

  it("is cleared out within the day when it was refused them and could not be removed", async () => {
    const domain = shop();
    resend.dns.add(domain);
    resend.provider.remove.mockResolvedValueOnce(false);
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "taken" });
    expect(resend.account.size).toBe(1);
    // And it is no more theirs than it was.
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "taken" });
    resend.provider.remove.mockResolvedValueOnce(false);
    await add(mine, domain);
    await daily();
    expect(resend.account.size).toBe(0);
  });

  it("is kept when it was saved after all, and only the reply to us was lost", async () => {
    const domain = shop();
    const execute = db.execute.bind(db);
    const text = new PgDialect();
    let lost = 0;
    vi.spyOn(db, "execute").mockImplementation(((query: Parameters<typeof db.execute>[0]) => {
      const answer = execute(query);
      if (typeof query === "string" || !text.sqlToQuery(query.getSQL()).sql.includes("SET provider_id = ")) return answer;
      lost++;
      return answer.then(() => {
        throw new Error("no answer");
      });
    }) as typeof db.execute);
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
    expect(lost).toBe(1);
    await stillThere(mine);
    expect(await add(mine, domain)).toMatchObject({ ok: true, domain: { records: records(false) } });
  });

  it("is cleared out by the next try when it could not be saved", async () => {
    const domain = shop();
    const create = resend.provider.create.getMockImplementation()!;
    resend.provider.create.mockImplementationOnce(async (name) => {
      const created = await create(name);
      if (!created.ok) throw new Error("the pretend account is not empty");
      // An id is only ever in one row, so the save is refused.
      await db
        .insert(sendingDomains)
        .values({ workspaceId: theirs.id, domain: shop(), localPart: "hello", providerId: created.domain.id });
      return created;
    });
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
    await db.delete(sendingDomains).where(eq(sendingDomains.workspaceId, theirs.id));
    await db
      .update(sendingDomains)
      .set({ createdAt: new Date(Date.now() - 180_000) })
      .where(eq(sendingDomains.workspaceId, mine.id));
    expect(await add(mine, domain)).toMatchObject({ ok: true });
    await stillThere(mine);
  });

  it("is cleared out by its owner when it could not be removed, as soon as it can", async () => {
    const domain = await working(mine);
    resend.provider.remove.mockResolvedValueOnce(false);
    await remove(mine);
    expect(resend.account.size).toBe(1);
    resend.provider.remove.mockResolvedValueOnce(false);
    expect(await add(mine, domain)).toEqual({ ok: false, reason: "unavailable" });
    await working(mine, domain);
    await stillThere(mine);
  });

  it("is asked for once more when it has gone by the time we look", async () => {
    const domain = shop();
    resend.provider.create.mockResolvedValueOnce({ ok: false, reason: "registered" });
    expect(await add(mine, domain)).toMatchObject({ ok: true });
    await stillThere(mine);
  });
});

describe("changing it", () => {
  it("to another name at a domain that works is used at once, and asks nobody", async () => {
    const domain = await working(mine);
    await working(theirs);
    const before = await senderOf(theirs);
    vi.clearAllMocks();
    expect(await add(mine, domain, "orders")).toMatchObject({
      ok: true,
      domain: { address: `orders@${domain}`, status: "verified" },
    });
    expect(await senderOf(mine)).toBe(`orders@${domain}`);
    expect(await senderOf(theirs)).toBe(before);
    for (const call of Object.values(resend.provider)) expect(call).not.toHaveBeenCalled();
  });

  it("to another name while still waiting does not start using it", async () => {
    const domain = shop();
    await add(mine, domain);
    expect(await add(mine, domain, "orders")).toMatchObject({
      ok: true,
      domain: { address: `orders@${domain}`, status: "pending" },
    });
    expect(await senderOf(mine)).toBeNull();
  });

  it("to another domain is refused until the first is removed", async () => {
    const domain = await working(mine);
    const next = shop();
    expect(await add(mine, next)).toEqual({ ok: false, reason: "has_another" });
    expect(await senderOf(mine)).toBe(`hello@${domain}`);
    await removeSendingDomain(mine.id, () => resend.provider);
    expect(await add(mine, next)).toMatchObject({ ok: true, domain: { domain: next } });
  });
});

describe("checking now", () => {
  it("looks a few times, because Resend answers before it has looked", async () => {
    const domain = shop();
    await add(mine, domain);
    const waits: number[] = [];
    const view = await checkSendingDomain(mine.id, resend.provider, async (ms) => {
      waits.push(ms);
      if (waits.length === 2) resend.says(domain, "verified");
    });
    expect(view).toMatchObject({ status: "verified" });
    expect(waits).toHaveLength(2);
  });

  it("gives up after three, and the address stays unused", async () => {
    await add(mine, shop());
    expect(await check(mine)).toMatchObject({ status: "pending" });
    // Once before asking Resend to look, and three times after.
    expect(resend.provider.get).toHaveBeenCalledTimes(4);
    expect(await senderOf(mine)).toBeNull();
  });

  it("does not ask Resend to look again at one that works", async () => {
    await working(mine);
    resend.provider.verify.mockClear();
    expect(await check(mine)).toMatchObject({ status: "verified" });
    expect(resend.provider.verify).not.toHaveBeenCalled();
  });

  it("stops using one that Resend no longer has, and shows no records for it", async () => {
    await working(mine);
    resend.account.clear();
    expect(await check(mine)).toMatchObject({ status: "failed", workedBefore: true, records: [] });
    expect(await senderOf(mine)).toBeNull();
  });

  it("does not use one until its key is found, whatever Resend calls it", async () => {
    const domain = shop();
    await add(mine, domain);
    for (const status of ["partially_verified", "verified"]) {
      resend.says(domain, status, false);
      expect(await check(mine), status).toMatchObject({ status: "pending" });
      expect(await senderOf(mine), status).toBeNull();
    }
    resend.says(domain, "partially_verified", true);
    expect(await check(mine)).toMatchObject({ status: "verified" });
    expect(await senderOf(mine)).toBe(`hello@${domain}`);
  });

  it("changes nothing when Resend does not answer, and is null with nothing to check", async () => {
    const domain = await working(mine);
    resend.provider.get.mockRejectedValueOnce(new Error("no answer"));
    await expect(check(mine)).rejects.toThrow("no answer");
    expect(await senderOf(mine)).toBe(`hello@${domain}`);
    expect(await check(theirs)).toBeNull();
  });
});

describe("keeping up with everybody's", () => {
  const refresh = (which: "pending" | "all") => refreshSendingDomains(which, () => resend.provider);

  it("starts using one that has become ready, and stops using one that broke", async () => {
    const ready = shop();
    await add(mine, ready);
    await working(theirs);
    resend.says(ready, "verified");
    const broken = (await rowOf(theirs))!;
    resend.says(broken.domain, "failed");
    vi.clearAllMocks();

    expect(await refresh("all")).toMatchObject({ changed: 2 });
    expect(await rowOf(mine)).toMatchObject({ status: "verified", records: records(true) });
    expect(await senderOf(mine)).toBe(`hello@${ready}`);
    expect(await rowOf(theirs)).toMatchObject({ status: "failed", records: records(false) });
    expect((await rowOf(theirs))!.verifiedAt, "it did work once").toEqual(broken.verifiedAt);
    expect(await senderOf(theirs)).toBeNull();
    expect(console.error).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("stopped working"), theirs.id);

    // One list for everybody, and a closer look only at those that changed.
    expect(resend.provider.list).toHaveBeenCalledTimes(1);
    expect(resend.provider.get).toHaveBeenCalledTimes(2);

    // And back again once its records are.
    resend.says(broken.domain, "verified");
    await refresh("all");
    expect(await senderOf(theirs)).toBe(`hello@${broken.domain}`);
  });

  it("has Resend start again, once a day, on one it gave up on", async () => {
    const domain = shop();
    await add(mine, domain);
    const { providerId } = (await rowOf(mine))!;
    resend.says(domain, "failed");
    resend.provider.verify.mockClear();
    await refresh("pending");
    expect(resend.provider.verify).not.toHaveBeenCalled();
    await refresh("all");
    expect(resend.provider.verify).toHaveBeenCalledExactlyOnceWith(providerId);

    // So records added a week late are found without anybody pressing anything.
    resend.says(domain, "verified");
    await refresh("all");
    expect(await senderOf(mine)).toBe(`hello@${domain}`);
  });

  it("looks only at the ones still waiting, each hour", async () => {
    const ready = shop();
    await add(mine, ready);
    const fine = await working(theirs);
    resend.says(ready, "verified");
    resend.says(fine, "failed");
    expect(await refresh("pending")).toMatchObject({ changed: 1 });
    expect(await senderOf(mine)).toBe(`hello@${ready}`);
    expect(await senderOf(theirs)).toBe(`hello@${fine}`);
  });

  it("stops using one that lost its key while Resend still looks for it, and uses it again after", async () => {
    const domain = await working(mine);
    resend.says(domain, "temporary_failure", false);
    expect(await refresh("all")).toMatchObject({ changed: 1 });
    expect(await senderOf(mine)).toBeNull();
    expect(await getSendingDomain(mine.id)).toMatchObject({
      status: "pending",
      workedBefore: true,
      records: records(false),
    });
    resend.says(domain, "verified");
    await refresh("pending");
    expect(await senderOf(mine)).toBe(`hello@${domain}`);
  });

  it("changes nothing over a missing record that is not the key", async () => {
    const domain = await working(mine);
    const before = (await rowOf(mine))!;
    resend.says(domain, "temporary_failure", true);
    expect(await refresh("all")).toMatchObject({ changed: 0 });
    const after = (await rowOf(mine))!;
    expect(after).toEqual({ ...before, lastCheckedAt: after.lastCheckedAt });
    expect(after.lastCheckedAt!.getTime()).toBeGreaterThan(before.lastCheckedAt!.getTime());
    expect(await senderOf(mine)).toBe(`hello@${domain}`);
  });

  it("stops using one that has gone from the Resend account", async () => {
    await working(mine);
    await working(theirs);
    resend.account.delete((await rowOf(mine))!.providerId!);
    await refresh("all");
    expect(await rowOf(mine)).toMatchObject({ status: "failed" });
    expect(await senderOf(mine)).toBeNull();
    expect(await senderOf(theirs)).not.toBeNull();
  });

  it("stops showing the records of one that had failed already, once it has gone too", async () => {
    const domain = shop();
    await add(mine, domain);
    resend.says(domain, "failed");
    await refresh("all");
    expect(await rowOf(mine)).toMatchObject({ status: "failed", records: records(false) });
    resend.account.clear();
    await refresh("all");
    expect(await rowOf(mine)).toMatchObject({ status: "failed", records: [] });
    resend.provider.get.mockClear();
    await refresh("all");
    expect(resend.provider.get).not.toHaveBeenCalled();
  });

  it("does not hold everybody up over one that cannot be read", async () => {
    const [stuck, ready] = [shop(), shop()];
    await add(mine, stuck);
    await add(theirs, ready);
    resend.says(stuck, "verified");
    resend.says(ready, "verified");
    const stuckId = (await rowOf(mine))!.providerId;
    const get = resend.provider.get.getMockImplementation()!;
    resend.provider.get.mockImplementation(async (id) => {
      if (id === stuckId) throw new Error("no answer");
      return get(id);
    });
    expect(await refresh("pending")).toMatchObject({ changed: 1 });
    expect(await senderOf(theirs)).toBe(`hello@${ready}`);
    expect(await rowOf(mine)).toMatchObject({ status: "pending" });
    expect(await senderOf(mine)).toBeNull();
  });

  it("does not hold everybody up over one that is never answered", async () => {
    const [stuck, ready] = [shop(), shop()];
    await add(mine, stuck);
    await add(theirs, ready);
    resend.says(stuck, "verified");
    resend.says(ready, "verified");
    const stuckId = (await rowOf(mine))!.providerId;
    const get = resend.provider.get.getMockImplementation()!;
    resend.provider.get.mockImplementation((id) => (id === stuckId ? new Promise(() => {}) : get(id)));
    void refresh("pending"); // Still waiting when this test is over.
    await vi.waitFor(async () => expect(await senderOf(theirs)).toBe(`hello@${ready}`), {
      timeout: 10_000,
      interval: 250,
    });
    expect(await senderOf(mine)).toBeNull();
  });

  it("does not use one whose key has not been found, and stops using one that loses it", async () => {
    const waiting = shop();
    await add(mine, waiting);
    await working(theirs);
    resend.says(waiting, "partially_verified", false);
    resend.says((await rowOf(theirs))!.domain, "partially_verified", false);
    await refresh("all");
    expect(await rowOf(mine)).toMatchObject({ status: "pending" });
    expect(await senderOf(mine)).toBeNull();
    expect(await rowOf(theirs)).toMatchObject({ status: "pending", records: records(false) });
    expect(await senderOf(theirs)).toBeNull();
  });

  it("changes nothing at all when Resend will not give the list", async () => {
    const domain = await working(mine);
    resend.provider.list.mockRejectedValueOnce(new Error("no answer"));
    await expect(refresh("all")).rejects.toThrow("no answer");
    expect(await senderOf(mine)).toBe(`hello@${domain}`);
  });

  it("does not leave a working domain unused when a send is refused at that moment", async () => {
    const domain = await working(mine);
    await db.update(sendingDomains).set({ status: "pending" }).where(eq(sendingDomains.workspaceId, mine.id));
    /*
      What retireSender does, held open for long enough that the look starts
      before it is done: each step waits for the last, so both rows are locked
      while it sleeps.
    */
    const refused = db.execute(sql`
      WITH retired AS (
        UPDATE sending_domains SET status = 'failed' WHERE workspace_id = ${mine.id} RETURNING workspace_id
      ),
      cleared AS (
        UPDATE workspaces w SET sender_email = NULL
        FROM retired WHERE w.id = retired.workspace_id RETURNING w.id
      )
      SELECT pg_sleep(2) FROM cleared
    `);
    await new Promise((resolve) => setTimeout(resolve, 700));
    await Promise.all([refused, refresh("pending")]);
    expect(await rowOf(mine)).toMatchObject({ status: "verified" });
    expect(await senderOf(mine)).toBe(`hello@${domain}`);
  });
});

describe("an address Resend has just refused", () => {
  it("has its records looked at within the hour, and is then left for the daily job", async () => {
    const domain = await working(mine);
    await retireSender(`Shop <hello@${domain}>`);
    expect((await rowOf(mine))!.records, "nobody has looked").toEqual(records(true));
    const look = (which: "pending" | "all") => refreshSendingDomains(which, () => resend.provider);

    resend.says(domain, "failed");
    await look("pending");
    expect(await rowOf(mine)).toMatchObject({ status: "failed", records: records(false) });
    resend.provider.get.mockClear();
    await look("pending");
    await look("all");
    expect(resend.provider.get).not.toHaveBeenCalled();
  });

  it("is used again within the hour if it was fine all along", async () => {
    const domain = await working(mine);
    await retireSender(`Shop <hello@${domain}>`);
    await refreshSendingDomains("pending", () => resend.provider);
    expect(await senderOf(mine)).toBe(`hello@${domain}`);
  });

  it("stops being used by the workspace that has it, and by nobody else", async () => {
    const domain = await working(mine);
    const other = await working(theirs);
    await retireSender(`"Smith, Jones & Co" <hello@${domain}>`);
    expect(await senderOf(mine)).toBeNull();
    expect(await rowOf(mine)).toMatchObject({ status: "failed" });
    expect(await senderOf(theirs)).toBe(`hello@${other}`);
    expect(await rowOf(theirs)).toMatchObject({ status: "verified" });
  });

  it("is no matter when nobody has it", async () => {
    const domain = await working(mine);
    await retireSender(`Somebody <orders@${domain}>`);
    await retireSender("Postbox <replies@postbox.help>");
    expect(await senderOf(mine)).toBe(`hello@${domain}`);
    expect(console.error).not.toHaveBeenCalled();
  });
});

describe("letting go of one", () => {
  it("clears the address, the row and the place at Resend, for one workspace", async () => {
    await working(mine);
    const other = await working(theirs);
    const { providerId } = (await rowOf(mine))!;
    expect(await removeSendingDomain(mine.id, () => resend.provider)).toBe(true);
    expect(await rowOf(mine)).toBeNull();
    expect(await senderOf(mine)).toBeNull();
    expect(resend.provider.remove).toHaveBeenCalledExactlyOnceWith(providerId);
    expect(await senderOf(theirs)).toBe(`hello@${other}`);

    expect(await removeSendingDomain(mine.id, () => resend.provider)).toBe(false);
    expect(resend.provider.remove).toHaveBeenCalledTimes(1);
  });

  it("is done on our side whatever Resend says, and the log says what is left", async () => {
    const leftBehind = expect.stringContaining("still at Resend");
    await working(mine);
    const { providerId } = (await rowOf(mine))!;
    resend.provider.remove.mockRejectedValueOnce(new Error("no answer"));
    expect(await removeSendingDomain(mine.id, () => resend.provider)).toBe(true);
    expect(await senderOf(mine)).toBeNull();
    expect(console.error).toHaveBeenLastCalledWith(leftBehind, providerId);

    resend.provider.remove.mockResolvedValueOnce(false);
    await forgetAtProvider("dom_refused", () => resend.provider);
    expect(console.error).toHaveBeenLastCalledWith(leftBehind, "dom_refused");

    // With no key at all, as on a laptop: here the SDK throws.
    await forgetAtProvider("dom_no_key");
    expect(console.error).toHaveBeenLastCalledWith(leftBehind, "dom_no_key");
  });

  const made = (ws: { id: number }, daysAgo: number) =>
    db
      .update(sendingDomains)
      .set({ createdAt: new Date(Date.now() - daysAgo * 86_400_000) })
      .where(eq(sendingDomains.workspaceId, ws.id));
  const drop = () => dropAbandonedDomains(() => resend.provider);

  it("happens to one nobody finished in thirty days, and not to one that has worked", async () => {
    await add(mine, shop());
    const old = await working(theirs);
    const { providerId } = (await rowOf(mine))!;

    await made(mine, 29);
    await made(theirs, 400);
    await drop();
    expect(await rowOf(mine)).not.toBeNull();

    await made(mine, 31);
    // Broken now, but it did work, and its owner may well mend it.
    resend.says(old, "failed");
    await refreshSendingDomains("all", () => resend.provider);
    expect(await drop()).toBeGreaterThanOrEqual(1);
    expect(await rowOf(mine)).toBeNull();
    expect(resend.provider.remove).toHaveBeenCalledWith(providerId);
    expect(await rowOf(theirs)).toMatchObject({ domain: old, status: "failed" });
    expect(resend.provider.remove).not.toHaveBeenCalledWith((await rowOf(theirs))!.providerId);
  });

  it("is tried again the next day when Resend would not do it", async () => {
    await working(mine);
    resend.provider.remove.mockResolvedValueOnce(false);
    await removeSendingDomain(mine.id, () => resend.provider);
    expect(resend.account.size).toBe(1);
    await drop();
    expect(resend.account.size).toBe(0);
  });

  it("never touches one that was not added from here, whatever it is called", async () => {
    const domain = await working(mine);
    await removeSendingDomain(mine.id, () => resend.provider);
    const createdAt = new Date();
    resend.account.set("dom_postbox", { name: "postbox.help", status: "verified", found: true, createdAt });
    // The same shop's, added by something else with the same key.
    resend.account.set("dom_elsewhere", { name: domain, status: "verified", found: true, createdAt });
    await drop();
    expect([...resend.account.keys()]).toEqual(["dom_postbox", "dom_elsewhere"]);
  });

  it("happens within the day to one that never reached Resend", async () => {
    await db.insert(sendingDomains).values({ workspaceId: mine.id, domain: shop(), localPart: "hello" });
    await drop();
    expect(await rowOf(mine), "it may still be being added").not.toBeNull();
    await made(mine, 0.1);
    await drop();
    expect(await rowOf(mine)).toBeNull();
  });
});

describe("the rest of the workspace", () => {
  it("being deleted gives back the id to remove at Resend, and only its own", async () => {
    const closing = await throwawayWorkspace("own-domain-closing");
    const plain = await throwawayWorkspace("own-domain-plain");
    try {
      await working(mine);
      const domain = shop();
      await add(closing, domain);
      const { providerId } = (await rowOf(closing))!;
      expect(providerId).toEqual(expect.stringMatching(/^dom_/));
      expect(await deleteWorkspace(closing.id)).toEqual({
        id: closing.id,
        name: closing.name,
        sendingDomainId: providerId,
      });
      expect(await rowOf(closing)).toBeNull();
      expect(await rowOf(mine)).not.toBeNull();
      expect(await deleteWorkspace(plain.id)).toMatchObject({ id: plain.id, sendingDomainId: null });
    } finally {
      await forgetOwners(closing.id);
      await closing.remove();
      await plain.remove();
    }
  });

  it("being exported includes the address in use, and not another workspace's", async () => {
    const domain = await working(mine);
    expect((await exportWorkspaceData(mine.id))!.workspace.senderEmail).toBe(`hello@${domain}`);
    const other = await exportWorkspaceData(theirs.id);
    expect(other!.workspace.senderEmail).toBeNull();
    expect(JSON.stringify(other)).not.toContain(domain);
  });
});
