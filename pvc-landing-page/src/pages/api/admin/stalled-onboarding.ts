export const prerender = false;
import type { APIRoute } from 'astro';
import { notionQuery } from '../../../lib/notion';

const ADMIN_KEY  = import.meta.env.ADMIN_KEY ?? '';
const NOTION_CRM = '872bd20eee31468f91bed1cd472e157a';
const NOTION_MI  = 'd7f078c6-fd75-4feb-aba1-6d5d41d5c956';

function auth(req: Request) {
  return ADMIN_KEY !== '' && req.headers.get('x-admin-key') === ADMIN_KEY;
}

function daysSince(isoDate: string): number {
  return Math.floor((Date.now() - new Date(isoDate).getTime()) / 86_400_000);
}

export const GET: APIRoute = async ({ request }) => {
  if (!auth(request)) return new Response('Unauthorized', { status: 401 });

  let pages: any[];
  try {
    pages = await notionQuery(NOTION_CRM, {
      or: [
        { property: 'Onboarding Stalled', checkbox: { equals: true } },
      ],
    });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message }), { status: 500 });
  }

  // Also fetch MI records to check form completion
  let miPages: any[] = [];
  try {
    miPages = await notionQuery(NOTION_MI, {});
  } catch { /* non-fatal */ }

  // Build a quick lookup: lowercase first name → formDone
  const formByFirstName: Record<string, boolean> = {};
  for (const mi of miPages) {
    const name = (mi.properties['Member']?.title ?? []).map((t: any) => t.plain_text).join('');
    const firstName = name.split(' ')[0].toLowerCase();
    if (firstName) {
      formByFirstName[firstName] = mi.properties['Onboarding Form Complete']?.checkbox === true;
    }
  }

  const stalled = pages.map(p => {
    const props = p.properties;
    const name  = (props['Name']?.title ?? []).map((t: any) => t.plain_text).join('');
    const email = props['Email']?.email ?? '';
    const paymentDate = props['Payment Date']?.date?.start ?? '';
    const callBooked  = props['Onboarding Call Booked']?.checkbox === true;
    const firstName   = name.split(' ')[0].toLowerCase();
    const formDone    = formByFirstName[firstName] ?? false;

    return {
      name,
      email,
      callBooked,
      formDone,
      daysSincePayment: paymentDate ? daysSince(paymentDate) : null,
    };
  }).sort((a, b) => (b.daysSincePayment ?? 0) - (a.daysSincePayment ?? 0));

  return new Response(JSON.stringify({ stalled }), {
    headers: { 'Content-Type': 'application/json' },
  });
};
