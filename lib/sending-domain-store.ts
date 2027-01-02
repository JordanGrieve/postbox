import "server-only";
import { and, desc, eq, isNotNull, isNull, ne, or, sql, type SQL } from "drizzle-orm";
import { db } from "@/db";
import {
  sendingDomainOwners,
  sendingDomains,
  type DnsRecord,
  type SendingDomain,
  type SendingDomainStatus,
} from "@/db/schema";
import { dkimIsLive } from "./dkim-live";
import { resendDomains, type DomainProvider, type ProviderDomain } from "./resend-domains";
import {
  ABANDONED_AFTER_DAYS,
  FORGOTTEN_AFTER_DAYS,
  KEPT_UNFINISHED,
  addedFromHere,
  addressIn,
  domainStatus,
  statusFromProvider,
  type SenderAddress,
  type SendingDomainView,
} from "./sending-domain";

/**
 * The database half of a workspace sending from its own address, and the only
 * writer of sending_domains and of workspaces.sender_email. The rules are in
 * lib/sending-domain.ts.
 *
 * ── THE TWO ARE WRITTEN TOGETHER ──
 * A send reads sender_email and nothing else, so every statement that changes a
 * domain's status sets or clears the address in the same breath. neon-http has
 * no transactions, and an address left behind by a domain that stopped working
 * is an email refused.
 *
 * ── NOTHING HERE ASKS RESEND ONCE PER WORKSPACE ON A SCHEDULE ──
 * It lists a hundred domains in one call, so looking at everybody's costs the
 * same for three shops as for a hundred. Only one that changed, or that the
 * list does not settle, is fetched.
 */

function view(row: SendingDomain): SendingDomainView {
  return {
    address: `${row.localPart}@${row.domain}`,
    domain: row.domain,
    status: row.status,
    records: row.records,
    dnsProvider: row.dnsProvider,
    workedBefore: row.verifiedAt !== null,
  };
}

async function rowFor(workspaceId: number): Promise<SendingDomain | null> {
  const [row] = await db
    .select()
    .from(sendingDomains)
    .where(eq(sendingDomains.workspaceId, workspaceId))
    .limit(1);
  return row ?? null;
}

export async function getSendingDomain(workspaceId: number): Promise<SendingDomainView | null> {
  const row = await rowFor(workspaceId);
  return row && view(row);
}

// ── Adding one ───────────────────────────────────────────────────

export type SetSenderResult =
  | { ok: true; domain: SendingDomainView }
  /**
   * has_another: this workspace has a different domain, to be removed first.
   * taken: somebody else has it, or was given it first. full: the Resend plan
   * has no room for another.
   */
  | { ok: false; reason: "has_another" | "taken" | "invalid" | "full" | "unavailable" };

/**
 * Use this address, as soon as its domain is ready. Takes what
 * parseSenderAddress accepted.
 *
 * Our row goes in first, because the two unique columns are what decide who
 * gets a domain when two ask at once. If it cannot be theirs after all, it
 * comes out. A request that died in between leaves a row with no provider id,
 * which the next try clears. Two minutes is longer than the route may run.
 *
 * ── NOBODY GETS A DOMAIN ON SOMEBODY ELSE'S DNS ──
 * The reason is above sending_domain_owners in db/schema.ts. A domain whose
 * records another workspace was given is refused by the claim itself. One that
 * nobody here was given, but is set up all the same, is refused by asking DNS.
 * An operator is refused like anybody else, so that none of them gives a domain
 * away without noticing. DEPLOYMENT.md says how to do it on purpose.
 */
