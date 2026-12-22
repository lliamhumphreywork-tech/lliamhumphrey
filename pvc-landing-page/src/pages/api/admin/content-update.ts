export const prerender = false;
import type { APIRoute } from 'astro';

// Writes for the Content tab. Each action touches one known table and only the fields listed here.
//   edit-post  : Angle, Hook, ICP fit, Goal, Status (and Post title)
//   new-post   : adds an idea to the board
//   new-win / edit-win : Wins Library (consent can only be changed by the owner or ops)
//   new-icp / edit-icp : ICP versions
const ADMIN_KEY = import.meta.env.ADMIN_KEY ?? '';
const NOTION    = import.meta.env.NOTION_TOKEN ?? '';
const DB = {
  posts: '43eb402fdc1281a0af6ac094ee118d33', wins: '43eb402fdc12814190bfe80a839f8339', icp: '43eb402fdc12816c8210eff0801d5ae9',
};
const OPTIONS: Record<string, string[]> = {
  Angle: ['Member win', 'Building PVC', 'Philosophy', 'Event', 'Lifestyle', 'Networking depth'],
  'ICP fit': ['Dream member', 'Core (R20k+ founder)', 'Broad'],
  Goal: ['Awareness', 'Apply', 'Event sales'],
  Status: ['Idea', 'Scripted', 'Filmed', 'Editing', 'Scheduled', 'Posted'],
  'Where it happened': ['Cape Town Mastermind', 'Founding Dinner', 'Community', 'Intro', 'Other'],
  Author: ['Lliam', 'Odyssey', 'Merged'],
  'ICP Status': ['Draft', 'Active', 'Superseded'],
};
const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const H = { Authorization: `Bearer ${NOTION}`, 'Content-Type': 'application/json', 'Notion-Version': '2022-06-28' };
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });
const rt = (v: unknown, n = 1900) => ({ rich_text: [{ text: { content: String(v ?? '').slice(0, n) } }] });
const sel = (field: string, v: unknown) => {
  if (v === '' || v == null) return { select: null };
  if (!OPTIONS[field]?.includes(String(v))) throw new Error('Not a valid option');
  return { select: { name: String(v) } };
};

async function inDb(id: string, db: string) {
  if (!ID_RE.test(id)) return false;
  const r = await fetch(`https://api.notion.com/v1/pages/${id}`, { headers: H });
  const j = await r.json().catch(() => ({}));
  return r.ok && String(j.parent?.database_id ?? '').replace(/-/g, '') === db;
}
const patch = (id: string, properties: unknown) => fetch(`https://api.notion.com/v1/pages/${id}`, { method: 'PATCH', headers: H, body: JSON.stringify({ properties }) });

