export const prerender = false;
import type { APIRoute } from 'astro';
import { listMeetings, type FathomMeeting } from '../../../lib/fathom';
import { classifyCall, redact } from '../../../lib/call-insights';

// Fathom -> Content HQ > Call Insights. Application, onboarding and sales calls only, with phone numbers,
// emails and money figures stripped before anything reaches Notion.
//   GET/POST /api/admin/fathom-sync                          calls from the last 3 days (daily cron)
//   .../fathom-sync?backfill=1                               everything since 1 Jul, up to 25 new calls per run (also automatic while the table is nearly empty)
const ADMIN_KEY = import.meta.env.ADMIN_KEY ?? '';
const CRON_SECRET = import.meta.env.CRON_SECRET ?? '';
const FATHOM = import.meta.env.FATHOM_API_KEY ?? '';
const NOTION = import.meta.env.NOTION_TOKEN ?? '';
const CALLS_DB = '43eb402f-dc12-815f-b1e0-d07cc91752fb';
const CRM_DB = '872bd20eee31468f91bed1cd472e157a';
const H = { Authorization: `Bearer ${NOTION}`, 'Content-Type': 'application/json', 'Notion-Version': '2022-06-28' };
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });

async function notion(path: string, method: string, body?: unknown) {
  const res = await fetch(`https://api.notion.com/v1${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`Notion ${res.status}: ${(await res.text()).slice(0, 160)}`);
  return res.json();
}

async function crmByEmail(email: string) {
  const r = await notion(`/databases/${CRM_DB}/query`, 'POST', { filter: { property: 'Email', email: { equals: email } }, page_size: 2 });
  return r.results ?? [];
}

// Markdown from Fathom -> plain paragraphs, redacted
function toBlocks(md: string) {
  return redact(md).split('\n').map(l => l.replace(/^[#>*\-\s]+/, '').replace(/\*\*/g, '').trim()).filter(Boolean).slice(0, 90)
    .map(l => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: l.slice(0, 1900) } }] } }));
}

async function importOne(m: FathomMeeting): Promise<'created' | 'exists' | 'skipped'> {
  const type = classifyCall(m.title) ?? classifyCall(m.meeting_title ?? '');
  if (!type) return 'skipped';
  const seen = await notion(`/databases/${CALLS_DB}/query`, 'POST', { filter: { property: 'Fathom link', url: { equals: m.url } }, page_size: 1 });
  if (seen.results?.length) return 'exists';

  const summary = m.default_summary?.markdown_formatted ?? '';
  const props: Record<string, any> = {
    Call: { title: [{ text: { content: m.title.slice(0, 200) } }] },
    Date: { date: { start: (m.recording_start_time ?? m.created_at).slice(0, 10) } },
    'Call type': { select: { name: type } },
    'Fathom link': { url: m.url },
    Summary: { rich_text: [{ text: { content: redact(summary).replace(/[#*]/g, '').replace(/\s+/g, ' ').trim().slice(0, 1900) } }] },
  };
  // Link to the CRM when exactly one outside invitee matches a CRM email
  const external = (m.calendar_invitees ?? []).filter(i => i.is_external && i.email).map(i => i.email!.toLowerCase());
  if (external.length === 1) {
    const rows = await crmByEmail(external[0]);
    if (rows.length === 1) {
      props['Person in CRM'] = { relation: [{ id: rows[0].id }] };
      if (rows[0].properties?.['Paid?']?.checkbox) props.Outcome = { select: { name: 'Joined' } };
    }
  }
  await notion('/pages', 'POST', { parent: { database_id: CALLS_DB }, properties: props, children: toBlocks(summary) });
  return 'created';
}

async function run(request: Request): Promise<Response> {
  const bearer = !!CRON_SECRET && request.headers.get('authorization') === `Bearer ${CRON_SECRET}`;
  if (!bearer && (!ADMIN_KEY || request.headers.get('x-admin-key') !== ADMIN_KEY)) return json({ error: 'Unauthorized' }, 401);
  if (!FATHOM) return json({ configured: false, message: 'Set FATHOM_API_KEY to turn the Fathom sync on' });

  const p = new URL(request.url).searchParams;
  // Backfill by request, or automatically while Call Insights is nearly empty (so one press of Run starts the history)
  let backfill = p.get('backfill') === '1';
  if (!backfill) {
    const have = await notion(`/databases/${CALLS_DB}/query`, 'POST', { page_size: 10 }).catch(() => null);
    if (have && (have.results ?? []).length < 10) backfill = true;
  }
  const createdAfter = backfill ? '2026-07-01T00:00:00Z' : new Date(Date.now() - 3 * 864e5).toISOString();
  const counts = { created: 0, exists: 0, skipped: 0 };
  try {
    const started = Date.now();
    const { items, next } = await listMeetings(FATHOM, { createdAfter, maxPages: backfill ? 8 : 2, cursor: p.get('cursor') ?? undefined });
    for (const m of items) {
      if (counts.created >= 25 || Date.now() - started > 45_000) return json({ ok: true, counts, done: false, next: p.get('cursor') ?? null, note: 'Time or batch limit reached, run again' });
      counts[await importOne(m)]++;
    }
    return json({ ok: true, counts, done: !next, next });
  } catch (e: any) { return json({ ok: false, error: e.message, counts }, 500); }
}
export const GET: APIRoute = ({ request }) => run(request);
export const POST: APIRoute = ({ request }) => run(request);