export async function setSenderAddress(
  workspaceId: number,
  { localPart, domain }: SenderAddress,
  {
    provider = resendDomains(),
    keyIsLive = dkimIsLive,
  }: { provider?: DomainProvider; keyIsLive?: typeof dkimIsLive } = {},
): Promise<SetSenderResult> {
  await db.execute(sql`
    DELETE FROM sending_domains
    WHERE workspace_id = ${workspaceId} AND provider_id IS NULL
      AND created_at < now() - interval '2 minutes'
  `);
  // The note goes in with the claim, before Resend is asked, so that an answer
  // that never comes still leaves word that the domain may be there. asked_at
  // keeps the time of an earlier try that never heard, because that may be the
  // one that got through. given_at is this try's own, and how it knows the note
  // is still about it.
  const claimed = await db.execute(sql`
    WITH claimed AS (
      INSERT INTO sending_domains (workspace_id, domain, local_part)
      SELECT id, ${domain}, ${localPart} FROM workspaces WHERE id = ${workspaceId}
        AND NOT EXISTS (
          SELECT 1 FROM sending_domain_owners WHERE domain = ${domain} AND workspace_id <> ${workspaceId}
        )
      ON CONFLICT DO NOTHING
      RETURNING id, domain, workspace_id
    ),
    asked AS (
      INSERT INTO sending_domain_owners AS o (domain, workspace_id, asked_at)
      SELECT domain, workspace_id, now() FROM claimed
      ON CONFLICT (domain) DO UPDATE
      SET asked_at = coalesce(o.asked_at, excluded.asked_at), given_at = now()
      WHERE o.workspace_id = excluded.workspace_id
      RETURNING provider_id, asked_at, given_at, provider_id IS NOT NULL OR proven_at IS NOT NULL AS given
    )
    SELECT claimed.id, asked.provider_id, asked.asked_at, asked.given_at, asked.given
    FROM claimed LEFT JOIN asked ON true
  `);
  const row = claimed.rows[0] as
    | {
        id: number;
        provider_id: string | null;
        asked_at: string | null;
        given_at: string | null;
        given: boolean | null;
      }
    | undefined;
  if (!row) {
    const mine = await rowFor(workspaceId);
    if (!mine) return { ok: false, reason: "taken" };
    if (mine.domain !== domain) return { ok: false, reason: "has_another" };
    // Another request is adding it this moment, so there are no records yet.
    if (mine.providerId === null) return { ok: false, reason: "unavailable" };
    return changeLocalPart(workspaceId, domain, localPart);
  }
  // By its own id. It may be removed while Resend is answering, and the domain
  // claimed again by somebody else.
  const claim = and(eq(sendingDomains.id, row.id), eq(sendingDomains.workspaceId, workspaceId));
  // Somebody else's note went in at the same moment as our row.
  if (row.asked_at === null) {
    await db.delete(sendingDomains).where(claim);
    return { ok: false, reason: "taken" };
  }
  await forgetAllButTheLastFew(workspaceId, domain, () => provider);

  let added = await addAtProvider(
    provider,
    { domain, providerId: row.provider_id, askedAt: new Date(row.asked_at) },
    async () => (await db.select({ id: sendingDomains.id }).from(sendingDomains).where(claim)).length > 0,
  );
  let nothingThere = !added.ok && added.reason !== "unavailable";
  // Before Resend's id is saved, because from then on the hourly job can start
  // using it.
  if (added.ok && !row.given) {
    const reason = await setUpAlready(domain, added.domain.records, keyIsLive);
    if (reason) {
      nothingThere = await forgetAtProvider(added.domain.id, () => provider);
      added = { ok: false, reason };
    }
  }
  // Not when a later try of theirs has asked since. It may have been told
  // nothing, and the note is how the next one will know.
  const settleThisOne = () => settle({ domain, workspaceId }, sql`given_at = ${row.given_at}`);
  if (!added.ok) {
    if (nothingThere) await settleThisOne();
    await db.delete(sendingDomains).where(claim);
    return added;
  }

  // The records are about to be shown, so this is also where it becomes theirs.
  const { id, records } = added.domain;
  const saved = await db
    .execute(sql`
      WITH saved AS (
        UPDATE sending_domains SET provider_id = ${id}, records = ${JSON.stringify(records)}::jsonb
        WHERE id = ${row.id} AND workspace_id = ${workspaceId}
        RETURNING domain, workspace_id, provider_id
      ),
      given AS (
        INSERT INTO sending_domain_owners (domain, workspace_id, provider_id)
        SELECT domain, workspace_id, provider_id FROM saved
        ON CONFLICT (domain) DO UPDATE
        SET given_at = now(), provider_id = excluded.provider_id, asked_at = NULL
        WHERE sending_domain_owners.workspace_id = excluded.workspace_id
      )
      SELECT domain FROM saved
    `)
    .catch((err: unknown) => {
      console.error("[sending-domain] could not save a new domain:", err);
      return null;
    });
  // It may have been saved all the same, so it is not taken back out of Resend.
  // If it was not, the next try or the daily job will.
  if (!saved) return { ok: false, reason: "unavailable" };
  if (saved.rows.length === 0) {
    // Removed while Resend was answering. Leave nothing there.
    if (await forgetAtProvider(id, () => provider)) await settleThisOne();
    return { ok: false, reason: "unavailable" };
  }

  // Neither of these is worth losing the domain over: the records can be copied
  // by hand, and the hourly look starts a check that did not start here.
  const [link] = await Promise.all([
    provider.connectLink(id).catch(() => null),
    provider.verify(id).catch((err: unknown) => {
      console.warn("[sending-domain] first check not started:", err);
    }),
  ]);
  const dnsProvider = link?.provider ?? null;
  if (dnsProvider) await db.update(sendingDomains).set({ dnsProvider }).where(claim);
  return {
    ok: true,
    domain: {
      address: `${localPart}@${domain}`,
      domain,
      status: "pending",
      records,
      dnsProvider,
      workedBefore: false,
    },
  };
}

