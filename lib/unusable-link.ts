import { safeImageUrl } from "@/lib/newsletter";

/**
 * A link typed into a picture or product field that the email cannot carry.
 *
 * Empty is not unusable: it means "none", and every one of these fields is
 * optional. Anything else must pass safeImageUrl, the same whitelist the
 * server applies on save (parseProducts, the hero check in the welcome and
 * campaign routes) and the send path applies again. So a field marked
 * unusable here is exactly one a save would refuse.
 *
 * Moved out of components/newsletter/ProductsHeroEditor.tsx on 5 Dec 2026: a
 * pure rule belongs in lib/, and the welcome form, the editor and the shared
 * LinkInput all ask it.
 */
export function unusableLink(value: string): boolean {
  return Boolean(value.trim()) && !safeImageUrl(value);
}
