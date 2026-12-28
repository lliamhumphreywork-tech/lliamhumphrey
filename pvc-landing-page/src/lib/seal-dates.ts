// South African calendar dates (used by the seal step, Paystack payments and the revenue card).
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

// Add calendar months to a YYYY-MM-DD date, clamping to the end of a shorter month
// (31 Jan + 1 month = 28 Feb, or 29 Feb in a leap year).
export function addMonths(iso: string, months: number): string {
  const [y, m, d] = iso.split('-').map(Number);
  const first = new Date(Date.UTC(y, m - 1 + months, 1));
  const lastDay = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0)).getUTCDate();
  first.setUTCDate(Math.min(d, lastDay));
  return first.toISOString().slice(0, 10);
}

// Whole days from one YYYY-MM-DD date to another (positive = the second is later).
export function daysBetweenDates(from: string, to: string): number {
  const t = (s: string) => { const [y, m, d] = s.split('-').map(Number); return Date.UTC(y, m - 1, d); };
  return Math.round((t(to) - t(from)) / 86400000);
}
