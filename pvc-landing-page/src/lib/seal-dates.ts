// Sealed Victory dates. Pure on purpose, so every edge case can be tested with a fixed moment.
// "Today" is always the calendar date in South Africa (SAST, UTC+2, no daylight saving), never the
// server's own timezone and never the member's phone. Dates are plain YYYY-MM-DD strings, so Notion
// stores them with no time and no timezone to drift.
export const SEAL_WEEKS = 12;
const SA_TZ = 'Africa/Johannesburg';

// The South African calendar date for a moment in time.
export function saToday(now: Date = new Date()): string {
  return now.toLocaleDateString('en-CA', { timeZone: SA_TZ }); // en-CA gives YYYY-MM-DD
}

// Add whole days to a YYYY-MM-DD date. Done in UTC on date-only values, so no timezone can shift it.
export function addDays(iso: string, days: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const t = new Date(Date.UTC(y, m - 1, d));
  t.setUTCDate(t.getUTCDate() + days);
  return t.toISOString().slice(0, 10);
}

export function sealDates(now: Date = new Date()): { sealedOn: string; opensOn: string } {
  const sealedOn = saToday(now);
  return { sealedOn, opensOn: addDays(sealedOn, SEAL_WEEKS * 7) };
}
