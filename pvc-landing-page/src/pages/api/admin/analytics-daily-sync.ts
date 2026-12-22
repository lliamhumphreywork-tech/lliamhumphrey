export const prerender = false;
import type { APIRoute } from 'astro';
import { normalizeSource } from '../../../lib/traffic-source';
import { FORMS, fetchSubmissions, readSubmission, isTestEmail } from '../../../lib/tally';

const ADMIN_KEY        = import.meta.env.ADMIN_KEY ?? '';
const CRON_SECRET      = import.meta.env.CRON_SECRET ?? '';
const TALLY_API_KEY    = import.meta.env.TALLY_API_KEY ?? '';
const NOTION_TOKEN     = import.meta.env.NOTION_TOKEN ?? '';
const POSTHOG_API_KEY  = import.meta.env.POSTHOG_API_KEY ?? '';
const POSTHOG_PROJECT  = '230565';
const POSTHOG_HOST     = 'https://eu.posthog.com';
const ANALYTICS_DB_ID  = '200a8885-c970-40aa-be72-4a00d267c37d';

const NOTION_HEADERS = {
  'Authorization': `Bearer ${NOTION_TOKEN}`,
  'Content-Type': 'application/json',
  'Notion-Version': '2022-06-28',
};

interface EventCounts {
  pageviews: number;
  applyPageVisits: number;
  ctaScrolled: number;
  applicationsSubmitted: number;
  sourceBreakdown: Record<string, number>;
}

async function hogql(query: string): Promise<any[][]> {
  const res = await fetch(`${POSTHOG_HOST}/api/projects/${POSTHOG_PROJECT}/query/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${POSTHOG_API_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
  });
  if (!res.ok) throw new Error(`PostHog error ${res.status}: ${(await res.text()).slice(0, 160)}`);
  return (await res.json()).results ?? [];
}

async function fetchPostHogCounts(date: string): Promise<EventCounts> {
  // One grouped query for the whole UTC day (no 1,000-event cap, no paging)
  const rows = await hogql(`
    SELECT event,
           coalesce(toString(properties.page), '') AS pg,
           coalesce(toString(properties.utm_source), '') AS us,
           coalesce(toString(properties.referrer), '') AS ref,
           count() AS n
    FROM events
    WHERE event IN ('page_viewed', 'apply_cta_scrolled_past', 'application_submitted')
      AND timestamp >= toDateTime('${date} 00:00:00', 'UTC')
      AND timestamp <  toDateTime('${date} 00:00:00', 'UTC') + toIntervalDay(1)
    GROUP BY event, pg, us, ref
    LIMIT 10000`);

  let pageviews = 0, applyPageVisits = 0, ctaScrolled = 0, applicationsSubmitted = 0;
  const sourceBreakdown: Record<string, number> = {};

  for (const [event, pg, us, ref, n] of rows) {
    const count = Number(n);
    if (event === 'page_viewed') {
      if (pg === 'apply') applyPageVisits += count; else pageviews += count;
      const src = normalizeSource(us, ref);
      sourceBreakdown[src] = (sourceBreakdown[src] ?? 0) + count;
    } else if (event === 'apply_cta_scrolled_past') ctaScrolled += count;
    else if (event === 'application_submitted') applicationsSubmitted += count;
  }

  return { pageviews, applyPageVisits, ctaScrolled, applicationsSubmitted, sourceBreakdown };
}

// Tally forms for the same UTC day: membership applications add to Applications Submitted, event forms fill their own columns
async function tallyDay(date: string) {
  if (!TALLY_API_KEY) return { apps: 0, dinner: 0, capeTown: 0 };
  const range = { startDate: `${date}T00:00:00.000Z`, endDate: `${date}T23:59:59.999Z` };
  const count = async (id: string) => { const f = await fetchSubmissions(TALLY_API_KEY, id, range); return f.submissions.filter(s => !isTestEmail(readSubmission(f, s).email)).length; };
  const [apps, dinner, capeTown] = await Promise.all([count(FORMS.membership), count(FORMS.foundingDinner), count(FORMS.capeTown)]);
  return { apps, dinner, capeTown };
}

async function upsertNotionRecord(date: string, counts: EventCounts): Promise<void> {
  const tally = await tallyDay(date).catch(() => ({ apps: 0, dinner: 0, capeTown: 0 }));
  // Check if a record for this date already exists
  const searchRes = await fetch(`https://api.notion.com/v1/databases/${ANALYTICS_DB_ID}/query`, {
    method: 'POST',
    headers: NOTION_HEADERS,
    body: JSON.stringify({
      filter: { property: 'Date', date: { equals: date } },
      page_size: 1,
    }),
  });
  if (!searchRes.ok) throw new Error(`Notion search error ${searchRes.status}`);
  const { results } = await searchRes.json();

  const topSource = Object.entries(counts.sourceBreakdown).sort((a, b) => b[1] - a[1])[0]?.[0] ?? 'none';
  const sourceJson = JSON.stringify(counts.sourceBreakdown);

  const properties = {
    Name:                    { title: [{ text: { content: date } }] },
    Date:                    { date: { start: date } },
    Pageviews:               { number: counts.pageviews },
    'Apply CTA Scrolled':    { number: counts.ctaScrolled },
    'Apply Page Visits':     { number: counts.applyPageVisits },
    'Applications Submitted':{ number: counts.applicationsSubmitted + tally.apps },
    ...(tally.dinner ? { 'Founding Dinner Sign-ups': { number: tally.dinner } } : {}),
    ...(tally.capeTown ? { 'Cape Town Mastermind Sign-ups': { number: tally.capeTown } } : {}),
    'Top Source':            { rich_text: [{ text: { content: topSource } }] },
    'Source Breakdown':      { rich_text: [{ text: { content: sourceJson } }] },
  };

  if (results?.length) {
    // Update existing
    const pageId = results[0].id;
    const res = await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
      method: 'PATCH',
      headers: NOTION_HEADERS,
      body: JSON.stringify({ properties }),
    });
    if (!res.ok) throw new Error(`Notion patch error ${res.status}`);
  } else {
    // Create new
    const res = await fetch('https://api.notion.com/v1/pages', {
      method: 'POST',
      headers: NOTION_HEADERS,
      body: JSON.stringify({ parent: { database_id: ANALYTICS_DB_ID }, properties }),
    });
    if (!res.ok) throw new Error(`Notion create error ${res.status}: ${await res.text()}`);
  }
}