type Added =
  | { ok: true; domain: ProviderDomain }
  | { ok: false; reason: "taken" | "invalid" | "full" | "unavailable" };

/**
 * Add it at Resend. An answer that never came, or a removal that failed, leaves
 * a domain in our account with no row here, and it would be refused to
 * everybody from then on, its owner included. So one that was added from here is
 * cleared out of the way first.
 *
 * ── CLEARED OUT, AND NEVER TAKEN OVER ──
 * Resend gives it the same key again, so the owner has nothing to do twice. And
 * an id then belongs to one try. A slow one that gives up, or a removal that is
 * late, cannot take away the domain that a later try has just added.
 *
 * `stillOurTurn` is asked once the list is in, for the same reason. A later try
 * can only begin when this one's row has gone, so while it is there, nothing on
 * the list is theirs.
 */
async function addAtProvider(
  provider: DomainProvider,
  note: { domain: string; providerId: string | null; askedAt: Date },
  stillOurTurn: () => Promise<boolean>,
): Promise<Added> {
  try {
    let created = await provider.create(note.domain);
    if (!created.ok && created.reason === "registered") {
      const there = (await provider.list()).find((d) => d.name === note.domain);
      if (there) {
        if (!addedFromHere(note, there)) return { ok: false, reason: "taken" };
        const cleared = (await stillOurTurn()) && (await provider.remove(there.id));
        if (!cleared) return { ok: false, reason: "unavailable" };
      }
      // Not in the list, it has just gone, or is in somebody else's account.
      created = await provider.create(note.domain);
    }
    if (created.ok) return created;
    return { ok: false, reason: created.reason === "registered" ? "taken" : created.reason };
  } catch (err) {
    console.error("[sending-domain] no answer adding a domain, which may be at Resend all the same:", err);
    return { ok: false, reason: "unavailable" };
  }
}

/** Why a domain nobody here was given cannot be added, if it cannot: its key is
 *  in DNS, so somebody has set it up, or DNS will not say. */
async function setUpAlready(
  domain: string,
  records: DnsRecord[],
  keyIsLive: typeof dkimIsLive,
): Promise<"taken" | "unavailable" | null> {
  try {
    return (await keyIsLive(domain, records)) ? "taken" : null;
  } catch (err) {
    console.error("[sending-domain] could not tell whose domain it is:", err);
    return "unavailable";
  }
}

/**
 * There is nothing of theirs at Resend that we do not have the id of, so the note
 * has nothing more to wait for. One that says no more than that they asked goes
 * altogether: they have no more claim to the domain than anybody else.
 */
async function settle(note: { domain: string; workspaceId: number }, when: SQL): Promise<void> {
  await db.execute(sql`
    WITH only_asked AS (
      DELETE FROM sending_domain_owners
      WHERE domain = ${note.domain} AND workspace_id = ${note.workspaceId}
        AND provider_id IS NULL AND proven_at IS NULL AND ${when}
    )
    UPDATE sending_domain_owners SET asked_at = NULL
    WHERE domain = ${note.domain} AND workspace_id = ${note.workspaceId}
      AND (provider_id IS NOT NULL OR proven_at IS NOT NULL) AND ${when}
  `);
}

/**
 * A domain that never worked is kept from everybody else for a while
 * (FORGOTTEN_AFTER_DAYS). Without this, somebody could add and remove one
 * shop's after another and keep them all from their owners.
 *
 * The note is also all there is to find a domain by, if it is still at Resend.
 * So one we are waiting to hear about is not let go of, nor one that Resend will
 * not remove. It is nearly always gone from there already.
 */
