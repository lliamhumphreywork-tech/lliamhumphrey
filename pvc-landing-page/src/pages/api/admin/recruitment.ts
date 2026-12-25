export const prerender = false;
import type { APIRoute } from 'astro';
import { notionQuery, notionPatch, getTitle, getText, getSelect, getMulti, getEmail, getPhone, selectProp, textProp } from '../../../lib/notion';

const DB_ID = import.meta.env.NOTION_RECRUITMENT_DB_ID || '441b402fdc1281559382f09feed59a75';
const ADMIN_KEY = import.meta.env.ADMIN_KEY ?? '';
const STATUSES = ['New', 'Contacted', 'Scoping', 'Matching', 'Placed', 'Not a fit', 'Lost'];

const auth = (req: Request) => ADMIN_KEY !== '' && req.headers.get('x-admin-key') === ADMIN_KEY;
const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

export const GET: APIRoute = async ({ request }) => {
  if (!auth(request)) return res(401, { error: 'Unauthorized' });
  try {
    const rows = await notionQuery(DB_ID, undefined, [{ timestamp: 'created_time', direction: 'descending' }]);
    return res(200, {
      enquiries: rows.map((pg: any) => {
        const p = pg.properties;
        return {
          id: pg.id,
          company: getTitle(p, 'Company'),
          name: getText(p, 'Contact name'),
          email: getEmail(p, 'Email'),
          whatsapp: getPhone(p, 'WhatsApp'),
          website: p['Website']?.url ?? '',
          roles: getMulti(p, 'Roles needed'),
          hires: getSelect(p, 'How many hires'),
          timeline: getSelect(p, 'Timeline'),
          engagement: getSelect(p, 'Engagement'),
          member: getSelect(p, 'PVC member'),
          details: getText(p, 'Details'),
          status: getSelect(p, 'Status') || 'New',
          notes: getText(p, 'Notes'),
          submitted: pg.created_time,
        };
      }),
    });
  } catch (e: any) { return res(502, { error: e.message }); }
};

export const PATCH: APIRoute = async ({ request }) => {
  if (!auth(request)) return res(401, { error: 'Unauthorized' });
  let b: any;
  try { b = await request.json(); } catch { return res(400, { error: 'Invalid JSON' }); }
  if (!b.pageId) return res(400, { error: 'pageId is required' });
  const props: Record<string, any> = {};
  if (b.status != null) {
    if (!STATUSES.includes(b.status)) return res(400, { error: 'Unknown status' });
    props['Status'] = selectProp(b.status);
  }
  if (b.notes != null) props['Notes'] = textProp(String(b.notes).slice(0, 1800));
  if (!Object.keys(props).length) return res(400, { error: 'Nothing to update' });
  try { await notionPatch(b.pageId, props); return res(200, { ok: true }); }
  catch (e: any) { return res(502, { error: e.message }); }
};
