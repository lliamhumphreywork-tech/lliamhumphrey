export const prerender = false;
import type { APIRoute } from 'astro';
import { FORMS, fetchSubmissions, readSubmission, isTestEmail } from '../../../lib/tally';
import { normalizeSource } from '../../../lib/traffic-source';

// Tally -> CRM: fills "Heard about us" and "Source detail" from application tags and the "How did you hear" answers,
// matched by email. Only empty fields are filled, so nothing typed by hand is overwritten.
//   GET/POST /api/admin/source-sync            (weekly cron, or press Run)
const ADMIN_KEY = import.meta.env.ADMIN_KEY ?? '';
const CRON_SECRET = import.meta.env.CRON_SECRET ?? '';
const TALLY = import.meta.env.TALLY_API_KEY ?? '';
const NOTION = import.meta.env.NOTION_TOKEN ?? '';
const CRM_DB = '872bd20eee31468f91bed1cd472e157a';
const H = { Authorization: `Bearer ${NOTION}`, 'Content-Type': 'application/json', 'Notion-Version': '2022-06-28' };
const json = (o: unknown, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { 'Content-Type': 'application/json' } });

// Free text or a cleaned source -> one of the select options on the CRM
function heardOption(raw: string, tagged = false): string | null {
  const t = raw.toLowerCase();
  if (!t) return null;
  if (/story|stories/.test(t) && /insta|ig/.test(t)) return 'Instagram story';
  if (/tiktok|tik tok/.test(t)) return 'TikTok';
  if (/youtube|youtu\.be/.test(t)) return 'YouTube';
  if (/reel|post|feed|carousel/.test(t) && /insta|ig|reel|post|feed/.test(t)) return 'Instagram post';
  if (/insta|^ig$|\big\b/.test(t)) return tagged ? 'Instagram (bio link)' : 'Instagram';
  if (/google|search|chatgpt/.test(t)) return 'Google';
  if (/facebook|^fb$/.test(t)) return 'Facebook';
  if (/friend|referr|word of mouth|told me|girlfriend|boyfriend|brother|sister|colleague|member|guest speaker|conrad|lliam/.test(t)) return 'Friend or member';
  if (/event|dinner|mastermind/.test(t)) return 'Event';
  return 'Other';
}

async function notion(path: string, method: string, body?: unknown) {
  const res = await fetch(`https://api.notion.com/v1${path}`, { method, headers: H, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`Notion ${res.status}: ${(await res.text()).slice(0, 160)}`);
  return res.json();
}

async function run(request: Request): Promise<Response> {
  const bearer = !!CRON_SECRET && request.headers.get('authorization') === `Bearer ${CRON_SECRET}`;
  if (!bearer && (!ADMIN_KEY || request.headers.get('x-admin-key') !== ADMIN_KEY)) return json({ error: 'Unauthorized' }, 401);
  if (!TALLY) return json({ configured: false, message: 'Set TALLY_API_KEY to turn this sync on' });

  try {
    // 1. What each person told us, earliest first-touch wins
    const found = new Map<string, { heard: string; detail: string; at: string }>();
    const note = (email: string, heard: string | null, detail: string, at: string) => {
      if (!email || !heard || isTestEmail(email)) return;
      const cur = found.get(email);
      if (!cur || Date.parse(at) < Date.parse(cur.at)) found.set(email, { heard, detail, at });
    };
    for (const [name, id] of [['Membership application', FORMS.membership], ['Founding Dinner form', FORMS.foundingDinner], ['Cape Town Mastermind form', FORMS.capeTown]] as const) {
      const form = await fetchSubmissions(TALLY, id);
      for (const s of form.submissions) {
        const r = readSubmission(form, s);
        const day = r.at.slice(0, 10);
        const utm = r.hidden.utm_source ?? '', ref = r.hidden.referrer ?? '';
        if (name === 'Membership application' && (utm || ref)) {
          const src = normalizeSource(utm, ref);
          const parts = [utm && `utm_source=${utm}`, r.hidden.utm_medium && `utm_medium=${r.hidden.utm_medium}`, ref && `referrer=${ref}`].filter(Boolean).join(', ');
          note(r.email, src === 'Direct' ? null : heardOption(src, !!utm), `${name} ${day}: ${parts}`, r.at);
        } else if (r.heard) {
          note(r.email, heardOption(r.heard), `${name} ${day}: "${r.heard.slice(0, 80)}"`, r.at);
        }
      }
    }

    // 2. Match to the CRM and fill only what is empty
    let cursor: string | undefined, matched = 0, written = 0, already = 0;
    do {
      const page = await notion(`/databases/${CRM_DB}/query`, 'POST', { page_size: 100, start_cursor: cursor, filter: { property: 'Email', email: { is_not_empty: true } } });
      for (const row of page.results ?? []) {
        const email = String(row.properties?.Email?.email ?? '').toLowerCase();
        const hit = found.get(email);
        if (!hit) continue;
        matched++;
        const hasHeard = !!row.properties?.['Heard about us']?.select, hasDetail = (row.properties?.['Source detail']?.rich_text ?? []).length > 0;
        if (hasHeard && hasDetail) { already++; continue; }
        if (written >= 60) continue;
        const props: Record<string, any> = {};
        if (!hasHeard) props['Heard about us'] = { select: { name: hit.heard } };
        if (!hasDetail) props['Source detail'] = { rich_text: [{ text: { content: hit.detail.slice(0, 1900) } }] };
        await notion(`/pages/${row.id}`, 'PATCH', { properties: props });
        written++;
      }
      cursor = page.has_more ? page.next_cursor : undefined;
    } while (cursor);
    return json({ ok: true, people: found.size, matched, written, alreadyFilled: already, more: written >= 60 ? 'Run again for the rest' : undefined });
  } catch (e: any) { return json({ ok: false, error: e.message }, 500); }
}
export const GET: APIRoute = ({ request }) => run(request);
export const POST: APIRoute = ({ request }) => run(request);