async function forgetAllButTheLastFew(
  workspaceId: number,
  adding: string,
  provider: () => DomainProvider,
): Promise<void> {
  const unfinished = and(
    eq(sendingDomainOwners.workspaceId, workspaceId),
    isNull(sendingDomainOwners.provenAt),
    isNull(sendingDomainOwners.askedAt),
  );
  const older = await db
    .select({ domain: sendingDomainOwners.domain, id: sendingDomainOwners.providerId })
    .from(sendingDomainOwners)
    .where(and(unfinished, ne(sendingDomainOwners.domain, adding)))
    .orderBy(desc(sendingDomainOwners.givenAt))
    .offset(KEPT_UNFINISHED - 1);
  for (const { domain, id } of older) {
    if (id !== null && !(await forgetAtProvider(id, provider))) continue;
    await db.delete(sendingDomainOwners).where(and(unfinished, eq(sendingDomainOwners.domain, domain)));
  }
}

/** A different name at the same domain, which needs nothing from DNS. */
async function changeLocalPart(
  workspaceId: number,
  domain: string,
  localPart: string,
): Promise<SetSenderResult> {
  await db.execute(sql`
    WITH renamed AS (
      UPDATE sending_domains SET local_part = ${localPart}
      WHERE workspace_id = ${workspaceId} AND domain = ${domain}
      RETURNING workspace_id, domain, local_part, status
    )
    UPDATE workspaces w
    SET sender_email = CASE WHEN r.status = 'verified' THEN r.local_part || '@' || r.domain END
    FROM renamed r WHERE w.id = r.workspace_id
  `);
  const row = await rowFor(workspaceId);
  return row ? { ok: true, domain: view(row) } : { ok: false, reason: "unavailable" };
}

/** Resend's page that adds the records for the owner, fresh each time. */
export async function dnsSetupLink(
  workspaceId: number,
  provider: DomainProvider = resendDomains(),
): Promise<string | null> {
  const row = await rowFor(workspaceId);
  if (!row?.providerId) return null;
  return (await provider.connectLink(row.providerId))?.url ?? null;
}

// ── Keeping up with it ───────────────────────────────────────────

type Seen = { providerId: string; status: SendingDomainStatus | null; records: DnsRecord[] | null };

/**
 * Write down what Resend says, start or stop using each address to match, and
 * note which domains have been shown to be theirs. A null is no news, and leaves
 * what is there.
 *
 * It never changes whose a domain is, so one that is being handed over is not
 * claimed back by the workspace still using it.
 *
 * sender_email is written even when it looks right already. Skipped, one that
 * retireSender was clearing at that moment would stay cleared, on a domain this
 * marks as verified.
 */
async function apply(seen: Seen[]): Promise<void> {
  if (seen.length === 0) return;
  const rows = seen.map((s) => ({ provider_id: s.providerId, status: s.status, records: s.records }));
  await db.execute(sql`
    WITH seen AS (
      SELECT * FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb)
        AS s(provider_id text, status text, records jsonb)
    ),
    checked AS (
      UPDATE sending_domains d
      SET status = coalesce(seen.status, d.status),
          records = coalesce(seen.records, d.records),
          verified_at = CASE WHEN seen.status = 'verified' THEN coalesce(d.verified_at, now()) ELSE d.verified_at END,
          last_checked_at = now()
      FROM seen WHERE d.provider_id = seen.provider_id
      RETURNING d.workspace_id, d.domain, d.status,
        CASE WHEN d.status = 'verified' THEN d.local_part || '@' || d.domain END AS address
    ),
    proven AS (
      UPDATE sending_domain_owners o SET proven_at = now()
      FROM checked c WHERE o.domain = c.domain AND o.workspace_id = c.workspace_id
        AND c.status = 'verified' AND o.proven_at IS NULL
    )
    UPDATE workspaces w SET sender_email = c.address
    FROM checked c WHERE w.id = c.workspace_id
  `);
}

/** One Resend no longer has keeps no records, because adding them again would
 *  not bring it back. */
const seenAs = (providerId: string, domain: ProviderDomain | null): Seen =>
  domain
    ? { providerId, status: domainStatus(domain), records: domain.records }
    : { providerId, status: "failed", records: [] };

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Resend looks for the records after it has answered, so ask more than once. */
const LOOKS = 3;
const LOOK_EVERY_MS = 1_500;

/**
 * "Check now". Null when there is nothing to check. Throws when Resend does not
 * answer, and then nothing has changed.
 */
