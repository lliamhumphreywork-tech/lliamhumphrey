export const prerender = false;
import type { APIRoute } from 'astro';
import { notionQuery, getTitle, getText, getSelect } from '../../../lib/notion';
import { postWebhook } from '../../../lib/slack';
import { matchMI, toMIRow } from '../../../lib/mi-match';
import { computeRenewals, type RenewalMember, type FinanceEntry } from '../../../lib/renewals';
import { saToday } from '../../../lib/seal-dates';
import { computeAtRisk, computePaymentsDue, type PaymentDue } from '../../../lib/member-watch';
import { lastBriefDay, setBriefDay } from '../../../lib/brief-state';
import { decidePost, type BriefKind } from '../../../lib/brief-rules';

const NOTION_CRM_DB     = '872bd20eee31468f91bed1cd472e157a';
const NOTION_MEMBERS_DB = import.meta.env.NOTION_MEMBERS_DB_ID ?? 'd7f078c6-fd75-4feb-aba1-6d5d41d5c956';
const SLACK_BRIEF_URL   = import.meta.env.SLACK_OPS_TEAM_URL ?? '';
const ADMIN_KEY         = import.meta.env.ADMIN_KEY ?? '';

const RENEWAL_WINDOW_DAYS   = 30;
const CHECKIN_OVERDUE_DAYS  = 60;
const MEMBERSHIP_DAYS       = 120;
const ACCEPTED_STALE_DAYS   = 5;

function daysBetween(a: Date, b: Date) {
  return Math.floor((b.getTime() - a.getTime()) / 86400000);
}

// 1. New applications this week — all statuses, last 14 days, sorted newest first
async function getNewApplications(today: Date) {
  const cutoff = new Date(today); cutoff.setDate(cutoff.getDate() - 14);
  const pages  = await notionQuery(NOTION_CRM_DB, {
    property: 'Submission Date', date: { on_or_after: cutoff.toISOString().split('T')[0] },
  });
  return pages
    .map((pg: any) => {
      const p = pg.properties;
      return {
        name:      getTitle(p, 'Name'),
        revenue:   getText(p, 'Monthly Revenue') || getSelect(p, 'Revenue Stage'),
        score:     p['Application Score']?.number ?? null,
        status:    getSelect(p, 'Status'),
        submitted: p['Submission Date']?.date?.start ?? '',
        type:      (p['Type']?.multi_select ?? []).map((t: any) => t.name).join(', '),
      };
    })
    .filter((a: any) => a.submitted)
    .sort((a: any, b: any) => b.submitted.localeCompare(a.submitted));
}

// 2. Pending decisions: Accepted status, no payment for 5+ days
async function getPendingDecisions(today: Date) {
  const cutoff = new Date(today); cutoff.setDate(cutoff.getDate() - ACCEPTED_STALE_DAYS);
  const pages  = await notionQuery(NOTION_CRM_DB, {
    and: [
      { property: 'Status', select: { equals: 'Accepted' } },
      { property: 'Submission Date', date: { on_or_before: cutoff.toISOString().split('T')[0] } },
    ],
  });
  return pages.map((pg: any) => {
    const p = pg.properties;
    const submitted = p['Submission Date']?.date?.start ?? '';
    const daysWaiting = submitted ? daysBetween(new Date(submitted), today) : 0;
    return {
      name:        getTitle(p, 'Name'),
      email:       p['Email']?.email ?? '',
      daysWaiting,
      submitted,
    };
  });
}

