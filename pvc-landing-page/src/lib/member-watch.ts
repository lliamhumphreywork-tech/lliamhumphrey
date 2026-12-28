// Home-page member watch lists. Pure on purpose, so the rules can be tested without Notion.
import { daysBetweenDates } from './seal-dates';

// ---- At risk: paying, trial or overdue members with no check-in for 60+ days (unless we are waiting on their reply) ----
export interface AtRiskInput {
  name: string; tier: string; paymentStatus: string; lastCheckIn: string; created: string;
  waitingOnReply?: boolean; waitingUntil?: string; // optional: we've chased them and are waiting to hear back
}
export interface AtRisk { name: string; tier: string; daysSince: number; lastCheckin: string }
export const AT_RISK_STATUSES = ['Paying', 'Trial / new pricing', 'Outstanding'];

export function computeAtRisk(rows: AtRiskInput[], today: string, thresholdDays = 60): AtRisk[] {
  const out: AtRisk[] = [];
  for (const r of rows) {
    if (!AT_RISK_STATUSES.includes(r.paymentStatus)) continue; // not team/partner, not "not continuing"
    // Waiting on a reply: off the list until the follow-up date passes. With no date they stay off until someone unticks it.
    if (r.waitingOnReply && (!r.waitingUntil || r.waitingUntil.slice(0, 10) >= today)) continue;
    const since = r.lastCheckIn || r.created;                  // never checked in: count from when they joined
    if (!since) continue;
    const daysSince = daysBetweenDates(since.slice(0, 10), today);
    if (daysSince >= thresholdDays) out.push({ name: r.name, tier: r.tier, daysSince, lastCheckin: r.lastCheckIn ? r.lastCheckIn.slice(0, 10) : 'never' });
  }
  return out.sort((a, b) => b.daysSince - a.daysSince);
}

// ---- Payments due: a date and an amount on the member's CRM row (split payments, catch-ups) ----
export interface DueInput { pageId: string; name: string; due: string; amount: number | null }
export interface PaymentDue { pageId: string; name: string; due: string; amount: number | null; daysLeft: number }

// Shows anything overdue, plus anything due within the next windowDays. daysLeft is negative once overdue.
export function computePaymentsDue(rows: DueInput[], today: string, windowDays = 14): PaymentDue[] {
  return rows
    .filter(r => r.due)
    .map(r => ({ ...r, due: r.due.slice(0, 10), daysLeft: daysBetweenDates(today, r.due.slice(0, 10)) }))
    .filter(r => r.daysLeft <= windowDays)
    .sort((a, b) => a.daysLeft - b.daysLeft);
}
