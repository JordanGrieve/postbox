/**
 * The workspace's own words, as they are stored: PATCH /api/workspace and the
 * setup questions both write them. Pure, so a form can read the limits.
 */

export const MAX_WORKSPACE_NAME = 80;
export const MAX_POSTAL_ADDRESS = 500;

/** Null for a blank one: a business needs a name, so nothing is stored. */
export function cleanWorkspaceName(raw: string): string | null {
  return raw.trim().slice(0, MAX_WORKSPACE_NAME) || null;
}

/** Null for a blank one, which clears it and stops newsletters (see the column in db/schema.ts). */
export function cleanPostalAddress(raw: string): string | null {
  return raw.trim().slice(0, MAX_POSTAL_ADDRESS) || null;
}
