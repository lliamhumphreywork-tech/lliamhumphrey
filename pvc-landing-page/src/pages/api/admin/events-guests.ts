export const prerender = false;
import type { APIRoute } from 'astro';

// Events and their guests, for the Events tab. Guests are CRM rows tagged with an event type, and ONLY event fields
// are returned (no status, revenue, notes, goals or finance), so the events team never sees the rest of the CRM.
const ADMIN_KEY = import.meta.env.ADMIN_KEY ?? '';
const NOTION    = import.meta.env.NOTION_TOKEN ?? '';
const CRM_DB    = '872bd20eee31468f91bed1cd472e157a';
const EVENTS_DB = 'f3347521aa2f40c38dbaf0b3ccb2641a';
const EVENT_TYPES = ['Dinner Applicant', 'CT Mastermind Applicant', 'Cape Town Mastermind', 'VIP Admission', 'General Admission'];
const H = { Authorization: `Bearer ${NOTION}`, 'Content-Type': 'application/json', 'Notion-Version': '2022-06-28' };

async function all(db: string, body: Record<string, unknown> = {}) {
  const out: any[] = []; let cursor: string | undefined;
  do {
    const res = await fetch(`https://api.notion.com/v1/databases/${db}/query`, { method: 'POST', headers: H, body: JSON.stringify({ page_size: 100, start_cursor: cursor, ...body }) });
    if (!res.ok) throw new Error(`Notion ${res.status}`);
    const j = await res.json(); out.push(...j.results); cursor = j.has_more ? j.next_cursor : undefined;
  } while (cursor && out.length < 2000);
  return out;
}
const txt = (p: any) => (p?.title ?? p?.rich_text ?? []).map((t: any) => t.plain_text).join('');

export const GET: APIRoute = async ({ request }) => {
  if (!ADMIN_KEY || request.headers.get('x-admin-key') !== ADMIN_KEY) return new Response('Unauthorized', { status: 401 });
  const ownerView = !request.headers.get('x-admin-role');           // owner requests carry no role header
  try {
    const [events, crm] = await Promise.all([
      all(EVENTS_DB, { sorts: [{ property: 'Date', direction: 'descending' }] }),
      all(CRM_DB, { filter: { or: EVENT_TYPES.map(t => ({ property: 'Type', multi_select: { contains: t } })) } }),
    ]);
    const guests = crm.map(r => { const p = r.properties; return {
      id: r.id, name: txt(p.Name), email: p.Email?.email ?? '', phone: p.Phone?.phone_number ?? '', ig: txt(p.IG), business: txt(p.Business),
      types: (p.Type?.multi_select ?? []).map((t: any) => t.name),
      paid: !!p['Paid?']?.checkbox, payment: p.Payment?.select?.name ?? null, paymentDate: p['Payment Date']?.date?.start ?? null,
      ticketSent: !!p['Ticket Sent?']?.checkbox, confirmed: !!p['Confirmed?']?.checkbox, attended: !!p['Attended?']?.checkbox,
      applied: p['Submission Date']?.date?.start ?? r.created_time,
    }; });
    const evs = events.map(r => { const p = r.properties; return {
      id: r.id, name: txt(p.Name), date: p.Date?.date?.start ?? null, type: p.Type?.select?.name ?? null, status: p.Status?.status?.name ?? null,
      venue: txt(p.Venue), capacity: p.Capacity?.number ?? null, rsvps: p.RSVPs?.number ?? null, attendees: p.Attendees?.number ?? null,
      ticketPrice: p['Ticket Price (R)']?.number ?? null, projectedBudget: p['Projected Budget (R)']?.number ?? null,
      actualCost: ownerView ? (p['Actual Cost (R)']?.number ?? null) : undefined, notes: txt(p.Notes),
    }; });
    const ticket = (t: string) => guests.filter(g => g.types.includes(t));
    const summary = {
      guests: guests.length,
      generalAdmission: { total: ticket('General Admission').length, paid: ticket('General Admission').filter(g => g.paid).length },
      vip: { total: ticket('VIP Admission').length, paid: ticket('VIP Admission').filter(g => g.paid).length },
      attended: guests.filter(g => g.attended).length,
    };
    return new Response(JSON.stringify({ events: evs, guests, summary }), { headers: { 'Content-Type': 'application/json' } });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
};
