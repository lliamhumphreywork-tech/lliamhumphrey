// Member "live map": the check-in timeline for each paying member.
// Pure on purpose (no Notion, no clock): the rules mirror the Member Intelligence formulas
// ("Check-in Map", "Next Check-in Key", "Flag", "Stage") so the map and Notion never disagree.
import { addDays, daysBetweenDates } from './seal-dates';

export interface MapInput {
  plan: string;                 // Monthly | Quarterly | Yearly
  joinedOn: string;             // day 0: the day they paid and joined
  integrationCall: string;      // empty = not onboarded yet
  renewal: string;
  opensOn: string;              // when the sealed 90-day victory opens (falls back to joined + 90)
  checkinsDone: string[];       // Check-ins Done multi-select
  lastCheckin: string;
  lastActivity: string;
  missedCalls: number | null;
}

export type NodeState = 'done' | 'overdue' | 'upcoming';
export interface MapNode {
  kind: 'paid' | 'checkin' | 'victory' | 'prep' | 'renewal' | 'today';
  key: string;                  // the Check-ins Done option, where there is one
  label: string;
  date: string;                 // ISO yyyy-mm-dd
  state: NodeState;
  isNext: boolean;
  daysAway: number;             // negative once the date has passed
}
export interface LiveMap {
  day: number;
  stage: string;
  flags: string[];
  nodes: MapNode[];             // chronological, with a 'today' marker inserted
  nextKey: string;              // "yyyy-mm-dd|label", same shape as Notion's Next Check-in Key
  greenThrough: number;         // index of the last node the green line reaches
}

const d = (s: string) => (s || '').slice(0, 10);

export function buildMap(m: MapInput, today: string): LiveMap | null {
  const j = d(m.joinedOn), plan = m.plan;
  if (!j || !plan) return null;
  const done = new Set(m.checkinsDone || []);
  const monthly = plan === 'Monthly', quarterly = plan === 'Quarterly';
  const renewal = d(m.renewal), lc = d(m.lastCheckin);
  const d90 = d(m.opensOn) || addDays(j, 90);
  const rp = renewal ? addDays(renewal, monthly ? -5 : -15) : '';

  type Raw = { kind: MapNode['kind']; key: string; label: string; date: string; done: boolean };
  const raw: Raw[] = [];
  const add = (kind: Raw['kind'], key: string, label: string, date: string, isDone: boolean) => raw.push({ kind, key, label, date, done: isDone });

  add('checkin', 'Day 7 integration', 'Day 7: integration call', addDays(j, 7), done.has('Day 7 integration'));
  add('checkin', 'Day 14 two intros', 'Day 14: 2 intros, one a real conversation', addDays(j, 14), done.has('Day 14 two intros'));
  if (monthly) add('checkin', 'Day 21 first-month note', 'Day 21-25: first-month note + quarterly offer', addDays(j, 21), done.has('Day 21 first-month note'));
  add('checkin', 'Day 30 intro + Ipele check', 'Day 30: monthly intro + Ipele check', addDays(j, 30), done.has('Day 30 intro + Ipele check'));
  if (!monthly) add('checkin', 'Day 45 midpoint', 'Day 45: midpoint check + event invite', addDays(j, 45), done.has('Day 45 midpoint'));
  if (quarterly) add('checkin', 'Day 75 renewal talk', 'Day 75: renewal talk + next seal', addDays(j, 75), done.has('Day 75 renewal talk'));
  add('victory', 'Day 90 victory opened', 'Day 90: sealed victory opened 1:1', d90, done.has('Day 90 victory opened'));
  // The pre-renewal recap only shows when there is room for it between joining and renewing
  if (renewal && !(daysBetweenDates(j, rp) <= (monthly ? 30 : 80))) {
    add('prep', 'Before renewal', 'Before renewal: recap note + renewal talk', rp, !!lc && daysBetweenDates(rp, lc) >= 0);
  }

  // Next check-in = earliest not-done item, same ordering as Notion's key ("date|label", sorted as text)
  const next = raw.filter(r => !r.done).map(r => `${r.date}|${r.label}`).sort()[0] || '';
  const nextDate = next ? next.split('|')[0] : '';
  const nextLabel = next ? next.slice(next.indexOf('|') + 1) : '';

  const nodes: MapNode[] = [];
  nodes.push({ kind: 'paid', key: '', label: 'Paid and joined', date: j, state: 'done', isNext: false, daysAway: daysBetweenDates(today, j) });
  const items = raw.map(r => ({
    kind: r.kind, key: r.key, label: r.label, date: r.date,
    state: (r.done ? 'done' : r.date < today ? 'overdue' : 'upcoming') as NodeState,
    isNext: !r.done && r.date === nextDate && r.label === nextLabel,
    daysAway: daysBetweenDates(today, r.date),
  } as MapNode));
  if (renewal) items.push({ kind: 'renewal', key: '', label: `Renews (${plan})`, date: renewal, state: renewal < today ? 'overdue' : 'upcoming', isNext: false, daysAway: daysBetweenDates(today, renewal) });
  items.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  nodes.push(...items);

  // Today marker sits before the first node dated today or later
  let at = nodes.findIndex((n, i) => i > 0 && n.date >= today);
  if (at === -1) at = nodes.length;
  nodes.splice(at, 0, { kind: 'today', key: '', label: 'Today', date: today, state: 'done', isNext: false, daysAway: 0 });

  // Green line: from the paid node down to the next check-in. Nothing left to do = green to the end.
  const nextIdx = nodes.findIndex(n => n.isNext);
  const greenThrough = nextIdx === -1 ? nodes.length - 1 : nextIdx;

  const day = daysBetweenDates(j, today);
  const stage = !d(m.integrationCall) ? 'Not onboarded yet' : day <= 90 ? 'First 90 days' : 'Ongoing';

  // Same four flags as the Notion "Flag" formula
  const flags: string[] = [];
  if (!d(m.integrationCall)) flags.push('Not onboarded');
  if ((m.missedCalls ?? 0) >= 2) flags.push('2 missed calls');
  const la = d(m.lastActivity);
  if (!la) flags.push('No activity logged');
  else { const q = daysBetweenDates(la, today); if (q >= 10) flags.push(`Quiet ${q} days`); }
  if (nextDate && nextDate < today) flags.push('Check-in overdue');

  return { day, stage, flags, nodes, nextKey: next, greenThrough };
}