async function runSync(request: Request): Promise<Response> {
  // Vercel cron sends "Authorization: Bearer <CRON_SECRET>" (not an x-vercel-cron header)
  const isCron = !!CRON_SECRET && request.headers.get('authorization') === `Bearer ${CRON_SECRET}`;
  if (!isCron && (!ADMIN_KEY || request.headers.get('x-admin-key') !== ADMIN_KEY)) {
    return new Response(JSON.stringify({ error: 'Unauthorized' }), {
      status: 401, headers: { 'Content-Type': 'application/json' },
    });
  }

  // Default to yesterday; allow override via ?date=YYYY-MM-DD
  const url    = new URL(request.url);
  const target = url.searchParams.get('date') ?? (() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return d.toISOString().split('T')[0];
  })();

  try {
    const counts = await fetchPostHogCounts(target);
    await upsertNotionRecord(target, counts);
    console.log(`[analytics-daily-sync] ${target} — ${counts.pageviews} views, ${counts.applicationsSubmitted} submissions`);
    return new Response(JSON.stringify({ ok: true, date: target, ...counts }), {
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (e: any) {
    console.error('[analytics-daily-sync] Error:', e.message);
    return new Response(JSON.stringify({ ok: false, error: e.message }), {
      status: 500, headers: { 'Content-Type': 'application/json' },
    });
  }
}

export const GET: APIRoute  = ({ request }) => runSync(request);
export const POST: APIRoute = ({ request }) => runSync(request);
