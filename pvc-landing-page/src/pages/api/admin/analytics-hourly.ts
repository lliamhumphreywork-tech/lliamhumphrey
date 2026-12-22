export const prerender = false;
import type { APIRoute } from 'astro';

// Hourly site counts (South Africa time) straight from PostHog, for the post-lift analysis.
// GET /api/admin/analytics-hourly?from=YYYY-MM-DD&to=YYYY-MM-DD  (inclusive, max 200 days)
const POSTHOG_KEY  = import.meta.env.POSTHOG_API_KEY ?? '';
const POSTHOG_HOST = 'https://eu.posthog.com';
const PROJECT_ID   = '230565';
const ADMIN_KEY    = import.meta.env.ADMIN_KEY ?? '';
const TZ           = 'Africa/Johannesburg';
const DATE_RE      = /^\d{4}-\d{2}-\d{2}$/;

export const GET: APIRoute = async ({ request }) => {
  if (!ADMIN_KEY || request.headers.get('x-admin-key') !== ADMIN_KEY) {
    return new Response('Unauthorized', { status: 401 });
  }
  const url  = new URL(request.url);
  const to   = url.searchParams.get('to')   ?? new Date().toISOString().slice(0, 10);
  const from = url.searchParams.get('from') ?? new Date(Date.now() - 7 * 864e5).toISOString().slice(0, 10);
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) return new Response('Bad dates', { status: 400 });
  if ((Date.parse(to) - Date.parse(from)) / 864e5 > 200) return new Response('Range too long', { status: 400 });

  // Generic $pageview on the PVC host so history reaches back to 22 Jul (the custom page_viewed event only starts 25 Oct)
  const HOST = `properties.$host IN ('privatevictoriesclub.com', 'www.privatevictoriesclub.com')`;
  const query = `
    SELECT toStartOfHour(toTimeZone(timestamp, '${TZ}')) AS hr,
           countIf(event = '$pageview' AND ${HOST} AND properties.$pathname NOT IN ('/apply') AND properties.$pathname NOT LIKE '/admin%' AND properties.$pathname NOT LIKE '/members%') AS site_visits,
           countIf(event = '$pageview' AND ${HOST} AND properties.$pathname = '/apply') AS apply_visits,
           countIf(event = 'application_submitted') AS applications,
           countIf(event = '$pageview' AND ${HOST} AND (properties.$utm_source IN ('ig', 'instagram') OR properties.$referring_domain LIKE '%instagram%')) AS instagram_visits
    FROM events
    WHERE event IN ('$pageview', 'application_submitted')
      AND toTimeZone(timestamp, '${TZ}') >= toDateTime('${from} 00:00:00', '${TZ}')
      AND toTimeZone(timestamp, '${TZ}') <  toDateTime('${to} 00:00:00', '${TZ}') + toIntervalDay(1)
    GROUP BY hr ORDER BY hr LIMIT 10000`;

  const res = await fetch(`${POSTHOG_HOST}/api/projects/${PROJECT_ID}/query/`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${POSTHOG_KEY}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: { kind: 'HogQLQuery', query } }),
  });
  if (!res.ok) {
    return new Response(JSON.stringify({ error: `PostHog ${res.status}` }), { status: 502, headers: { 'Content-Type': 'application/json' } });
  }
  const data = await res.json();
  const hours = (data.results ?? []).map((r: any[]) => ({
    hour: String(r[0]), siteVisits: Number(r[1]), applyVisits: Number(r[2]),
    applications: Number(r[3]), instagramVisits: Number(r[4]),
  }));
  return new Response(JSON.stringify({ timezone: TZ, from, to, hours }), { headers: { 'Content-Type': 'application/json' } });
};
