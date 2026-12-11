/**
 * "3 Nov", or "3 Nov 2025" outside this year. Formatted on the server, in
 * UK English, which is every workspace today; a date with no time of day
 * carries no timezone risk worth a client island.
 */
export function formatDay(d: Date): string {
  const sameYear = d.getUTCFullYear() === new Date().getUTCFullYear();
  return d.toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "Europe/London",
  });
}