// 3. Renewal watch. CRM "Renewal" date first; otherwise last membership payment plus the plan length
// (monthly 1 month, quarterly 3 months). Rules live in lib/renewals.ts.
async function getRenewalWatch(_today: Date, windowDays = RENEWAL_WINDOW_DAYS) {
  const FINANCE_DB = import.meta.env.NOTION_FINANCE_DB_ID ?? '';
  const [crm, mi, fin] = await Promise.all([
    // Active members by CRM status. Some real members (e.g. a new monthly payer) have no Member type yet.
    notionQuery(NOTION_CRM_DB, { or: [
      { property: 'Status', select: { equals: 'Membership Activated' } },
      { property: 'Status', select: { equals: 'Member' } },
      { property: 'Status', select: { equals: 'Founding Member' } },
    ] }),
    notionQuery(NOTION_MEMBERS_DB),
    FINANCE_DB ? notionQuery(FINANCE_DB, { property: 'Status', select: { equals: 'Complete' } }) : Promise.resolve([]),
  ]);
  const miRows = mi.map(toMIRow);
  const SKIP_TYPES = ['Former', 'Team or Partner', 'Outstanding']; // overdue or non-paying members have no renewal to chase
  const members: RenewalMember[] = crm.filter((pg: any) => !SKIP_TYPES.includes(pg.properties?.['Member type']?.select?.name ?? '')).map((pg: any) => {
    const p = pg.properties;
    const name = getTitle(p, 'Name');
    const email = p['Email']?.email ?? '';
    const { row } = matchMI(miRows, [pg.id], name, email);
    const miPage = row ? mi.find((x: any) => x.id === row.id) : null;
    return {
      name, email,
      tier: miPage ? getSelect(miPage.properties, 'Tier') : '',
      crmRenewal: p['Renewal']?.date?.start?.slice(0, 10) ?? '',
      crmPaymentDate: p['Payment Date']?.date?.start?.slice(0, 10) ?? '',
      rate: miPage ? getText(miPage.properties, 'Rate') : '',
    };
  });
  const finance: FinanceEntry[] = fin.map((pg: any) => {
    const p = pg.properties;
    return { email: p['Email']?.email ?? '', date: p['Date']?.date?.start?.slice(0, 10) ?? '', item: getText(p, 'Item'), category: p['Category']?.select?.name ?? '' };
  }).filter((f: FinanceEntry) => !/(test)/i.test(f.item) );
  return computeRenewals(members, finance, saToday(), windowDays);
}

// 4. At-risk members: paying, trial or overdue members with no check-in for 60+ days (rules in lib/member-watch.ts)
async function getAtRisk(_today: Date) {
  const pages = await notionQuery(NOTION_MEMBERS_DB);
  const rows = pages.map((pg: any) => {
    const p = pg.properties;
    return {
      name: getTitle(p, 'Member') || getTitle(p, 'Name') || getTitle(p, 'Full Name'),
      tier: getSelect(p, 'Tier'),
      paymentStatus: getSelect(p, 'Payment Status'),
      lastCheckIn: p['Last Check-in']?.date?.start ?? '',
      created: pg.created_time?.slice(0, 10) ?? '',
      waitingOnReply: !!p['Waiting on reply']?.checkbox,
      waitingUntil: p['Waiting until']?.date?.start ?? '',
    };
  }).filter((r: any) => r.name);
  return computeAtRisk(rows, saToday(), CHECKIN_OVERDUE_DAYS);
}

// 4c. Follow-ups due: a "Next Follow-up" date on a member's Member Intelligence row that is overdue or within 3 days.
// Folded in from the old daily check-in sweep, so the brief is the one daily message. The AI-drafted WhatsApp messages stay on the Susan tab (Run).
async function getFollowUpsDue(): Promise<{ name: string; due: string; daysLeft: number }[]> {
  const today = saToday();
  const limit = new Date(today + 'T12:00:00Z'); limit.setUTCDate(limit.getUTCDate() + 3);
  const pages = await notionQuery(NOTION_MEMBERS_DB, { property: 'Next Follow-up', date: { on_or_before: limit.toISOString().slice(0, 10) } });
  return pages.map((pg: any) => {
    const due = pg.properties['Next Follow-up']?.date?.start?.slice(0, 10) ?? '';
    const daysLeft = due ? Math.round((new Date(due + 'T12:00:00Z').getTime() - new Date(today + 'T12:00:00Z').getTime()) / 86400000) : 0;
    return { name: getTitle(pg.properties, 'Member') || getTitle(pg.properties, 'Name'), due, daysLeft };
  }).filter((r: any) => r.name && r.due).sort((a: any, b: any) => a.daysLeft - b.daysLeft);
}

// 4b. Payments due: a "Payment Due" date and amount on a member's CRM row (split payments, catch-ups)
async function getPaymentsDue(_today: Date): Promise<PaymentDue[]> {
  const pages = await notionQuery(NOTION_CRM_DB, { property: 'Payment Due', date: { is_not_empty: true } });
  const rows = pages.map((pg: any) => ({
    pageId: pg.id,
    name: getTitle(pg.properties, 'Name'),
    due: pg.properties['Payment Due']?.date?.start ?? '',
    amount: pg.properties['Payment Due Amount']?.number ?? null,
  }));
  return computePaymentsDue(rows, saToday(), 14);
}