export const POST: APIRoute = async ({ request }) => {
  if (!ADMIN_KEY || request.headers.get('x-admin-key') !== ADMIN_KEY) return json({ error: 'Unauthorized' }, 401);
  const role = request.headers.get('x-admin-role') ?? 'owner';
  const by = request.headers.get('x-admin-email') ?? 'owner';
  const b = await request.json().catch(() => ({}));
  const audit = (action: string, extra: object = {}) => console.log(JSON.stringify({ audit: true, action, by, role, ...extra }));

  try {
    switch (b.action) {
      case 'edit-post': {
        if (!(await inDb(b.id, DB.posts))) return json({ error: 'Not a post' }, 403);
        const f = b.field; let prop: Record<string, unknown>;
        if (f === 'Hook') prop = { Hook: rt(b.value, 500) };
        else if (f === 'Post') prop = { Post: { title: [{ text: { content: String(b.value ?? '').slice(0, 200) } }] } };
        else if (['Angle', 'ICP fit', 'Goal', 'Status'].includes(f)) prop = { [f]: sel(f, b.value) };
        else return json({ error: 'Field not editable' }, 400);
        const r = await patch(b.id, prop); if (!r.ok) return json({ error: `Notion ${r.status}` }, 502);
        audit('edit_post', { id: b.id, field: f }); return json({ ok: true });
      }
      case 'new-post': {
        const props: Record<string, unknown> = {
          Post: { title: [{ text: { content: String(b.title ?? '').slice(0, 200) || 'New idea' } }] },
          Status: { select: { name: 'Idea' } }, Platform: { select: { name: 'Instagram' } },
        };
        for (const f of ['Angle', 'ICP fit', 'Goal']) if (b[f]) props[f] = sel(f, b[f]);
        if (b.Hook) props.Hook = rt(b.Hook, 500);
        const r = await fetch('https://api.notion.com/v1/pages', { method: 'POST', headers: H, body: JSON.stringify({ parent: { database_id: DB.posts }, properties: props }) });
        if (!r.ok) return json({ error: `Notion ${r.status}` }, 502);
        audit('new_post'); return json({ ok: true });
      }
      case 'new-win': {
        const props: Record<string, unknown> = {
          Win: { title: [{ text: { content: String(b.win ?? '').slice(0, 200) || 'New win' } }] },
          Member: rt(b.member, 200), Story: rt(b.story), Consent: { checkbox: false },
        };
        if (b.where) props['Where it happened'] = sel('Where it happened', b.where);
        const r = await fetch('https://api.notion.com/v1/pages', { method: 'POST', headers: H, body: JSON.stringify({ parent: { database_id: DB.wins }, properties: props }) });
        if (!r.ok) return json({ error: `Notion ${r.status}` }, 502);
        audit('new_win'); return json({ ok: true });
      }
      case 'edit-win': {
        if (!(await inDb(b.id, DB.wins))) return json({ error: 'Not a win' }, 403);
        let prop: Record<string, unknown>;
        if (b.field === 'Win') prop = { Win: { title: [{ text: { content: String(b.value ?? '').slice(0, 200) } }] } };
        else if (b.field === 'Member') prop = { Member: rt(b.value, 200) };
        else if (b.field === 'Story') prop = { Story: rt(b.value) };
        else if (b.field === 'Where it happened') prop = { 'Where it happened': sel('Where it happened', b.value) };
        else if (b.field === 'Consent') {
          if (role !== 'owner' && role !== 'ops') return json({ error: 'Only Lliam or ops can confirm consent' }, 403);
          prop = { Consent: { checkbox: !!b.value }, 'Consent date': { date: b.value ? { start: new Date().toISOString().slice(0, 10) } : null } };
        } else return json({ error: 'Field not editable' }, 400);
        const r = await patch(b.id, prop); if (!r.ok) return json({ error: `Notion ${r.status}` }, 502);
        audit('edit_win', { id: b.id, field: b.field }); return json({ ok: true });
      }
      case 'new-icp': {
        const props: Record<string, unknown> = {
          Version: { title: [{ text: { content: String(b.version ?? '').slice(0, 200) || 'New version' } }] },
          Author: sel('Author', b.author || (role === 'odyssey' ? 'Odyssey' : 'Lliam')), Status: sel('ICP Status', 'Draft'),
          Date: { date: { start: new Date().toISOString().slice(0, 10) } },
        };
        const children = String(b.body ?? '').split('\n').filter((l: string) => l.trim()).slice(0, 80).map((l: string) => ({
          object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: l.slice(0, 1900) } }] },
        }));
        const r = await fetch('https://api.notion.com/v1/pages', { method: 'POST', headers: H, body: JSON.stringify({ parent: { database_id: DB.icp }, properties: props, children }) });
        if (!r.ok) return json({ error: `Notion ${r.status}` }, 502);
        audit('new_icp'); return json({ ok: true });
      }
      case 'edit-icp': {
        if (!(await inDb(b.id, DB.icp))) return json({ error: 'Not an ICP version' }, 403);
        let prop: Record<string, unknown>;
        if (b.field === 'Status') prop = { Status: sel('ICP Status', b.value) };
        else if (b.field === 'Version') prop = { Version: { title: [{ text: { content: String(b.value ?? '').slice(0, 200) } }] } };
        else return json({ error: 'Field not editable' }, 400);
        const r = await patch(b.id, prop); if (!r.ok) return json({ error: `Notion ${r.status}` }, 502);
        audit('edit_icp', { id: b.id, field: b.field }); return json({ ok: true });
      }
      default: return json({ error: 'Unknown action' }, 400);
    }
  } catch (e: any) { return json({ error: e.message }, 400); }
};
