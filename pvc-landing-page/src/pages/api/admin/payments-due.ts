export const prerender = false;
import type { APIRoute } from 'astro';
import { notionPatch } from '../../../lib/notion';

const ADMIN_KEY = import.meta.env.ADMIN_KEY ?? '';
const PAGE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$|^[0-9a-f]{32}$/i;

// Owner only (the Home tab). POST { pageId } clears the "Payment Due" date and amount once the money has come in.
// The payment itself is logged by the normal Paystack flow, so this only removes the reminder.
export const POST: APIRoute = async ({ request }) => {
  if (!ADMIN_KEY || request.headers.get('x-admin-key') !== ADMIN_KEY) return new Response('Unauthorized', { status: 401 });
  let body: any;
  try { body = await request.json(); } catch { return new Response('Invalid JSON', { status: 400 }); }
  if (!body?.pageId || !PAGE_ID_RE.test(body.pageId)) return new Response('Invalid pageId', { status: 400 });
  try {
    await notionPatch(body.pageId, { 'Payment Due': { date: null }, 'Payment Due Amount': { number: null } });
    return new Response(JSON.stringify({ ok: true }), { headers: { 'Content-Type': 'application/json' } });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message }), { status: 502, headers: { 'Content-Type': 'application/json' } });
  }
};