// 5. Derive the single priority action
const rand = (n: number | null) => n == null ? '' : 'R' + n.toLocaleString('en-US', { maximumFractionDigits: 2 });
function derivePriority(apps: any[], pending: any[], renewals: any[], atRisk: any[], paymentsDue: PaymentDue[] = []): string {
  const tierAApps   = apps.filter(a => a.score !== null && a.score >= 5);
  const urgentRenew = renewals.filter(r => r.daysLeft <= 7);
  const overdue     = paymentsDue.filter(d => d.daysLeft < 0);
  const dueSoon     = paymentsDue.filter(d => d.daysLeft >= 0 && d.daysLeft <= 7);
  if (tierAApps.length)   return `Review ${tierAApps.length} Tier A application${tierAApps.length > 1 ? 's' : ''} — ${tierAApps.map(a => a.name).join(', ')}`;
  if (pending.length)     return `Follow up with ${pending[0].name} — accepted ${pending[0].daysWaiting} days ago, no payment yet`;
  if (overdue.length)     return `Chase ${overdue[0].name}: ${rand(overdue[0].amount)} was due ${overdue[0].due} (${-overdue[0].daysLeft} day${overdue[0].daysLeft === -1 ? '' : 's'} overdue)`;
  if (dueSoon.length)     return `Collect ${rand(dueSoon[0].amount)} from ${dueSoon[0].name}, due ${dueSoon[0].due}${dueSoon[0].daysLeft === 0 ? ' (today)' : ` (in ${dueSoon[0].daysLeft} day${dueSoon[0].daysLeft === 1 ? '' : 's'})`}`;
  if (urgentRenew.length) return `Reach out to ${urgentRenew[0].name}: membership renews in ${urgentRenew[0].daysLeft} day${urgentRenew[0].daysLeft === 1 ? '' : 's'}`;
  if (atRisk.length)      return `Check in with ${atRisk[0].name} — ${atRisk[0].daysSince} days since last check-in`;
  if (renewals.length)    return `Renewal coming: ${renewals[0].name} in ${renewals[0].daysLeft} days — prep renewal prompt`;
  return 'All clear — clean slate today.';
}

async function run(post = true) {
  const today = new Date(); today.setHours(0, 0, 0, 0);

  const [apps, pending, renewals, atRisk, paymentsDue, followUps] = await Promise.all([
    getNewApplications(today).catch(e => { console.error('[brief] apps error:', e.message); return []; }),
    getPendingDecisions(today).catch(e => { console.error('[brief] pending error:', e.message); return []; }),
    getRenewalWatch(today).catch(e => { console.error('[brief] renewals error:', e.message); return []; }),
    getAtRisk(today).catch(e => { console.error('[brief] atRisk error:', e.message); return []; }),
    getPaymentsDue(today).catch(e => { console.error('[brief] paymentsDue error:', e.message); return [] as PaymentDue[]; }),
    getFollowUpsDue().catch(e => { console.error('[brief] followUps error:', e.message); return [] as { name: string; due: string; daysLeft: number }[]; }),
  ]);

  const priority = derivePriority(apps, pending, renewals, atRisk, paymentsDue);

  const dateStr = new Date(saToday() + 'T12:00:00Z').toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const lines: string[] = [];
  lines.push(`📊 *PVC Morning Brief — ${dateStr}*`);

  if (apps.length) {
    const tierA    = apps.filter((a: any) => a.score !== null && a.score >= 5);
    const scored   = apps.filter((a: any) => a.score !== null).sort((a: any, b: any) => b.score - a.score);
    const unscored = apps.filter((a: any) => a.score === null);
    lines.push('');
    lines.push(`📥 *New Applications — ${apps.length} (last 14 days)*`);
    if (tierA.length) {
      lines.push(`🔥 *Tier A (${tierA.length}):* ${tierA.map((a: any) => `${a.name} · ${a.score}/10${a.revenue ? ` (${a.revenue})` : ''}`).join(' | ')}`);
    }
    if (scored.length && !tierA.length) {
      const show = scored.slice(0, 3);
      lines.push(`Top scored: ${show.map((a: any) => `${a.name} ${a.score}/10`).join(', ')}${scored.length > 3 ? ` +${scored.length - 3} more` : ''}`);
    }
    if (unscored.length) {
      const preview = unscored.slice(0, 3).map((a: any) => a.name).join(', ');
      const rest    = unscored.length > 3 ? ` +${unscored.length - 3} more` : '';
      lines.push(`_${unscored.length} unscored: ${preview}${rest} — add scores in Notion to prioritise_`);
    }
  } else {
    lines.push('');
    lines.push('📥 *New Applications:* None in the last 14 days');
  }

  if (pending.length) {
    lines.push('');
    lines.push(`⏸ *Accepted, No Payment:*`);
    for (const p of pending) lines.push(`• ${p.name} — ${p.daysWaiting}d waiting`);
  }

  if (paymentsDue.length) {
    lines.push('');
    lines.push('💳 *Payments due:*');
    for (const d of paymentsDue) lines.push(`${d.daysLeft < 0 ? '🔴' : d.daysLeft <= 3 ? '🟡' : '🟢'} ${d.name}: ${rand(d.amount)} ${d.daysLeft < 0 ? `overdue ${-d.daysLeft}d` : d.daysLeft === 0 ? 'due today' : `due in ${d.daysLeft}d`}`);
  }

  if (renewals.length) {
    lines.push('');
    lines.push(`🔄 *Renewals (next ${RENEWAL_WINDOW_DAYS} days):*`);
    for (const r of renewals) {
      const urg = r.daysLeft <= 3 ? '🔴' : r.daysLeft <= 7 ? '🟡' : '🟢';
      lines.push(`${urg} ${r.name}${r.tier ? ` · ${r.tier}` : ''} — ${r.daysLeft}d`);
    }
  }

  if (atRisk.length) {
    lines.push('');
    lines.push(`📭 *At-Risk (${CHECKIN_OVERDUE_DAYS}+ days no check-in):*`);
    for (const m of atRisk) lines.push(`• ${m.name} — ${m.daysSince}d`);
  }

  if (followUps.length) {
    lines.push('');
    lines.push('📞 *Follow-ups due:*');
    for (const f of followUps) lines.push(`${f.daysLeft < 0 ? '🔴' : f.daysLeft === 0 ? '🟡' : '🟢'} ${f.name}: ${f.daysLeft < 0 ? `overdue ${-f.daysLeft}d` : f.daysLeft === 0 ? 'today' : `in ${f.daysLeft}d`}`);
  }

  if (!apps.length && !pending.length && !renewals.length && !atRisk.length && !paymentsDue.length && !followUps.length) {
    lines.push('');
    lines.push('✅ Clean slate — nothing needs attention today.');
  }

  lines.push('');
  lines.push(`🎯 *Priority Today:* ${priority}`);

  if (post) await postWebhook(SLACK_BRIEF_URL, lines.join('\n')).catch(() => {});

  return { apps, pending, renewals, atRisk, paymentsDue, followUps, priority };
}

