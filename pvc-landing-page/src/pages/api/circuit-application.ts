export const prerender = false;

import type { APIRoute } from 'astro';
import { waitUntil } from '@vercel/functions';
import { checkRateLimit, getClientIp } from '../../lib/rate-limit';
import { notionQuery, notionCreate, notionPatch, titleProp, textProp, emailProp, phoneProp, selectProp, multiProp, getMulti, getSelect } from '../../lib/notion';
import { postWebhook } from '../../lib/slack';
import { cleanSource } from '../../lib/circuit';
import { enrollContact } from '../../lib/brevo';

// Circuit Applications database (Notion PVC Dashboard). Separate from membership applications on purpose,
// so the events funnel is counted apart. Override with NOTION_CIRCUIT_DB_ID if it ever moves.
const DB_ID = import.meta.env.NOTION_CIRCUIT_DB_ID || '444b402f-dc12-81ff-8c56-d999db543f9f';
const SLACK_LEADS_URL = import.meta.env.SLACK_LEADS_URL ?? '';
// Brevo lists: everyone who finishes the form goes on "Circuit applicants"; revenue of R20k a month or more also goes on "Circuit R20k+".
const BREVO_LIST_CIRCUIT = Number(import.meta.env.BREVO_LIST_CIRCUIT || 26);
const BREVO_LIST_CIRCUIT_R20K = Number(import.meta.env.BREVO_LIST_CIRCUIT_R20K || 27);
// Preview switch: validates and shows what would be saved, writes nothing, sends nothing. Never set in production.
const DRY_RUN = (import.meta.env.CIRCUIT_DRY_RUN ?? process.env.CIRCUIT_DRY_RUN) === '1';

// Must match the select options in the Notion database exactly.
const STOPS  = ['Johannesburg (March)', 'Drakensberg (June)', 'Safari (Oct/Nov)', 'All of them'];
const REVENUE = ['R0 – R20k/month', 'R20k – R50k/month', 'R50k – R100k/month', 'R100k – R250k/month', 'R250k – R500k/month', 'R500k+/month'];
const POPUPS = ['Run club', 'Padel and coffee', 'Cape Town pop-up'];
const MEMBER = ['Yes', 'No'];

// Saves the applicant in Brevo with their answers as contact attributes. Never blocks or fails the application: Notion is the record.
async function saveToBrevo(a: { name: string; email: string; whatsapp: string; instagram: string; doing: string; member: string; revenue: string; stops: string[]; popups: string[]; popupIdea: string; about: string; source: string }) {
  try {
    const parts = a.name.split(' ');
    const lists = [BREVO_LIST_CIRCUIT, ...(a.revenue && a.revenue !== REVENUE[0] ? [BREVO_LIST_CIRCUIT_R20K] : [])];
    await enrollContact(a.email, {
      FIRSTNAME: parts[0] ?? '', LASTNAME: parts.slice(1).join(' '),
      CIRCUIT_WHATSAPP: a.whatsapp, CIRCUIT_INSTAGRAM: a.instagram, CIRCUIT_DOING: a.doing,
      CIRCUIT_PVC_MEMBER: a.member, CIRCUIT_REVENUE: a.revenue,
      CIRCUIT_HEADLINERS: a.stops.join(', '), CIRCUIT_POPUPS: a.popups.join(', '),
      CIRCUIT_POPUP_IDEA: a.popupIdea, CIRCUIT_ABOUT: a.about.slice(0, 1000), CIRCUIT_SOURCE: a.source,
    }, lists);
  } catch (e) { console.error('circuit-application brevo error', e); }
}

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const clean = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);
const pickMany = (v: unknown, list: string[]) => [...new Set((Array.isArray(v) ? v : []).map(String).filter(x => list.includes(x)))];

