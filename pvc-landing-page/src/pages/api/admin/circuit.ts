export const prerender = false;
import type { APIRoute } from 'astro';
import { notionQuery, notionPatch, getTitle, getText, getSelect, getMulti, getEmail, getPhone, selectProp, textProp } from '../../../lib/notion';

// The events funnel (2027 Circuit). Kept apart from membership: its own Notion database, its own PostHog events,
// and /circuit is excluded from the site-wide membership analytics.
const DB_ID = import.meta.env.NOTION_CIRCUIT_DB_ID || '444b402f-dc12-81ff-8c56-d999db543f9f';
const ADMIN_KEY = import.meta.env.ADMIN_KEY ?? '';
const POSTHOG_KEY = import.meta.env.POSTHOG_API_KEY ?? '';
const POSTHOG_HOST = 'https://eu.posthog.com';
const PROJECT_ID = '230565';
const STATUSES = ['Partial', 'Waitlist', 'Invited', 'Confirmed', 'Declined', 'Not a fit'];

const auth = (req: Request) => ADMIN_KEY !== '' && req.headers.get('x-admin-key') === ADMIN_KEY;
const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

async function hogql(query: string): Promise<any[][]> {
  const r = await fetch(`${POSTHOG_HOST}/api/projects/${PROJECT_ID}/query/`, {
    method: 'POST', headers: { Authorization: `Bearer ${POSTHOG_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
  });
  if (!r.ok) throw new Error(`PostHog ${r.status}`);
  return (await r.json()).results ?? [];
}

// Visitors to /circuit, people who started the form, by source. Null when PostHog can't be reached, so the tab still works.
async function traffic() {
  if (!POSTHOG_KEY) return null;
  try {
    const HOST = `properties.$host IN ('privatevictoriesclub.com', 'www.privatevictoriesclub.com')`;
    const [all, week, started, startedWeek, bySrc] = await Promise.all([
      hogql(`SELECT count(DISTINCT distinct_id) FROM events WHERE event='$pageview' AND ${HOST} AND properties.$pathname = '/circuit'`),
      hogql(`SELECT count(DISTINCT distinct_id) FROM events WHERE event='$pageview' AND ${HOST} AND properties.$pathname = '/circuit' AND timestamp > now() - INTERVAL 7 DAY`),
      hogql(`SELECT count(DISTINCT distinct_id) FROM events WHERE event='circuit_form_started' AND ${HOST}`),
      hogql(`SELECT count(DISTINCT distinct_id) FROM events WHERE event='circuit_form_started' AND ${HOST} AND timestamp > now() - INTERVAL 7 DAY`),
      hogql(`SELECT coalesce(nullIf(toString(properties.source), ''), 'none') AS s, count(DISTINCT distinct_id) FROM events WHERE event='circuit_page_viewed' AND ${HOST} GROUP BY s ORDER BY 2 DESC LIMIT 8`),
    ]);
    return {
      visitors: Number(all[0]?.[0] ?? 0), visitors7: Number(week[0]?.[0] ?? 0),
      started: Number(started[0]?.[0] ?? 0), started7: Number(startedWeek[0]?.[0] ?? 0),
      sources: bySrc.map(r => ({ source: String(r[0]), visitors: Number(r[1]) })),
    };
  } catch (e) { console.error('[circuit] posthog', (e as Error).message); return null; }
}

export const GET: APIRoute = async ({ request }) => {
  if (!auth(request)) return res(401, { error: 'Unauthorized' });
  try {
    const [rows, web] = await Promise.all([notionQuery(DB_ID, undefined, [{ timestamp: 'created_time', direction: 'descending' }]), traffic()]);
    const applications = rows.map((pg: any) => {
      const p = pg.properties;
      return {
        id: pg.id, name: getTitle(p, 'Name'), email: getEmail(p, 'Email'), whatsapp: getPhone(p, 'WhatsApp'),
        instagram: getText(p, 'Instagram'), doing: getText(p, 'What they do'), about: getText(p, 'About them'), popupIdea: getText(p, 'Pop-up ideas'),
        member: getSelect(p, 'PVC member'), revenue: getSelect(p, 'Revenue band'), stops: getMulti(p, 'Stops'), popups: getMulti(p, 'Pop-ups'),
        source: getSelect(p, 'Source') || 'Website', sourceTag: getText(p, 'Source tag'),
        status: getSelect(p, 'Status') || 'Waitlist', notes: getText(p, 'Notes'), submitted: pg.created_time,
      };
    });
    return res(200, { applications, web });
  } catch (e: any) { return res(502, { error: e.message }); }
};

export const PATCH: APIRoute = async ({ request }) => {
  if (!auth(request)) return res(401, { error: 'Unauthorized' });
  let b: any;
  try { b = await request.json(); } catch { return res(400, { error: 'Invalid JSON' }); }
  if (!b.pageId) return res(400, { error: 'pageId is required' });
  const props: Record<string, any> = {};
  if (b.status != null) {
    if (!STATUSES.includes(b.status)) return res(400, { error: 'Unknown status' });
    props['Status'] = selectProp(b.status);
  }
  if (b.notes != null) props['Notes'] = textProp(String(b.notes).slice(0, 1800));
  if (!Object.keys(props).length) return res(400, { error: 'Nothing to update' });
  try { await notionPatch(b.pageId, props); return res(200, { ok: true }); }
  catch (e: any) { return res(502, { error: e.message }); }
};
