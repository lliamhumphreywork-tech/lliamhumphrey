// Fathom API client (https://api.fathom.ai/external/v1, X-Api-Key). 10 meetings per page, 60 calls a minute
// (30 a minute for requests that include summaries).
const BASE = 'https://api.fathom.ai/external/v1';

export interface FathomMeeting {
  recording_id: number; title: string; meeting_title: string | null; url: string; share_url?: string;
  created_at: string; recording_start_time?: string;
  calendar_invitees?: { name: string | null; email: string | null; is_external: boolean }[];
  default_summary?: { template_name: string | null; markdown_formatted: string | null } | null;
}

export async function listMeetings(key: string, opts: { createdAfter: string; maxPages?: number; cursor?: string }) {
  const items: FathomMeeting[] = [];
  let cursor = opts.cursor;
  let next: string | null = null;
  for (let page = 0; page < (opts.maxPages ?? 3); page++) {
    const url = new URL(`${BASE}/meetings`);
    url.searchParams.set('include_summary', 'true');
    url.searchParams.set('created_after', opts.createdAfter);
    if (cursor) url.searchParams.set('cursor', cursor);
    const res = await fetch(url, { headers: { 'X-Api-Key': key } });
    if (res.status === 429) { await new Promise(r => setTimeout(r, Number(res.headers.get('Retry-After') ?? 5) * 1000)); page--; continue; }
    if (!res.ok) throw new Error(`Fathom ${res.status}`);
    const j = await res.json();
    items.push(...(j.items ?? []));
    next = j.next_cursor ?? null;
    if (!next) break;
    cursor = next;
  }
  return { items, next };
}
