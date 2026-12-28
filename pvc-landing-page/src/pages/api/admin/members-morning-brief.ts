export const prerender = false;
import type { APIRoute } from 'astro';
import { put, head } from '@vercel/blob';
import { notionQuery, getTitle, getText, getSelect } from '../../../lib/notion';
import { postWebhook } from '../../../lib/slack';
import { matchMI, toMIRow } from '../../../lib/mi-match';
import { computeRenewals, type RenewalMember, type FinanceEntry } from '../../../lib/renewals';
import { saToday } from '../../../lib/seal-dates';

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

// 4. At-risk members: active, no check-in for 60+ days
async function getAtRisk(today: Date) {
  const pages = await notionQuery(NOTION_MEMBERS_DB, {
    property: 'Status', select: { equals: 'Active' },
  });
  const atRisk: any[] = [];
  for (const pg of pages) {
    const p       = pg.properties;
    const checkin = p['Last Check-in']?.date?.start ?? '';
    const since   = p['Member Since']?.date?.start ?? pg.created_time?.slice(0, 10) ?? '';
    const name    = getTitle(p, 'Member') || getTitle(p, 'Name') || getTitle(p, 'Full Name');
    if (checkin) {
      const last      = new Date(checkin); last.setHours(0, 0, 0, 0);
      const daysSince = daysBetween(last, today);
      if (daysSince >= CHECKIN_OVERDUE_DAYS) {
        atRisk.push({ name, tier: getSelect(p, 'Tier') || getSelect(p, 'Ticket'), daysSince, lastCheckin: checkin });
      }
    } else if (since) {
      const sinceDate = new Date(since); sinceDate.setHours(0, 0, 0, 0);
      const daysIn    = daysBetween(sinceDate, today);
      if (daysIn >= CHECKIN_OVERDUE_DAYS) {
        atRisk.push({ name, tier: getSelect(p, 'Tier') || getSelect(p, 'Ticket'), daysSince: daysIn, lastCheckin: 'never' });
      }
    }
  }
  return atRisk.sort((a, b) => b.daysSince - a.daysSince);
}

// 5. Derive the single priority action
function derivePriority(apps: any[], pending: any[], renewals: any[], atRisk: any[]): string {
  const tierAApps   = apps.filter(a => a.score !== null && a.score >= 5);
  const urgentRenew = renewals.filter(r => r.daysLeft <= 7);
  if (tierAApps.length)   return `Review ${tierAApps.length} Tier A application${tierAApps.length > 1 ? 's' : ''} — ${tierAApps.map(a => a.name).join(', ')}`;
  if (pending.length)     return `Follow up with ${pending[0].name} — accepted ${pending[0].daysWaiting} days ago, no payment yet`;
  if (urgentRenew.length) return `Reach out to ${urgentRenew[0].name} — membership expires in ${urgentRenew[0].daysLeft} day${urgentRenew[0].daysLeft === 1 ? '' : 's'}`;
  if (atRisk.length)      return `Check in with ${atRisk[0].name} — ${atRisk[0].daysSince} days since last check-in`;
  if (renewals.length)    return `Renewal coming: ${renewals[0].name} in ${renewals[0].daysLeft} days — prep renewal prompt`;
  return 'All clear — clean slate today.';
}

async function run(post = true) {
  const today = new Date(); today.setHours(0, 0, 0, 0);

  const [apps, pending, renewals, atRisk] = await Promise.all([
    getNewApplications(today).catch(e => { console.error('[brief] apps error:', e.message); return []; }),
    getPendingDecisions(today).catch(e => { console.error('[brief] pending error:', e.message); return []; }),
    getRenewalWatch(today).catch(e => { console.error('[brief] renewals error:', e.message); return []; }),
    getAtRisk(today).catch(e => { console.error('[brief] atRisk error:', e.message); return []; }),
  ]);

  const priority = derivePriority(apps, pending, renewals, atRisk);

  const dateStr = today.toLocaleDateString('en-ZA', { weekday: 'long', day: 'numeric', month: 'long' });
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

  if (!apps.length && !pending.length && !renewals.length && !atRisk.length) {
    lines.push('');
    lines.push('✅ Clean slate — nothing needs attention today.');
  }

  lines.push('');
  lines.push(`🎯 *Priority Today:* ${priority}`);

  if (post) await postWebhook(SLACK_BRIEF_URL, lines.join('\n')).catch(() => {});

  return { apps, pending, renewals, atRisk, priority };
}

// POST = "send the brief" (button or Susan): always posts to Slack.
// GET = read the brief. The admin Home tab loads it on every open, so a GET posts at most ONCE a day (South Africa time),
// and the scheduled cron GET always posts. Whichever posts first today marks the day, so refreshing never repeats it.
const DAY_KEY = 'state/morning-brief-last-post.txt';
const saDay = () => new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 10);
async function postedToday(): Promise<boolean> {
  try { const info = await head(DAY_KEY).catch(() => null); if (!info) return false; return (await (await fetch(info.url + '?t=' + Date.now())).text()).trim() === saDay(); } catch { return false; }
}
async function markPosted() {
  try { await put(DAY_KEY, saDay(), { access: 'public', addRandomSuffix: false, allowOverwrite: true, contentType: 'text/plain' }); } catch { /* non-fatal */ }
}
const isCronReq = (request: Request) => request.headers.get('x-vercel-cron') === '1' || (!!import.meta.env.CRON_SECRET && request.headers.get('authorization') === `Bearer ${import.meta.env.CRON_SECRET}`);

async function handle(request: Request, post: boolean) {
  const isAdmin = ADMIN_KEY && request.headers.get('x-admin-key') === ADMIN_KEY;
  if (!isCronReq(request) && !isAdmin) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  }
  try {
    if (post) await markPosted();
    const result = await run(post);
    return new Response(JSON.stringify({ ok: true, ...result }), { headers: { 'Content-Type': 'application/json' } });
  } catch (e: any) {
    console.error('[members-morning-brief] Error:', e.message);
    return new Response(JSON.stringify({ ok: false, error: e.message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
}

export const POST: APIRoute = async ({ request }) => handle(request, true);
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
  const post = isCronReq(request) || !(await postedToday());
  return handle(request, post);
};
