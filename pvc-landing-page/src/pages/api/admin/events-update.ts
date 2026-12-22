export const prerender = false;
import type { APIRoute } from 'astro';

// Writes for the Events tab (events team and ops). Costs are editable; payment status is not.
const ADMIN_KEY = import.meta.env.ADMIN_KEY ?? '';
const NOTION    = import.meta.env.NOTION_TOKEN ?? '';
const CRM = '872bd20eee31468f91bed1cd472e157a', EVENTS = 'f3347521aa2f40c38dbaf0b3ccb2641a';
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const H = { Authorization: `Bearer ${NOTION}`, 'Content-Type': 'application/json', 'Notion-Version': '2022-06-28' };
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });
const STATUS = ['Planning', 'Confirmed', 'Live', 'Done', 'Cancelled'], TYPES = ['Mastermind', 'Dinner', 'Workshop', 'Summit', 'Other'];
const NUMBERS: Record<string, string> = { capacity: 'Capacity', rsvps: 'RSVPs', attendees: 'Attendees', ticketPrice: 'Ticket Price (R)', projectedBudget: 'Projected Budget (R)', actualCost: 'Actual Cost (R)' };
const GUEST_BOXES: Record<string, string> = { confirmed: 'Confirmed?', attended: 'Attended?', ticketSent: 'Ticket Sent?' };

async function inDb(id: string, db: string) {
  if (!ID_RE.test(id)) return false;
  const r = await fetch(`https://api.notion.com/v1/pages/${id}`, { headers: H });
  const j = await r.json().catch(() => ({}));
  return r.ok && String(j.parent?.database_id ?? '').replace(/-/g, '') === db;
}
function eventProps(f: string, v: any): Record<string, unknown> {
  if (NUMBERS[f]) return { [NUMBERS[f]]: { number: v === '' || v == null ? null : Number(v) } };
  if (f === 'name') return { Name: { title: [{ text: { content: String(v ?? '').slice(0, 200) } }] } };
  if (f === 'venue') return { Venue: { rich_text: [{ text: { content: String(v ?? '').slice(0, 300) } }] } };
  if (f === 'notes') return { Notes: { rich_text: [{ text: { content: String(v ?? '').slice(0, 1900) } }] } };
  if (f === 'date') return { Date: { date: v ? { start: String(v) } : null } };
  if (f === 'status') { if (!STATUS.includes(v)) throw new Error('Bad status'); return { Status: { status: { name: v } } }; }
  if (f === 'type') { if (!TYPES.includes(v)) throw new Error('Bad type'); return { Type: { select: { name: v } } }; }
  throw new Error('Field not editable');
}

export const POST: APIRoute = async ({ request }) => {
  if (!ADMIN_KEY || request.headers.get('x-admin-key') !== ADMIN_KEY) return json({ error: 'Unauthorized' }, 401);
  const b = await request.json().catch(() => ({}));
  const by = request.headers.get('x-admin-email') ?? 'owner';
  const audit = (action: string, x: object = {}) => console.log(JSON.stringify({ audit: true, action, by, role: request.headers.get('x-admin-role') ?? 'owner', ...x }));
  try {
    if (b.action === 'edit-event') {
      if (!(await inDb(b.id, EVENTS))) return json({ error: 'Not an event' }, 403);
      const r = await fetch(`https://api.notion.com/v1/pages/${b.id}`, { method: 'PATCH', headers: H, body: JSON.stringify({ properties: eventProps(b.field, b.value) }) });
      if (!r.ok) return json({ error: `Notion ${r.status}` }, 502);
      audit('edit_event', { id: b.id, field: b.field }); return json({ ok: true });
    }
    if (b.action === 'new-event') {
      const props: Record<string, unknown> = { Name: { title: [{ text: { content: String(b.name ?? '').slice(0, 200) || 'New event' } }] }, Status: { status: { name: 'Planning' } } };
      for (const f of ['date', 'type', 'venue', 'capacity', 'ticketPrice']) if (b[f] !== undefined && b[f] !== '') Object.assign(props, eventProps(f, b[f]));
      const r = await fetch('https://api.notion.com/v1/pages', { method: 'POST', headers: H, body: JSON.stringify({ parent: { database_id: EVENTS }, properties: props }) });
      if (!r.ok) return json({ error: `Notion ${r.status}` }, 502);
      audit('new_event'); return json({ ok: true });
    }
    if (b.action === 'guest') {
      if (!GUEST_BOXES[b.field]) return json({ error: 'Field not editable' }, 400);
      if (!(await inDb(b.id, CRM))) return json({ error: 'Not a guest' }, 403);
      const r = await fetch(`https://api.notion.com/v1/pages/${b.id}`, { method: 'PATCH', headers: H, body: JSON.stringify({ properties: { [GUEST_BOXES[b.field]]: { checkbox: !!b.value } } }) });
      if (!r.ok) return json({ error: `Notion ${r.status}` }, 502);
      audit('edit_guest', { id: b.id, field: b.field }); return json({ ok: true });
    }
    return json({ error: 'Unknown action' }, 400);
  } catch (e: any) { return json({ error: e.message }, 400); }
};
