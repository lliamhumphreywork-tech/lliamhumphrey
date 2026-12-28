export const prerender = false;
import type { APIRoute } from 'astro';

const NOTION_TOKEN = import.meta.env.NOTION_TOKEN;
const NOTION_MEMBERS_DB_ID = import.meta.env.NOTION_MEMBERS_DB_ID ?? 'd7f078c6-fd75-4feb-aba1-6d5d41d5c956';
const ADMIN_KEY = import.meta.env.ADMIN_KEY;

function auth(req: Request) {
  return ADMIN_KEY !== '' && req.headers.get('x-admin-key') === ADMIN_KEY;
}

function parseMember(page: any) {
  const p = page.properties;
  const getText  = (k: string) => (p[k]?.rich_text ?? []).map((t: any) => t.plain_text).join('');
  const getTitle = (k: string) => (p[k]?.title     ?? []).map((t: any) => t.plain_text).join('');

  return {
    id:         page.id,
    n:          getTitle('Member') || getTitle('Name') || getTitle('Full Name'),
    b:          getText('Business') || getText('Company'),
    r:          p['Revenue Stage']?.select?.name ?? p['Revenue']?.select?.name ?? p['Stage']?.select?.name ?? '',
    i:          getText('IG') || getText('Instagram'),
    p:          p['Phone']?.phone_number ?? '',
    e:          p['Email']?.email ?? getText('Email'),
    status:     p['Payment Status']?.select?.name ?? p['Status']?.select?.name ?? '',
    tier:       p['Tier']?.select?.name ?? p['Ticket']?.select?.name ?? '',
    notes:      getText('Status Notes') || getText('Notes'),
    bottleneck: getText('Current Bottleneck'),
    goal:       getText('Goal (3 months)'),
    result:     getText('Result'),
    sealedGoal: getText('Sealed Goal'),
    sealWhy:    getText('Seal Why'),
    sealConsent: !!p['Seal Consent']?.checkbox,
    sealedOn:   p['Sealed On']?.date?.start ?? '',
    opensOn:    p['Opens On']?.date?.start ?? '',
    sealResult: p['Seal Result']?.select?.name ?? '',
    waitingOnReply: !!p['Waiting on reply']?.checkbox,
    waitingUntil: p['Waiting until']?.date?.start ?? '',
    connection: getText('Connection Made'),
    action:     getText('Action Taken'),
    checkin:    p['Last Check-in']?.date?.start ?? '',
    since:      p['Member Since']?.date?.start ?? p['Date']?.date?.start ?? page.created_time?.slice(0, 10) ?? '',
    url:        page.url,
  };
}

const ALLOWED_STATUSES = ['Paying', 'Trial / new pricing', 'Outstanding', 'Team / Partner', 'Not continuing'];
const PAGE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$|^[0-9a-f]{32}$/i;

export const PATCH: APIRoute = async ({ request }) => {
  if (!auth(request)) return new Response('Unauthorized', { status: 401 });

  let body: any;
  try { body = await request.json(); } catch {
    return new Response('Invalid JSON', { status: 400 });
  }

  const { pageId, status, sealResult, waitingOnReply, waitingUntil } = body;
  if (!pageId || !PAGE_ID_RE.test(pageId)) return new Response('Invalid pageId', { status: 400 });
  const props: Record<string, any> = {};
  if (sealResult !== undefined) {
    if (!['Hit', 'Partly', 'Missed', ''].includes(sealResult)) return new Response('Invalid result', { status: 400 });
    props['Seal Result'] = sealResult ? { select: { name: sealResult } } : { select: null };
  }
  if (waitingOnReply !== undefined) {
    props['Waiting on reply'] = { checkbox: waitingOnReply === true };
    if (waitingOnReply !== true) props['Waiting until'] = { date: null };
  }
  if (waitingUntil !== undefined) {
    if (waitingUntil !== '' && !/^\d{4}-\d{2}-\d{2}$/.test(waitingUntil)) return new Response('Invalid date', { status: 400 });
    props['Waiting until'] = waitingUntil ? { date: { start: waitingUntil } } : { date: null };
  }
  if (status !== undefined || (sealResult === undefined && waitingOnReply === undefined && waitingUntil === undefined)) {
    if (!status || !ALLOWED_STATUSES.includes(status)) return new Response('Invalid status', { status: 400 });
    props['Payment Status'] = { select: { name: status } };
  }

  const res = await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
    method: 'PATCH',
    headers: {
      'Authorization': `Bearer ${NOTION_TOKEN}`,
      'Content-Type': 'application/json',
      'Notion-Version': '2022-06-28',
    },
    body: JSON.stringify({ properties: props }),
  });

  if (!res.ok) {
    const text = await res.text();
    return new Response(JSON.stringify({ error: text }), { status: res.status, headers: { 'Content-Type': 'application/json' } });
  }

  return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
};

export const GET: APIRoute = async ({ request }) => {
  if (!auth(request)) return new Response('Unauthorized', { status: 401 });

  const all: any[] = [];
  let cursor: string | undefined;

  do {
    const body: any = { page_size: 100 };
    if (cursor) body.start_cursor = cursor;
    const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_MEMBERS_DB_ID}/query`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${NOTION_TOKEN}`,
        'Content-Type': 'application/json',
        'Notion-Version': '2022-06-28',
      },
      body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!res.ok) return new Response(JSON.stringify(data), { status: res.status });
    all.push(...(data.results ?? []).map(parseMember));
    cursor = data.has_more ? data.next_cursor : undefined;
  } while (cursor);

  return new Response(JSON.stringify(all), {
    headers: { 'Content-Type': 'application/json' },
  });
};
