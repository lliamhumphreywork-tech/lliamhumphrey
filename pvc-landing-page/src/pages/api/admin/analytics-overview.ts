export const prerender = false;
import type { APIRoute } from 'astro';
import { normalizeSource } from '../../../lib/traffic-source';

// Whop-style overview for the admin Analytics tab. ?range=today|7d|30d
const POSTHOG_KEY  = import.meta.env.POSTHOG_API_KEY ?? '';
const POSTHOG_HOST = 'https://eu.posthog.com';
const PROJECT_ID   = '230565';
const ADMIN_KEY    = import.meta.env.ADMIN_KEY ?? '';
const TZ           = 'Africa/Johannesburg';

async function hogql(query: string): Promise<any[][]> {
  const res = await fetch(`${POSTHOG_HOST}/api/projects/${PROJECT_ID}/query/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${POSTHOG_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
  });
  if (!res.ok) throw new Error(`PostHog ${res.status}: ${(await res.text()).slice(0, 160)}`);
  return (await res.json()).results ?? [];
}

const cache = new Map<string, { at: number; body: string }>();
const SITE = `properties.$host IN ('privatevictoriesclub.com', 'www.privatevictoriesclub.com') AND properties.$pathname NOT LIKE '/admin%' AND properties.$pathname NOT LIKE '/members%' AND properties.$pathname NOT LIKE '/api%' AND properties.$pathname NOT LIKE '/circuit%'`;

export const GET: APIRoute = async ({ request }) => {
  if (!ADMIN_KEY || request.headers.get('x-admin-key') !== ADMIN_KEY) return new Response('Unauthorized', { status: 401 });
  if (!POSTHOG_KEY) return new Response(JSON.stringify({ noKey: true }), { headers: { 'Content-Type': 'application/json' } });

  const params = new URL(request.url).searchParams;
  const range  = params.get('range') ?? '7d';
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
  const FIRST_DAY = '2026-07-22';   // first day PostHog has PVC site data
  const cKey = range === 'custom' ? `custom:${params.get('from')}:${params.get('to')}` : range;
  const hit = cache.get(cKey);
  if (hit && Date.now() - hit.at < 60_000) return new Response(hit.body, { headers: { 'Content-Type': 'application/json' } });

  // Period start/end in SA time
  let start: string, end = `now()`, spanDays: number, fromLabel = '', toLabel = '';
  if (range === 'custom') {
    const from = params.get('from') ?? '', to = params.get('to') ?? '';
    if (!DATE_RE.test(from) || !DATE_RE.test(to) || from > to) return new Response(JSON.stringify({ error: 'Pick a valid date range' }), { status: 400, headers: { 'Content-Type': 'application/json' } });
    start = `toDateTime('${from} 00:00:00', '${TZ}')`;
    end   = `toDateTime('${to} 00:00:00', '${TZ}') + toIntervalDay(1)`;
    spanDays = Math.round((Date.parse(to) - Date.parse(from)) / 864e5) + 1;
    fromLabel = from; toLabel = to;
  } else if (range === 'all') {
    start = `toDateTime('${FIRST_DAY} 00:00:00', '${TZ}')`;
    spanDays = Math.ceil((Date.now() - Date.parse(FIRST_DAY)) / 864e5);
    fromLabel = FIRST_DAY;
  } else {
    const days = range === 'today' ? 0 : range === '30d' ? 30 : range === '90d' ? 90 : 7;
    start = days === 0 ? `toStartOfDay(now(), '${TZ}')` : `toStartOfDay(now() - toIntervalDay(${days}), '${TZ}')`;
    spanDays = days + 1;
  }
  const prevStart = `${start} - toIntervalSecond(dateDiff('second', ${start}, ${end}))`;
  const bucket = spanDays <= 2 ? 'toStartOfHour' : 'toStartOfDay';
  const local = `toTimeZone(timestamp, '${TZ}')`;
  const inRange = `timestamp >= ${start} AND timestamp < ${end}`;
  const inPrev  = `timestamp >= ${prevStart} AND timestamp < ${start}`;
  const heatRange = `timestamp >= least(${start}, now() - toIntervalDay(30)) AND timestamp < ${end}`;

  try {
    const [series, totals, prev, apps, appsPrev, funnel, sources, pages, devices, countries, heat, live] = await Promise.all([
      hogql(`SELECT ${bucket}(${local}) AS b, count() AS pv, count(DISTINCT distinct_id) AS uv FROM events WHERE event='$pageview' AND ${SITE} AND ${inRange} GROUP BY b ORDER BY b LIMIT 2000`),
      hogql(`SELECT count(), count(DISTINCT distinct_id) FROM events WHERE event='$pageview' AND ${SITE} AND ${inRange}`),
      hogql(`SELECT count(), count(DISTINCT distinct_id) FROM events WHERE event='$pageview' AND ${SITE} AND ${inPrev}`),
      hogql(`SELECT ${bucket}(${local}) AS b, count() FROM events WHERE event='application_submitted' AND ${inRange} GROUP BY b ORDER BY b LIMIT 2000`),
      hogql(`SELECT count() FROM events WHERE event='application_submitted' AND ${inPrev}`),
      hogql(`SELECT
               uniqIf(distinct_id, event='$pageview' AND properties.$pathname = '/'),
               uniqIf(distinct_id, event='$pageview' AND properties.$pathname = '/apply'),
               countIf(event='application_submitted'),
               countIf(event='call_booked'),
               countIf(event='payment_completed')
             FROM events WHERE ${inRange}`),
      hogql(`SELECT coalesce(toString(properties.$utm_source), toString(properties.$initial_utm_source), '') AS us,
                    coalesce(toString(properties.$referring_domain), '') AS rd,
                    count(DISTINCT distinct_id) AS v
             FROM events WHERE event='$pageview' AND ${SITE} AND ${inRange} GROUP BY us, rd LIMIT 10000`),
      hogql(`SELECT properties.$pathname AS p, count(DISTINCT distinct_id) AS v FROM events WHERE event='$pageview' AND ${SITE} AND ${inRange} GROUP BY p ORDER BY v DESC LIMIT 8`),
      hogql(`SELECT coalesce(nullIf(toString(properties.$device_type), ''), 'Unknown') AS d, count(DISTINCT distinct_id) FROM events WHERE event='$pageview' AND ${SITE} AND ${inRange} GROUP BY d ORDER BY 2 DESC`),
      hogql(`SELECT coalesce(nullIf(toString(properties.$geoip_country_name), ''), 'Unknown') AS c, count(DISTINCT distinct_id) FROM events WHERE event='$pageview' AND ${SITE} AND ${inRange} GROUP BY c ORDER BY 2 DESC LIMIT 6`),
      hogql(`SELECT toDayOfWeek(${local}) AS dow, toHour(${local}) AS hr, count() FROM events WHERE event='$pageview' AND ${SITE} AND ${heatRange} GROUP BY dow, hr LIMIT 1000`),
      hogql(`SELECT event, toString(properties.$current_url), toString(properties.$geoip_city_name), toString(${local}) FROM events WHERE event IN ('$pageview','application_submitted','call_booked','payment_completed','apply_cta_scrolled_past') AND (event != '$pageview' OR (${SITE})) ORDER BY timestamp DESC LIMIT 8`),
    ]);

    // Merge raw (utm, referrer) rows into clean channels
    const srcMap: Record<string, number> = {};
    for (const [us, rd, v] of sources) {
      const key = normalizeSource(String(us), String(rd));
      srcMap[key] = (srcMap[key] ?? 0) + Number(v);
    }
    const srcTotal = Object.values(srcMap).reduce((a, b) => a + b, 0) || 1;

    const body = JSON.stringify({
      range, from: fromLabel, to: toLabel, bucket: bucket === 'toStartOfHour' ? 'hour' : 'day',
      kpis: {
        pageviews: { value: Number(totals[0]?.[0] ?? 0), prev: Number(prev[0]?.[0] ?? 0) },
        visitors:  { value: Number(totals[0]?.[1] ?? 0), prev: Number(prev[0]?.[1] ?? 0) },
        applications: { value: apps.reduce((a, r) => a + Number(r[1]), 0), prev: Number(appsPrev[0]?.[0] ?? 0) },
      },
      series: {
        pageviews: series.map(r => ({ t: String(r[0]), v: Number(r[1]) })),
        visitors:  series.map(r => ({ t: String(r[0]), v: Number(r[2]) })),
        applications: apps.map(r => ({ t: String(r[0]), v: Number(r[1]) })),
      },
      funnel: [
        { label: 'Landing page', count: Number(funnel[0]?.[0] ?? 0) },
        { label: 'Apply page', count: Number(funnel[0]?.[1] ?? 0) },
        { label: 'Application submitted', count: Number(funnel[0]?.[2] ?? 0) },
        { label: 'Call booked', count: Number(funnel[0]?.[3] ?? 0) },
        { label: 'Paid', count: Number(funnel[0]?.[4] ?? 0) },
      ],
      sources: Object.entries(srcMap).sort((a, b) => b[1] - a[1]).slice(0, 8)
        .map(([name, v]) => ({ name, visitors: v, pct: Math.round((v / srcTotal) * 100) })),
      pages: pages.map(r => ({ path: String(r[0] ?? '/'), visitors: Number(r[1]) })),
      devices: devices.map(r => ({ name: String(r[0]), visitors: Number(r[1]) })),
      countries: countries.map(r => ({ name: String(r[0]), visitors: Number(r[1]) })),
      heatmap: heat.map(r => ({ dow: Number(r[0]), hour: Number(r[1]), n: Number(r[2]) })),
      live: live.map(r => ({ event: String(r[0]), url: String(r[1] ?? ''), city: String(r[2] ?? ''), at: String(r[3]) })),
    });
    cache.set(cKey, { at: Date.now(), body });
    return new Response(body, { headers: { 'Content-Type': 'application/json' } });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
};