export async function checkSendingDomain(
  workspaceId: number,
  provider: DomainProvider = resendDomains(),
  pause: (ms: number) => Promise<void> = wait,
): Promise<SendingDomainView | null> {
  const row = await rowFor(workspaceId);
  if (!row?.providerId) return null;
  const settled = (d: ProviderDomain | null) => d === null || domainStatus(d) === "verified";
  let domain = await provider.get(row.providerId);
  if (!settled(domain)) {
    // Not asked of one that works: Resend does not say that it goes on sending
    // while it looks again.
    await provider.verify(row.providerId);
    for (let look = 0; look < LOOKS && !settled(domain); look++) {
      await pause(LOOK_EVERY_MS);
      domain = await provider.get(row.providerId);
    }
  }
  await apply([seenAs(row.providerId, domain)]);
  return getSendingDomain(workspaceId);
}

export type RefreshResult = { checked: number; changed: number };

/**
 * Stopped by retireSender, which did not look at the records. Until somebody
 * does, the screen goes on saying that each of them is there.
 */
const notLookedAt = (d: SendingDomain) =>
  d.status === "failed" && d.records.length > 0 && d.records.every((r) => r.found);

/** How many are looked at together. Resend takes ten requests a second from us,
 *  customers' replies included, and one that never answers holds up only the
 *  others waiting behind it. */
const TOGETHER = 2;

/**
 * See how everybody's are getting on. "pending" is for the hourly job, so a
 * shop that added its records and closed the page starts sending from its own
 * address by itself. "all" is for the daily one, which is also what notices a
 * domain that stopped working, or started again.
 *
 * Each is written down as soon as it is known. Neither job waits for ever, and
 * what one slow answer leaves undone must not be everybody's.
 */
export async function refreshSendingDomains(
  which: "pending" | "all",
  provider: () => DomainProvider = resendDomains,
): Promise<RefreshResult> {
  const rows = (await db.select().from(sendingDomains)).filter(
    (d) => d.providerId !== null && (which === "all" || d.status === "pending" || notLookedAt(d)),
  );
  if (rows.length === 0) return { checked: 0, changed: 0 };

  const resend = provider();
  const listed = new Map((await resend.list()).map((d) => [d.id, d.status]));
  const same: Seen[] = [];
  const closer: { row: SendingDomain; providerId: string; read: boolean; again: boolean }[] = [];
  for (const row of rows) {
    const providerId = row.providerId!;
    const said = listed.get(providerId);
    const status = said === undefined ? "failed" : statusFromProvider(said);
    // The list has no records in it, and with some of Resend's words one is
    // missing. It may be the one that matters.
    const unclear = said === "partially_verified" || status === null || notLookedAt(row);
    const stillShown = said === undefined && row.records.length > 0;
    const read = unclear || stillShown || (status !== null && status !== row.status);
    // The look that adding it asks for never began. Or Resend gave up, as it
    // does after three days, and the records may have been added since.
    const again = said === "not_started" || (which === "all" && said === "failed");
    if (!read) same.push({ providerId, status: null, records: null });
    if (read || again) closer.push({ row, providerId, read, again });
  }
  await apply(same);

  let changed = 0;
  async function lookCloser({ row, providerId, read, again }: (typeof closer)[number]) {
    if (read) {
      try {
        const news = seenAs(providerId, await resend.get(providerId));
        await apply([news]);
        if (news.status !== null && news.status !== row.status) {
          changed++;
          if (row.status === "verified") {
            console.error("[sending-domain] workspace %d's own domain has stopped working", row.workspaceId);
          }
        }
      } catch (err) {
        console.error("[sending-domain] could not look closer at a domain:", err);
      }
    }
    // Last, because from here on Resend calls it pending again.
    if (again) {
      await resend.verify(providerId).catch((err: unknown) => {
        console.warn("[sending-domain] check not started:", err);
      });
    }
  }
  const workThrough = async () => {
    for (let next = closer.shift(); next; next = closer.shift()) await lookCloser(next);
  };
  await Promise.all(Array.from({ length: TOGETHER }, workThrough));
  return { checked: rows.length, changed };
}

/**
 * Resend has just refused an email from this address: stop using it, until a
 * check says it works again. Never throws, because it runs in the middle of a
 * send that still has to go out from ours.
 */
