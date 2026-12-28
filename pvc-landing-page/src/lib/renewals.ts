// Renewal watch. Pure on purpose, so the rules can be tested without Notion.
// Rule: use the CRM "Renewal" date when it is set. Otherwise take the member's last membership payment
// and add the plan length (monthly = 1 month, quarterly = 3 months). If the plan can't be read, skip the
// member rather than guess.
import { addMonths, daysBetweenDates } from './seal-dates';

export interface RenewalMember {
  name: string; email: string; tier: string;
  crmRenewal: string;      // CRM "Renewal" date, YYYY-MM-DD or ''
  crmPaymentDate: string;  // CRM "Payment Date", YYYY-MM-DD or ''
  rate: string;            // Member Intelligence "Rate" text, e.g. "Monthly R2k (new pricing)"
}
export interface FinanceEntry { email: string; date: string; item: string; category: string }
export interface Renewal { name: string; tier: string; renewal: string; daysLeft: number; basis: 'crm' | 'last payment' }

export function planMonths(text: string): number | null {
  const t = String(text || '').toLowerCase();
  if (t.includes('quarterly')) return 3;
  if (t.includes('monthly') || t.includes('/month') || t.includes('/m ')) return 1;
  return null;
}

export function computeRenewals(members: RenewalMember[], finance: FinanceEntry[], today: string, windowDays = 30): Renewal[] {
  const out: Renewal[] = [];
  for (const m of members) {
    let renewal = m.crmRenewal || '';
    let basis: Renewal['basis'] = 'crm';
    if (!renewal) {
      const mail = m.email.trim().toLowerCase();
      const mine = finance.filter(f => mail && f.email.trim().toLowerCase() === mail && f.date)
        .sort((a, b) => b.date.localeCompare(a.date));
      // plan: the most recent payment that names one, else the member's rate text
      const named = mine.find(f => planMonths(f.item) !== null);
      const months = named ? planMonths(named.item) : planMonths(m.rate);
      const last = (named ?? mine.find(f => f.category === 'Membership'))?.date || m.crmPaymentDate;
      if (!months || !last) continue;
      renewal = addMonths(last, months);
      basis = 'last payment';
    }
    const daysLeft = daysBetweenDates(today, renewal);
    if (daysLeft >= 0 && daysLeft <= windowDays) out.push({ name: m.name, tier: m.tier, renewal, daysLeft, basis });
  }
  return out.sort((a, b) => a.daysLeft - b.daysLeft);
}
