export const prerender = false;

import type { APIRoute } from 'astro';
import { waitUntil } from '@vercel/functions';
import { checkRateLimit, getClientIp } from '../../lib/rate-limit';
import { notionCreate, titleProp, textProp, emailProp, phoneProp, selectProp, multiProp } from '../../lib/notion';
import { postWebhook } from '../../lib/slack';

// Recruitment Enquiries database (Notion PVC Dashboard). Override with NOTION_RECRUITMENT_DB_ID if it ever moves.
const DB_ID = import.meta.env.NOTION_RECRUITMENT_DB_ID || '441b402fdc1281559382f09feed59a75';
const SLACK_LEADS_URL = import.meta.env.SLACK_LEADS_URL ?? '';

// Must match the select options in the Notion database exactly.
const ROLES       = ['Setter', 'Closer', 'Editor', 'Developer', 'Ads', 'Designer', 'Operations', 'Other'];
const HIRES       = ['1', '2 to 3', '4 or more', 'Not sure yet'];
const TIMELINES   = ['Now', 'Within a month', 'This quarter', 'Just exploring'];
const ENGAGEMENTS = ['Full-time', 'Contract or freelance', 'Commission only', 'Not sure'];
const MEMBER      = ['Yes', 'No', 'Not sure'];

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

const clean = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const pick = (v: unknown, list: string[]) => (list.includes(String(v)) ? String(v) : '');

function cleanUrl(v: unknown): string {
  const raw = clean(v, 200);
  if (!raw) return '';
  const withProto = /^https?:\/\//i.test(raw) ? raw : 'https://' + raw;
  try { const u = new URL(withProto); return u.hostname.includes('.') ? u.toString() : ''; } catch { return ''; }
}

const PORTAL_KEY = import.meta.env.PORTAL_INTAKE_KEY ?? '';

export const POST: APIRoute = async ({ request }) => {
  const { allowed, retryAfter } = checkRateLimit(getClientIp(request));
  if (!allowed) return json(429, { error: `Too many attempts. Try again in ${retryAfter}s.` });

  let b: any;
  try { b = await request.json(); } catch { return json(400, { error: 'Invalid request.' }); }

  // Honeypot: real people leave this empty. Pretend success so bots move on.
  if (clean(b.website_confirm, 50)) return json(200, { ok: true });

  // The member portal sends a private key: members are already known, so company, WhatsApp and website are optional.
  const fromPortal = !!PORTAL_KEY && request.headers.get('x-portal-key') === PORTAL_KEY;
  const name    = clean(b.name, 120);
  const company = clean(b.company, 120) || (fromPortal ? name : '');
  const email   = clean(b.email, 160).toLowerCase();
  const other   = clean(b.other, 200);
  const details = String(b.details ?? '').trim().slice(0, 1800);
  const roles   = (Array.isArray(b.roles) ? b.roles : []).map((r: unknown) => pick(r, ROLES)).filter(Boolean);

  if (!company || !name) return json(400, { error: 'Please add your name and company.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: 'Please add a valid email address.' });
  if (!roles.length) return json(400, { error: 'Pick at least one role you are hiring for.' });
  if (roles.includes('Other') && !other) return json(400, { error: 'Tell us what other role you need.' });

  const hires = pick(b.hires, HIRES), timeline = pick(b.timeline, TIMELINES);
  const engagement = pick(b.engagement, ENGAGEMENTS), member = pick(b.member, MEMBER);
  const whatsapp = clean(b.whatsapp, 30), website = cleanUrl(b.site);
  if (!whatsapp && !fromPortal) return json(400, { error: 'Please add your WhatsApp number.' });
  if (!website && !fromPortal) return json(400, { error: 'Please add a valid company website.' });

  const props: Record<string, any> = {
    'Company':      titleProp(company),
    'Contact name': textProp(name),
    'Email':        emailProp(email),
    'Roles needed': multiProp([...new Set(roles)] as string[]),
    'Status':       selectProp('New'),
    'Source':       selectProp('Website'),
  };
  if (whatsapp)   props['WhatsApp']       = phoneProp(whatsapp);
  if (website)    props['Website']        = { url: website };
  if (hires)      props['How many hires'] = selectProp(hires);
  if (timeline)   props['Timeline']       = selectProp(timeline);
  if (engagement) props['Engagement']     = selectProp(engagement);
  if (member)     props['PVC member']     = selectProp(member);
  const fullDetails = [other ? `Other role needed: ${other}` : '', details].filter(Boolean).join('\n\n').slice(0, 1900);
  if (fullDetails) props['Details']    = textProp(fullDetails);

  let page: any = null;
  try {
    page = await notionCreate(DB_ID, props);
  } catch (e) {
    console.error('recruitment-enquiry notion error', e);
    return json(502, { error: 'Something went wrong on our side. Please try again in a minute.' });
  }

  if (SLACK_LEADS_URL) {
    const crm = 'https://privatevictoriesclub.com/admin#talent';
    const notionUrl = typeof page?.url === 'string' ? page.url : '';
    const text =
      `<!channel> *New Private Victories Talent enquiry*\n` +
      `*${company}* (${name}) wants: ${[...new Set(roles)].join(', ')}${other ? ` (${other})` : ''}` +
      `${timeline ? `\n*Timeline:* ${timeline}` : ''}${member === 'Yes' ? '\n*PVC member:* yes (hires free)' : ''}` +
      `\n<${crm}|Open in the CRM> for their email, WhatsApp and full brief${notionUrl ? ` (<${notionUrl}|Notion entry>)` : ''}`;
    waitUntil(postWebhook(SLACK_LEADS_URL, text).catch(() => {}));
  }
  return json(200, { ok: true });
};