// Who may post to Slack:
//  - the scheduled daily job (GET with the cron secret): once a day
//  - the "Post to Slack" button or the Susan tab (POST): once a day, unless { force: true } is sent
//  - an admin opening the Home tab (GET): never. It only reads the brief.
// "Once a day" is South African time, remembered in a Notion page (lib/brief-state.ts).
const isCronReq = (request: Request) => !!import.meta.env.CRON_SECRET && request.headers.get('authorization') === `Bearer ${import.meta.env.CRON_SECRET}`;

async function handle(request: Request, kind: BriefKind, force = false) {
  const isAdmin = ADMIN_KEY && request.headers.get('x-admin-key') === ADMIN_KEY;
  if (kind !== 'cron' && !isAdmin) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  }
  try {
    const today = saToday();
    const decision = decidePost(kind, kind === 'view' ? today : await lastBriefDay(), today, force);
    if (decision.post) await setBriefDay(today); // mark first, so a second request can't slip in behind this one
    const result = await run(decision.post);
    return new Response(JSON.stringify({ ok: true, posted: decision.post, ...(decision.post ? {} : { skipped: decision.reason }), ...result }), { headers: { 'Content-Type': 'application/json' } });
  } catch (e: any) {
    console.error('[members-morning-brief] Error:', e.message);
    return new Response(JSON.stringify({ ok: false, error: e.message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

export const POST: APIRoute = async ({ request }) => {
  let force = false;
  try { force = (await request.clone().json())?.force === true; } catch { /* no body */ }
  return handle(request, 'manual', force);
};
export const GET: APIRoute = async ({ request }) => {
  // Admin check: ?renewalDays=120 lists renewals in a wider window. Read-only, never posts, and shows errors instead of hiding them.
  const rd = Number(new URL(request.url).searchParams.get('renewalDays'));
  if (rd > 0 && rd <= 365) {
    if (!(ADMIN_KEY && request.headers.get('x-admin-key') === ADMIN_KEY)) return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
    try {
      const renewals = await getRenewalWatch(new Date(), Math.floor(rd));
      return new Response(JSON.stringify({ ok: true, today: saToday(), windowDays: Math.floor(rd), renewals }), { headers: { 'Content-Type': 'application/json' } });
    } catch (e: any) {
      return new Response(JSON.stringify({ ok: false, error: e.message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
    }
  }
  return handle(request, isCronReq(request) ? 'cron' : 'view');
};
