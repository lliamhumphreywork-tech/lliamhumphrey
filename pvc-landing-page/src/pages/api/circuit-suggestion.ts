export const prerender = false;

import type { APIRoute } from 'astro';
import { waitUntil } from '@vercel/functions';
import { checkRateLimit, getClientIp } from '../../lib/rate-limit';
import { notionQuery, notionCreate, notionPatch, titleProp, textProp, emailProp, selectProp, getText } from '../../lib/notion';
import { postWebhook } from '../../lib/slack';
import { cleanSource } from '../../lib/circuit';
import { enrollContact } from '../../lib/brevo';

// A pop-up idea from the "Suggest a pop-up" card on /circuit, without filling in the full application.
// It lands in the Circuit Applications database as an unfinished row (Status "Partial") with the idea in "Pop-up ideas",
// so the team can see it in the admin Circuit tab and follow up.
const DB_ID = import.meta.env.NOTION_CIRCUIT_DB_ID || '444b402f-dc12-81ff-8c56-d999db543f9f';
const SLACK_LEADS_URL = import.meta.env.SLACK_LEADS_URL ?? '';
// Brevo list "Circuit ideas": people who suggested a pop-up. Override with BREVO_LIST_CIRCUIT_IDEAS if it ever moves.
const BREVO_LIST_IDEAS = Number(import.meta.env.BREVO_LIST_CIRCUIT_IDEAS || 28);
const DRY_RUN = (import.meta.env.CIRCUIT_DRY_RUN ?? process.env.CIRCUIT_DRY_RUN) === '1';

const json = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const clean = (v: unknown, max: number) => String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

export const POST: APIRoute = async ({ request }) => {
  const { allowed, retryAfter } = checkRateLimit(getClientIp(request));
  if (!allowed) return json(429, { error: `Too many attempts. Try again in ${retryAfter}s.` });

  let b: any;
  try { b = await request.json(); } catch { return json(400, { error: 'Invalid request.' }); }

  // Honeypot: real people leave this empty. Pretend success so bots move on.
  if (clean(b.website_confirm, 50)) return json(200, { ok: true });

  const idea = clean(b.idea, 300);
  const name = clean(b.name, 120);
  const email = clean(b.email, 160).toLowerCase();
  const { source, tag } = cleanSource(b.src);

  if (!idea) return json(400, { error: 'Tell us your idea first.' });
  if (!name) return json(400, { error: 'Please add your name.' });
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json(400, { error: 'Please add a valid email address.' });

  if (DRY_RUN) { console.log('[circuit-suggestion:DRY_RUN]', JSON.stringify({ name, email, idea, source })); return json(200, { ok: true, dryRun: true }); }

  try {
    const existing = await notionQuery(DB_ID, { property: 'Email', email: { equals: email } });
    const row = existing[0];
    if (row) {
      // Same person again: keep what they told us before and add the new idea
      const before = getText(row.properties, 'Pop-up ideas');
      const merged = before ? `${before} | ${idea}` : idea;
      await notionPatch(row.id, { 'Pop-up ideas': textProp(merged.slice(0, 1900)) });
    } else {
      await notionCreate(DB_ID, {
        'Name': titleProp(name), 'Email': emailProp(email), 'Pop-up ideas': textProp(idea),
        'Source': selectProp(source), 'Source tag': textProp(tag), 'Status': selectProp('Partial'),
      });
    }
    if (SLACK_LEADS_URL) {
      waitUntil(postWebhook(SLACK_LEADS_URL, `*Circuit pop-up suggestion from ${name}*\n${idea}\n*Source:* ${source}`).catch(() => {}));
    }
    // Also save them in Brevo so the Circuit emails reach them. Never blocks the suggestion.
    const parts = name.split(' ');
    waitUntil(enrollContact(email, { FIRSTNAME: parts[0] ?? '', LASTNAME: parts.slice(1).join(' '), CIRCUIT_POPUP_IDEA: idea, CIRCUIT_SOURCE: source }, [BREVO_LIST_IDEAS])
      .catch((e: any) => console.error('circuit-suggestion brevo error', e?.message)));
    return json(200, { ok: true });
  } catch (e) {
    console.error('circuit-suggestion error', e);
    return json(502, { error: 'Something went wrong on our side. Please try again in a minute.' });
  }
};