export const POST: APIRoute = async ({ request }) => {
  const { allowed, retryAfter } = checkRateLimit(getClientIp(request));
  if (!allowed) return json(429, { error: `Too many attempts. Try again in ${retryAfter}s.` });

  let b: any;
  try { b = await request.json(); } catch { return json(400, { error: 'Invalid request.' }); }

  // Honeypot: real people leave this empty. Pretend success so bots move on.
  if (clean(b.website_confirm, 50)) return json(200, { ok: true });

  const name = clean(b.name, 120);
  const email = clean(b.email, 160).toLowerCase();
  const whatsapp = clean(b.whatsapp, 30);
  const instagram = clean(b.instagram, 60).replace(/^@/, '');
  const doing = clean(b.doing, 200);
  const about = String(b.about ?? '').trim().slice(0, 1000);
  const member = MEMBER.includes(String(b.member)) ? String(b.member) : '';
  const revenue = REVENUE.includes(String(b.revenue)) ? String(b.revenue) : '';
  const popupIdea = String(b.popupIdea ?? '').trim().slice(0, 300);
  const stops = pickMany(b.stops, STOPS);
  const popups = pickMany(b.popups, POPUPS);
  const { source, tag } = cleanSource(b.src);

  // Step 1 of the form: keep the contact details so unfinished applications can be followed up. No alerts, no counts.
  if (b.partial === true) {
    if (!name) return json(400, { error: 'Please add your name.' });
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: 'Please add a valid email address.' });
    if (!whatsapp) return json(400, { error: 'Please add your WhatsApp number.' });
    if (!instagram) return json(400, { error: 'Please add your Instagram handle.' });
    if (DRY_RUN) { console.log('[circuit:DRY_RUN:partial]', JSON.stringify({ name, email, source, tag })); return json(200, { ok: true, dryRun: true, partial: true }); }
    try {
      const have = await notionQuery(DB_ID, { property: 'Email', email: { equals: email } });
      if (have.length) return json(200, { ok: true, partial: true });
      await notionCreate(DB_ID, {
        'Name': titleProp(name), 'Email': emailProp(email), 'WhatsApp': phoneProp(whatsapp), 'Instagram': textProp(instagram),
        'Source': selectProp(source), 'Source tag': textProp(tag), 'Status': selectProp('Partial'),
      });
      return json(200, { ok: true, partial: true });
    } catch (e) { console.error('circuit-application partial error', e); return json(200, { ok: true, partial: true }); }
  }

  if (!name) return json(400, { error: 'Please add your name.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: 'Please add a valid email address.' });
  if (!whatsapp) return json(400, { error: 'Please add your WhatsApp number.' });
  if (!instagram) return json(400, { error: 'Please add your Instagram handle.' });
  if (!doing) return json(400, { error: 'Tell us what you are building.' });
  if (!member) return json(400, { error: 'Let us know if you are a PVC member.' });
  if (!revenue) return json(400, { error: 'Pick the band that fits your business best.' });
  if (!stops.length && !popups.length && !popupIdea) return json(400, { error: 'Pick at least one thing you want to hear about, or suggest a pop-up.' });

  const props: Record<string, any> = {
    'Name': titleProp(name),
    'Email': emailProp(email),
    'WhatsApp': phoneProp(whatsapp),
    'What they do': textProp(doing),
    'PVC member': selectProp(member),
    'Revenue band': selectProp(revenue),
    'Stops': multiProp(stops),
    'Pop-ups': multiProp(popups),
    'Source': selectProp(source),
    'Source tag': textProp(tag),
    'Status': selectProp('Waitlist'), // everyone who applies is on the waitlist to hear March details first
  };
  if (instagram) props['Instagram'] = textProp(instagram);
  if (about) props['About them'] = textProp(about);
  if (popupIdea) props['Pop-up ideas'] = textProp(popupIdea);

  if (DRY_RUN) {
    console.log('[circuit:DRY_RUN]', JSON.stringify({ name, email, member, revenue, stops, popups, popupIdea, source, tag }));
    return json(200, { ok: true, dryRun: true, source, waitlist: true });
  }

  try {
    // One row per person: a second application from the same email updates the first instead of inflating the numbers
    const existing = await notionQuery(DB_ID, { property: 'Email', email: { equals: email } });
    const row = existing[0];
    const wasPartial = !!row && getSelect(row.properties, 'Status') === 'Partial';
    if (row && !wasPartial) {
      const mergedStops = [...new Set([...getMulti(row.properties, 'Stops'), ...stops])];
      const mergedPopups = [...new Set([...getMulti(row.properties, 'Pop-ups'), ...popups])];
      await notionPatch(row.id, { ...props, 'Stops': multiProp(mergedStops), 'Pop-ups': multiProp(mergedPopups), 'Source': undefined, 'Source tag': undefined, 'Status': undefined });
      waitUntil(saveToBrevo({ name, email, whatsapp, instagram, doing, member, revenue, stops: mergedStops, popups: mergedPopups, popupIdea, about, source }));
      return json(200, { ok: true, waitlist: true, returning: true });
    }
    // A finished application upgrades its own partial row (no duplicate), and counts as a new application
    let page: any = row;
    if (wasPartial) await notionPatch(row.id, { ...props, 'Source': undefined, 'Source tag': undefined });
    else page = await notionCreate(DB_ID, props);
    waitUntil(saveToBrevo({ name, email, whatsapp, instagram, doing, member, revenue, stops, popups, popupIdea, about, source }));
    if (SLACK_LEADS_URL) {
      const text =
        `*New Circuit application: ${name}*${member === 'Yes' ? ' (PVC member, priority)' : ''}\n` +
        `Revenue: ${revenue}\n` +
        `${doing}\n` +
        `*Wants to hear about:* ${[...stops, ...popups].join(', ') || 'not specified'}\n` +
        `${popupIdea ? `*Pop-up idea:* ${popupIdea}\n` : ''}` +
        `*Source:* ${source}${tag && tag !== source ? ` (${tag})` : ''}` +
        `${typeof page?.url === 'string' ? `\n<${page.url}|Notion entry>` : ''}`;
      waitUntil(postWebhook(SLACK_LEADS_URL, text).catch(() => {}));
    }
    return json(200, { ok: true, waitlist: true });
  } catch (e) {
    console.error('circuit-application error', e);
    return json(502, { error: 'Something went wrong on our side. Please try again in a minute.' });
  }
};