export async function retireSender(from: string): Promise<void> {
  try {
    // The domain first and then the workspace, as every statement here takes
    // them. In the other order, this and the hourly look could each wait for
    // the other.
    const res = await db.execute(sql`
      WITH retired AS (
        UPDATE sending_domains d SET status = 'failed', last_checked_at = now()
        FROM workspaces w
        WHERE w.id = d.workspace_id AND w.sender_email = ${addressIn(from)}
        RETURNING d.workspace_id
      )
      UPDATE workspaces w SET sender_email = NULL
      FROM retired WHERE w.id = retired.workspace_id
      RETURNING w.id
    `);
    for (const row of res.rows) {
      console.error(
        "[sending-domain] Resend refused workspace %d's own address; sending from Postbox's until it works",
        row.id,
      );
    }
  } catch (err) {
    console.error("[sending-domain] could not stop using a refused address:", err);
  }
}

// ── Letting go of one ────────────────────────────────────────────

/** Go back to Postbox's address. False when there was nothing to remove. */
export async function removeSendingDomain(
  workspaceId: number,
  provider: () => DomainProvider = resendDomains,
): Promise<boolean> {
  const res = await db.execute(sql`
    WITH gone AS (
      DELETE FROM sending_domains WHERE workspace_id = ${workspaceId}
      RETURNING workspace_id, provider_id
    ),
    cleared AS (
      UPDATE workspaces w SET sender_email = NULL
      FROM gone WHERE w.id = gone.workspace_id
    )
    SELECT provider_id FROM gone
  `);
  if (res.rows.length === 0) return false;
  const id = res.rows[0]!.provider_id;
  if (typeof id === "string") await forgetAtProvider(id, provider);
  return true;
}

/**
 * Take a domain out of the Resend account. It must not stay there verified: a
 * domain we no longer have a row for is one nobody is watching. True when it has
 * gone. Never throws, because our own half is already done when this runs.
 */
export async function forgetAtProvider(
  providerId: string,
  provider: () => DomainProvider = resendDomains,
): Promise<boolean> {
  try {
    if (await provider().remove(providerId)) return true;
  } catch (err) {
    console.warn("[sending-domain] could not ask Resend to remove a domain:", err);
  }
  console.error("[sending-domain] domain %s is still at Resend; remove it there if it has not gone tomorrow", providerId);
  return false;
}

/**
 * Give back the places of domains nobody finished setting up, and of any that
 * should have gone from Resend already and did not. Gives how many were dropped.
 * What counts as ours to remove there is addedFromHere, in lib/sending-domain.ts.
 */
export async function dropAbandonedDomains(
  provider: () => DomainProvider = resendDomains,
): Promise<number> {
  const { rows } = await db.execute(sql`
    DELETE FROM sending_domains
    WHERE (verified_at IS NULL AND created_at < now() - make_interval(days => ${ABANDONED_AFTER_DAYS}))
       OR (provider_id IS NULL AND created_at < now() - interval '1 hour')
    RETURNING id
  `);
  await db.execute(sql`
    DELETE FROM sending_domain_owners o
    WHERE proven_at IS NULL AND given_at < now() - make_interval(days => ${FORGOTTEN_AFTER_DAYS})
      AND NOT EXISTS (SELECT 1 FROM sending_domains d WHERE d.domain = o.domain)
  `);

  // Both tables in one statement, because the two are written in one.
  const notInUse = () =>
    db
      .select({
        domain: sendingDomainOwners.domain,
        workspaceId: sendingDomainOwners.workspaceId,
        providerId: sendingDomainOwners.providerId,
        askedAt: sendingDomainOwners.askedAt,
      })
      .from(sendingDomainOwners)
      .leftJoin(sendingDomains, eq(sendingDomains.domain, sendingDomainOwners.domain))
      .where(
        and(
          or(isNotNull(sendingDomainOwners.providerId), isNotNull(sendingDomainOwners.askedAt)),
          isNull(sendingDomains.id),
        ),
      );
  if ((await notInUse()).length === 0) return rows.length;
  // Looked up again once the list is in. Somebody may be adding theirs at this
  // moment, and one that is on the list and still has no row here is not it.
  const there = await provider().list();
  for (const note of await notInUse()) {
    const left = there.find((d) => addedFromHere(note, d));
    if (left && !(await forgetAtProvider(left.id, provider))) continue;
    // Not one asked for since, or just before. Resend may be adding it yet.
    if (note.askedAt) await settle(note, sql`given_at < now() - interval '1 hour'`);
  }
  return rows.length;
}
