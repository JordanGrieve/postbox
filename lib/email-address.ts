/**
 * The one "does this look like an email address?" check.
 *
 * Light on purpose: something@something.something, no spaces. It rejects
 * obvious junk and nothing else; deliverability is the provider's question.
 *
 * There were four byte-identical copies of this pattern (lib/newsletter.ts,
 * lib/team.ts, lib/auto-reply-guards.ts and lib/http.ts) until 21 Nov 2026.
 * The first three now import this. lib/http.ts's isValidEmail is the same
 * pattern and still has its own copy; point it here when that file is next
 * edited. tests/email-address.test.ts pins the behaviour, so a lost
 * backslash in this pattern fails a test rather than accepting everything.
 *
 * Pure, no imports: safe in client components and the edge.
 */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** No address is longer (RFC 5321). Asked before the pattern, whose work grows
 *  with the square of the length: 128,000 characters took it ten seconds. */
const EMAIL_MAX = 254;

export function looksLikeEmail(email: string): boolean {
  return email.length <= EMAIL_MAX && EMAIL_PATTERN.test(email);
}
