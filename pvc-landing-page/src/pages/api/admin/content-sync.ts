export const prerender = false;
import type { APIRoute } from 'astro';
import { listMedia, mediaInsights, accountDay, type IgMedia } from '../../../lib/instagram';
import { computeLift, indexHours, type HourRow, type PostTime } from '../../../lib/lift';
import { FORMS, fetchSubmissions, readSubmission, isTestEmail } from '../../../lib/tally';

// Daily sync: Instagram posts -> Content HQ Posts (numbers + lift). Does nothing until IG env vars exist.
//   GET/POST /api/admin/content-sync                       recent posts (last 30 days) + yesterday's account numbers
//   Each run also pulls in older posts that are new or not yet scored with calls and closes (up to ~12 per run), so the history
//   fills itself over a few runs. Press Run on the cron in Vercel to speed that up.
//   .../content-sync?backfill=1&offset=0&limit=15          manual paging through every post (run until done:true)
const ADMIN_KEY   = import.meta.env.ADMIN_KEY ?? '';
const CRON_SECRET = import.meta.env.CRON_SECRET ?? '';
const NOTION      = import.meta.env.NOTION_TOKEN ?? '';
const IG_TOKEN    = import.meta.env.IG_ACCESS_TOKEN ?? '';
const IG_USER     = import.meta.env.IG_USER_ID ?? '';
const POSTHOG     = import.meta.env.POSTHOG_API_KEY ?? '';
const TALLY       = import.meta.env.TALLY_API_KEY ?? '';
const CRM_DB      = '872bd20eee31468f91bed1cd472e157a';
const POSTS_DB    = '43eb402f-dc12-81a0-af6a-c094ee118d33';          // Content HQ > Posts
const CALLS_DB    = '43eb402f-dc12-815f-b1e0-d07cc91752fb';          // Content HQ > Call Insights
const FUNNEL_V2   = '2026-12-23';                                     // posts last synced before this get re-scored with the calls-held method
const ANALYTICS_DB = '200a8885-c970-40aa-be72-4a00d267c37d';          // Landing Page Analytics
const TZ = 'Africa/Johannesburg';
const H = { Authorization: `Bearer ${NOTION}`, 'Content-Type': 'application/json', 'Notion-Version': '2022-06-28' };

const json = (o: unknown, status = 200) => new Response(JSON.stringify(o), { status, headers: { 'Content-Type': 'application/json' } });
const rt = (s: string) => ({ rich_text: [{ text: { content: s.slice(0, 1900) } }] });

