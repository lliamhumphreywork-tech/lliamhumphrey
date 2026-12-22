// Instagram API. Newer Meta apps use "Unified login" (Facebook Login for Business) with a
// system-user token, which talks to graph.facebook.com using the Instagram business account id.
// Set IG_API_BASE=https://graph.instagram.com/v23.0 only if you hold an Instagram Login token.
const BASE = (import.meta.env.IG_API_BASE as string | undefined) ?? 'https://graph.facebook.com/v23.0';

export interface IgMedia { id: string; caption?: string; media_type: string; media_product_type?: string; permalink: string; timestamp: string }

async function ig(path: string, token: string, params: Record<string, string> = {}) {
  const url = new URL(path.startsWith('http') ? path : `${BASE}${path}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  url.searchParams.set('access_token', token);
  const res = await fetch(url);
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`IG ${res.status}: ${json?.error?.message ?? 'request failed'}`);
  return json;
}

export async function listMedia(token: string, userId: string, max = 500): Promise<IgMedia[]> {
  const out: IgMedia[] = [];
  let next: string | null = null;
  let page = await ig(`/${userId}/media`, token, { fields: 'id,caption,media_type,media_product_type,permalink,timestamp', limit: '50' });
  for (;;) {
    out.push(...(page.data ?? []));
    next = page.paging?.next ?? null;
    if (!next || out.length >= max) break;
    page = await ig(next, token);
  }
  return out.slice(0, max);
}

// Metric support differs by format, so try the full set and step down
const METRIC_SETS = [
  'views,reach,likes,comments,shares,saved,profile_visits,follows',
  'views,reach,likes,comments,shares,saved',
  'reach,likes,comments,shares,saved',
  'reach',
];
export async function mediaInsights(id: string, token: string): Promise<Record<string, number>> {
  for (const metric of METRIC_SETS) {
    try {
      const r = await ig(`/${id}/insights`, token, { metric });
      const out: Record<string, number> = {};
      for (const m of r.data ?? []) out[m.name] = Number(m.values?.[0]?.value ?? m.total_value?.value ?? 0);
      return out;
    } catch { /* try the next, smaller set */ }
  }
  return {};
}

// Account level numbers for one day (Instagram only keeps ~90 days of these)
export async function accountDay(userId: string, token: string, day: string) {
  const since = Math.floor(Date.parse(`${day}T00:00:00+02:00`) / 1000), until = since + 86400;
  const get = async (metric: string) => {
    try {
      const r = await ig(`/${userId}/insights`, token, { metric, period: 'day', metric_type: 'total_value', since: String(since), until: String(until) });
      return Number(r.data?.[0]?.total_value?.value ?? 0);
    } catch { return null; }
  };
  const [profileVisits, linkTaps] = await Promise.all([get('profile_views'), get('profile_links_taps')]);
  let followers: number | null = null;
  try { followers = Number((await ig(`/${userId}`, token, { fields: 'followers_count' })).followers_count ?? 0); } catch { /* ignore */ }
  return { profileVisits, linkTaps, followers };
}

// Only for Instagram Login tokens (60 days). System-user tokens never expire, so no refresh is needed.
export async function refreshToken(token: string) {
  return ig('https://graph.instagram.com/refresh_access_token', token, { grant_type: 'ig_refresh_token' });
}
