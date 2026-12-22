export const prerender = false;
import type { APIRoute } from 'astro';

// Writes for the Events tab (events team and ops). Costs are editable; payment status is not.
const ADMIN_KEY = import.meta.env.ADMIN_KEY ?? '';
const NOTION    = import.meta.env.NOTION_TOKEN ?? '';
const CRM = '872bd20eee31468f91bed1cd472e157a', EVENTS = 'f3347521aa2f40c38dbaf0b3ccb2641a';
const MILESTONES = '43eb402fdc12816f8187cbedc50f8c0d', LOG = '43eb402fdc1281c39708cd860ad601bd';
const TIERS = ['Headliner', 'Pop-up'], CITIES = ['Joburg', 'Cape Town', 'Drakensberg', 'Other'], OWNERS = ['Lliam', 'Imani'], MS_STATUS = ['Not started', 'In progress', 'Done'], BY = ['Lliam', 'Imani', 'Other'];
const ISO = /^\d{4}-\d{2}-\d{2}$/;
const dateOrNull = (v: any) => { if (v == null || v === '') return null; if (!ISO.test(String(v))) throw new Error('Bad date'); return String(v); };
const rt = (v: any, n = 1900) => [{ text: { content: String(v ?? '').slice(0, n) } }];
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
  if (f === 'dates') { const st = dateOrNull(v?.start), en = dateOrNull(v?.end); return { Date: { date: st ? (en && en > st ? { start: st, end: en } : { start: st }) : null } }; }
  if (f === 'tentative') { const st = dateOrNull(v?.start), en = dateOrNull(v?.end); return { 'Tentative window': { date: st ? (en && en > st ? { start: st, end: en } : { start: st }) : null } }; }
  if (f === 'tier') { if (v && !TIERS.includes(v)) throw new Error('Bad tier'); return { Tier: { select: v ? { name: v } : null } }; }
  if (f === 'city') { if (v && !CITIES.includes(v)) throw new Error('Bad city'); return { City: { select: v ? { name: v } : null } }; }
  if (f === 'duration') return { 'Duration (days)': { number: v === '' || v == null ? null : Math.max(1, Math.min(60, Number(v))) } };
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
      for (const f of ['date', 'type', 'venue', 'capacity', 'ticketPrice', 'tier', 'city', 'duration']) if (b[f] !== undefined && b[f] !== '') Object.assign(props, eventProps(f, b[f]));
      if (b.dates?.start) Object.assign(props, eventProps('dates', b.dates));
      if (b.tentative?.start) Object.assign(props, eventProps('tentative', b.tentative));
      const r = await fetch('https://api.notion.com/v1/pages', { method: 'POST', headers: H, body: JSON.stringify({ parent: { database_id: EVENTS }, properties: props }) });
      if (!r.ok) return json({ error: `Notion ${r.status}` }, 502);
      audit('new_event'); return json({ ok: true });
    }
    if (b.action === 'new-milestone') {
      if (!(await inDb(b.eventId, EVENTS))) return json({ error: 'Not an event' }, 403);
      const title = String(b.title ?? '').trim(); if (!title) return json({ error: 'Add a title' }, 400);
      const props: Record<string, unknown> = { Milestone: { title: rt(title, 200) }, Event: { relation: [{ id: b.eventId }] }, Status: { select: { name: 'Not started' } } };
      const due = dateOrNull(b.due); if (due) props.Due = { date: { start: due } };
      if (b.owner) { if (!OWNERS.includes(b.owner)) return json({ error: 'Bad owner' }, 400); props.Owner = { select: { name: b.owner } }; }
      const r = await fetch('https://api.notion.com/v1/pages', { method: 'POST', headers: H, body: JSON.stringify({ parent: { database_id: MILESTONES }, properties: props }) });
      if (!r.ok) return json({ error: `Notion ${r.status}` }, 502);
      audit('new_milestone', { eventId: b.eventId }); return json({ ok: true });
    }
    if (b.action === 'edit-milestone') {
      if (!(await inDb(b.id, MILESTONES))) return json({ error: 'Not a milestone' }, 403);
      let props: Record<string, unknown>;
      if (b.field === 'status') { if (!MS_STATUS.includes(b.value)) return json({ error: 'Bad status' }, 400); props = { Status: { select: { name: b.value } } }; }
      else if (b.field === 'owner') { if (b.value && !OWNERS.includes(b.value)) return json({ error: 'Bad owner' }, 400); props = { Owner: { select: b.value ? { name: b.value } : null } }; }
      else if (b.field === 'due') { const d = dateOrNull(b.value); props = { Due: { date: d ? { start: d } : null } }; }
      else if (b.field === 'title') { const t = String(b.value ?? '').trim(); if (!t) return json({ error: 'Add a title' }, 400); props = { Milestone: { title: rt(t, 200) } }; }
      else return json({ error: 'Field not editable' }, 400);
      const r = await fetch(`https://api.notion.com/v1/pages/${b.id}`, { method: 'PATCH', headers: H, body: JSON.stringify({ properties: props }) });
      if (!r.ok) return json({ error: `Notion ${r.status}` }, 502);
      audit('edit_milestone', { id: b.id, field: b.field }); return json({ ok: true });
    }
    if (b.action === 'new-log') {
      if (!(await inDb(b.eventId, EVENTS))) return json({ error: 'Not an event' }, 403);
      const note = String(b.note ?? '').trim(); if (!note) return json({ error: 'Write a note' }, 400);
      const role = request.headers.get('x-admin-role') ?? 'owner';
      const by = BY.includes(b.by) ? b.by : role === 'imani' ? 'Imani' : role === 'owner' ? 'Lliam' : 'Other';
      const on = dateOrNull(b.on) ?? new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 10);
      const r = await fetch('https://api.notion.com/v1/pages', { method: 'POST', headers: H, body: JSON.stringify({ parent: { database_id: LOG }, properties: { Note: { title: rt(note, 1900) }, Event: { relation: [{ id: b.eventId }] }, 'Logged on': { date: { start: on } }, By: { select: { name: by } } } }) });
      if (!r.ok) return json({ error: `Notion ${r.status}` }, 502);
      audit('new_log', { eventId: b.eventId }); return json({ ok: true });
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