async function notion(path: string, method: string, body?: unknown) {
  const res = await fetch(`https://api.notion.com/v1${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`Notion ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return res.json();
}

async function hourly(fromDay: string, toDay: string): Promise<HourRow[]> {
  const HOST = `properties.$host IN ('privatevictoriesclub.com', 'www.privatevictoriesclub.com')`;
  const query = `SELECT toStartOfHour(toTimeZone(timestamp, '${TZ}')) AS hr,
      countIf(event = '$pageview' AND ${HOST} AND properties.$pathname NOT IN ('/apply') AND properties.$pathname NOT LIKE '/admin%' AND properties.$pathname NOT LIKE '/members%'),
      countIf(event = '$pageview' AND ${HOST} AND properties.$pathname = '/apply'),
      countIf(event = 'application_submitted'),
      countIf(event = '$pageview' AND ${HOST} AND (properties.$utm_source IN ('ig','instagram') OR properties.$referring_domain LIKE '%instagram%'))
    FROM events WHERE event IN ('$pageview','application_submitted')
      AND timestamp >= toDateTime('${fromDay} 00:00:00', '${TZ}') GROUP BY hr ORDER BY hr LIMIT 20000`;
  const res = await fetch('https://eu.posthog.com/api/projects/230565/query/', {
    method: 'POST', headers: { Authorization: `Bearer ${POSTHOG}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
  });
  if (!res.ok) throw new Error(`PostHog ${res.status}`);
  return ((await res.json()).results ?? []).map((r: any[]) => ({
    hour: String(r[0]), siteVisits: +r[1], applyVisits: +r[2], applications: +r[3], instagramVisits: +r[4],
  }));
}

function mapFormat(m: IgMedia): string {
  if (m.media_product_type === 'REELS') return 'Reel';
  if (m.media_product_type === 'STORY') return 'Story';
  return m.media_type === 'CAROUSEL_ALBUM' ? 'Carousel' : 'Image';
}

// PostHog has no site data before this, so lift for older posts would read as a false zero
const SITE_DATA_FROM = Date.parse('2026-07-22T00:00:00+02:00');

async function upsertPost(m: IgMedia, ins: Record<string, number>, lift: ReturnType<typeof computeLift>, nameOf: Map<string, string>, funnel: { calls: number; closes: number } | null) {
  const noData = Date.parse(m.timestamp) < SITE_DATA_FROM;
  const found = await notion(`/databases/${POSTS_DB}/query`, 'POST', {
    filter: { property: 'IG media ID', rich_text: { equals: m.id } }, page_size: 1,
  });
  const existing = found.results?.[0];
  const title = (m.caption ?? '').split('\n')[0].trim().slice(0, 120) || `Post ${m.id}`;
  const props: Record<string, any> = {
    'Likes': { number: ins.likes ?? null }, 'Comments': { number: ins.comments ?? null },
    'Shares': { number: ins.shares ?? null }, 'Saves': { number: ins.saved ?? null },
    'Views': { number: ins.views ?? null }, 'Reach': { number: ins.reach ?? null },
    'Profile visits': { number: ins.profile_visits ?? null }, 'Follows': { number: ins.follows ?? null },
    'Baseline visits per hour': { number: noData ? null : lift.baselineVisitsPerHour },
    'Extra site visits': { number: noData ? null : lift.extraVisits }, 'Extra applications': { number: noData ? null : lift.extraApplications },
    'Overlaps another post': { checkbox: lift.overlaps.length > 0 },
    'Overlap note': rt(lift.overlaps.length ? `Also went live inside this window: ${lift.overlaps.map(i => nameOf.get(i) ?? i).join('; ')}` : ''),
    'Last synced': { date: { start: new Date().toISOString() } },
    ...(funnel && !noData ? { 'Calls booked': { number: funnel.calls }, 'Closes': { number: funnel.closes } } : {}),
  };
  if (existing) {
    // keep what the content team typed (Angle, Hook, ICP fit, Goal, Status) untouched
    await notion(`/pages/${existing.id}`, 'PATCH', { properties: props });
    return 'updated';
  }
  await notion('/pages', 'POST', {
    parent: { database_id: POSTS_DB },
    properties: {
      ...props,
      'Post': { title: [{ text: { content: title } }] },
      'Posted at': { date: { start: m.timestamp } },
      'Platform': { select: { name: 'Instagram' } },
      'Format': { select: { name: mapFormat(m) } },
      'Link': { url: m.permalink }, 'IG media ID': rt(m.id),
      'Status': { select: { name: 'Posted' } },
      'Lift window (hours)': { number: lift.windowHours },
    },
  });
  return 'created';
}

// media id -> whether it already has funnel numbers (calls booked)
async function existingMediaIds(): Promise<Map<string, boolean>> {
  const ids = new Map<string, boolean>();
  let cursor: string | undefined;
  do {
    const r = await notion(`/databases/${POSTS_DB}/query`, 'POST', { page_size: 100, start_cursor: cursor });
    for (const pg of r.results ?? []) {
      const t = pg.properties?.['IG media ID']?.rich_text?.[0]?.plain_text;
      const synced = pg.properties?.['Last synced']?.date?.start?.slice(0, 10) ?? '';
      if (t) ids.set(t, pg.properties?.['Calls booked']?.number != null && synced >= FUNNEL_V2);
    }
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return ids;
}

// Applications before 26 Oct came through the Tally form, so add them to the hourly series (the site form is in PostHog)
async function addTallyApplications(idx: Map<number, HourRow>) {
  if (!TALLY) return 0;
  const form = await fetchSubmissions(TALLY, FORMS.membership);
  let n = 0;
  for (const sub of form.submissions) {
    const r = readSubmission(form, sub);
    if (isTestEmail(r.email)) continue;
    const h = Math.floor(Date.parse(sub.submittedAt) / 3600_000);
    const row = idx.get(h) ?? { hour: new Date(h * 3600_000).toISOString(), siteVisits: 0, applyVisits: 0, applications: 0, instagramVisits: 0 };
    row.applications += 1; idx.set(h, row); n++;
  }
  return n;
}

// Calls and closes after a post. CRM Submission Dates are missing on most older rows, so the dependable source is
// Call Insights (every Fathom call, dated): application and sales calls held in the 7 days from the post day, and
// those marked Joined. CRM people who applied in the 3 days after the post and are booked or paid are counted too, whichever is higher.
interface Applicant { day: string; booked: boolean; closed: boolean }
interface HeldCall { day: string; closed: boolean }
async function callsHeld(): Promise<HeldCall[]> {
  const out: HeldCall[] = []; let cursor: string | undefined;
  do {
    const r = await notion(`/databases/${CALLS_DB}/query`, 'POST', { page_size: 100, start_cursor: cursor });
    for (const row of r.results ?? []) {
      const p = row.properties, day = p.Date?.date?.start?.slice(0, 10), type = p['Call type']?.select?.name;
      if (!day || (type !== 'Application' && type !== 'Sales')) continue;
      out.push({ day, closed: p.Outcome?.select?.name === 'Joined' });
    }
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return out;
}
async function crmApplicants(): Promise<Applicant[]> {
  const out: Applicant[] = []; let cursor: string | undefined;
  const CALL = ['Call Booked', 'Discovery Call Booked', 'Call Done', 'Approved - Call Email Sent', 'Paid', 'Member', 'Membership Activated', 'Founding Member', 'Deposit Paid', 'CPT PAID'];
  do {
    const r = await notion(`/databases/${CRM_DB}/query`, 'POST', { page_size: 100, start_cursor: cursor, filter: { property: 'Submission Date', date: { is_not_empty: true } } });
    for (const row of r.results ?? []) {
      const p = row.properties, day = p['Submission Date']?.date?.start?.slice(0, 10);
      if (!day) continue;
      const status = p.Status?.select?.name ?? '';
      const paid = !!p['Paid?']?.checkbox || p['Member type']?.select?.name === 'Paying';
      out.push({ day, booked: !!p['Onboarding Call Booked']?.checkbox || CALL.includes(status) || paid, closed: paid });
    }
    cursor = r.has_more ? r.next_cursor : undefined;
  } while (cursor);
  return out;
}
function funnelFor(postAt: number, people: Applicant[], held: HeldCall[]) {
  const day = (ms: number) => new Date(postAt + 2 * 3600_000 + ms).toISOString().slice(0, 10);   // South Africa day
  const from = day(0), to3 = day(72 * 3600_000), to7 = day(7 * 24 * 3600_000);
  const crm = people.filter(a => a.day >= from && a.day <= to3);
  const calls = held.filter(c => c.day >= from && c.day <= to7);
  return {
    calls: Math.max(crm.filter(a => a.booked).length, calls.length),
    closes: Math.max(crm.filter(a => a.closed).length, calls.filter(c => c.closed).length),
  };
}

async function saveAccountDay(day: string, a: Awaited<ReturnType<typeof accountDay>>) {
  const found = await notion(`/databases/${ANALYTICS_DB}/query`, 'POST', { filter: { property: 'Date', date: { equals: day } }, page_size: 1 });
  const row = found.results?.[0];
  if (!row) return 'no analytics row for that day yet';
  await notion(`/pages/${row.id}`, 'PATCH', { properties: {
    'IG profile visits': { number: a.profileVisits }, 'IG link taps': { number: a.linkTaps }, 'IG followers': { number: a.followers },
  } });
  return 'saved';
}

async function run(request: Request): Promise<Response> {
  const bearer = request.headers.get('authorization') === `Bearer ${CRON_SECRET}` && !!CRON_SECRET;
  if (!bearer && (!ADMIN_KEY || request.headers.get('x-admin-key') !== ADMIN_KEY)) return json({ error: 'Unauthorized' }, 401);
  if (!IG_TOKEN || !IG_USER) return json({ configured: false, message: 'Set IG_ACCESS_TOKEN and IG_USER_ID to turn the Instagram sync on' });

  const p = new URL(request.url).searchParams;
  const backfill = p.get('backfill') === '1';
  const offset = Number(p.get('offset') ?? 0), limit = Math.min(Number(p.get('limit') ?? 15), 30);
  const log: string[] = [];
  try {
    const media = (await listMedia(IG_TOKEN, IG_USER)).filter(m => m.media_product_type !== 'STORY');
    const times: PostTime[] = media.map(m => ({ id: m.id, at: Date.parse(m.timestamp) }));
    const nameOf = new Map(media.map(m => [m.id, (m.caption ?? '').split('\n')[0].slice(0, 40) || m.id]));
    const earliest = new Date(Math.min(...times.map(t => t.at), Date.now()) - 15 * 864e5).toISOString().slice(0, 10);
    const idx = indexHours(await hourly(earliest, new Date().toISOString().slice(0, 10)));
    const tallyApps = await addTallyApplications(idx).catch(() => 0);
    const people = await crmApplicants().catch(() => [] as Applicant[]);
    const held = await callsHeld().catch(() => [] as HeldCall[]);
    log.push(`tally applications in series ${tallyApps}, CRM applicants ${people.length}, calls held ${held.length}`);

    const cutoff = Date.now() - 30 * 864e5;
    let pool: IgMedia[];
    if (backfill) {
      pool = media.slice(offset, offset + limit);
    } else {
      const recent = media.filter(m => Date.parse(m.timestamp) >= cutoff);
      const have = await existingMediaIds();
      const older = media.filter(m => Date.parse(m.timestamp) < cutoff && (!have.has(m.id) || (have.get(m.id) === false && Date.parse(m.timestamp) >= SITE_DATA_FROM))).slice(0, 12);   // new, or not yet scored with calls and closes
      pool = [...recent, ...older];
      log.push(`recent ${recent.length}, older not yet in Notion ${older.length}`);
    }
    const counts = { created: 0, updated: 0 };
    for (const m of pool) {
      const ins = await mediaInsights(m.id, IG_TOKEN);
      const lift = computeLift({ id: m.id, at: Date.parse(m.timestamp) }, times.filter(t => t.id !== m.id), idx, 72);
      counts[(await upsertPost(m, ins, lift, nameOf, funnelFor(Date.parse(m.timestamp), people, held))) as 'created' | 'updated']++;
    }
    log.push(`posts ${JSON.stringify(counts)}`);

    if (!backfill) {
      const y = new Date(Date.now() - 864e5).toISOString().slice(0, 10);
      log.push(`account ${y}: ${await saveAccountDay(y, await accountDay(IG_USER, IG_TOKEN, y))}`);
    }
    const done = backfill ? offset + limit >= media.length : true;
    return json({ ok: true, total: media.length, processed: pool.length, done, next: done ? null : offset + limit, log });
  } catch (e: any) {
    return json({ ok: false, error: e.message, log }, 500);
  }
}

export const GET: APIRoute = ({ request }) => run(request);
export const POST: APIRoute = ({ request }) => run(request);
