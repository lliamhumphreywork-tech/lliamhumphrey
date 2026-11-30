// Art of Sales payment handler. Art of Sales shares PVC's Paystack account, and Paystack allows one webhook URL,
// which stays https://privatevictoriesclub.com/api/paystack-webhook. That webhook recognises Art of Sales payments
// (pvc-landing-page/src/lib/artofsales-payment.ts) and forwards them here untouched, with Paystack's signature.
// Do NOT point Paystack's webhook setting at this URL: PVC payments would stop being processed.
//
// On a successful payment: finds the payer in MailerLite by email; if they're in the AoS Waitlist group, sets
// aos_status to "paid" and adds the amount to cash_collected. Also sends an "aos_paid" event to PostHog
// (no email or name, just amount and where the person came from) so the funnel runs from visit to cash.
//
// Setup: PAYSTACK_SECRET_KEY in this project's Vercel env, the SAME live secret key the PVC project uses.
const crypto = require('crypto');

const ML_URL = 'https://connect.mailerlite.com/api/subscribers';
const AOS_GROUP_ID = '204422368730285945'; // AoS Waitlist. Keep as a string.
const POSTHOG_URL = 'https://eu.i.posthog.com/capture/';
const POSTHOG_KEY = 'phc_vLNSCyr3FYD3AZPU4eVvzbecZS5Mhq9vP9QgdUyQWR43'; // Public project key (same as the site).
const MAX_REFS = 900; // paystack_refs is a text field; keep the most recent references within this length.

// Read the exact bytes Paystack sent: the signature is computed over the raw body.
// Read the stream before touching req.body: on Vercel, reading req.body parses (and consumes) it.
async function rawBody(req) {
  const chunks = [];
  try { for await (const c of req) chunks.push(Buffer.from(c)); } catch { /* stream already read */ }
  if (chunks.length) return Buffer.concat(chunks).toString('utf8');
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  // Body was already parsed by the platform. Paystack sends compact JSON, so this matches what they signed
  // (it's the method Paystack's own docs use).
  return req.body ? JSON.stringify(req.body) : '';
}

function validSignature(body, signature, secret) {
  if (!signature || typeof signature !== 'string') return false;
  const expected = crypto.createHmac('sha512', secret).update(body).digest('hex');
  const a = Buffer.from(expected, 'utf8'), b = Buffer.from(signature, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

async function track(event, distinctId, properties) {
  try {
    await fetch(POSTHOG_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: POSTHOG_KEY, event, distinct_id: distinctId, properties: { site: 'artofsales', $process_person_profile: false, ...properties } }),
    });
  } catch { /* analytics must never break the payment record */ }
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  const secret = process.env.PAYSTACK_SECRET_KEY;
  const mlKey = process.env.MAILERLITE_API_KEY;
  if (!secret || !mlKey) {
    console.error('paystack-webhook: missing', !secret ? 'PAYSTACK_SECRET_KEY' : 'MAILERLITE_API_KEY');
    return res.status(500).end(); // Paystack retries, so nothing is lost once the key is added.
  }

  const body = await rawBody(req);
  if (!validSignature(body, req.headers['x-paystack-signature'], secret)) return res.status(401).end();

  let evt;
  try { evt = JSON.parse(body); } catch { return res.status(400).end(); }
  // Only successful payments matter here; acknowledge everything else so Paystack stops sending it.
  if (!evt || evt.event !== 'charge.success' || !evt.data) return res.status(200).end();

  const d = evt.data;
  const reference = String(d.reference || '').replace(/,/g, '').slice(0, 100);
  const email = String((d.customer && d.customer.email) || '').trim().toLowerCase();
  const currency = String(d.currency || '');
  const amount = Math.round(Number(d.amount) || 0) / 100; // Paystack amounts are in cents.
  if (!reference || !email || !amount) return res.status(200).end();

  const headers = { Authorization: `Bearer ${mlKey}`, 'Content-Type': 'application/json', Accept: 'application/json' };
  try {
    const found = await fetch(`${ML_URL}/${encodeURIComponent(email)}`, { headers });
    if (found.status === 404) {
      // Paid with an email that isn't on the AoS list (or it's not an AoS payment). Match it by hand in Paystack.
      await track('aos_paid', reference, { amount, currency, matched: false });
      return res.status(200).end();
    }
    if (!found.ok) {
      console.error('paystack-webhook: MailerLite lookup returned', found.status);
      return res.status(502).end(); // Paystack will retry.
    }
    const sub = ((await found.json().catch(() => ({}))) || {}).data || {};
    const inAos = Array.isArray(sub.groups) && sub.groups.some((g) => String(g.id) === AOS_GROUP_ID);
    if (!inAos) return res.status(200).end(); // Not an Art of Sales person: leave them alone.

    const f = sub.fields || {};
    const refs = String(f.paystack_refs || '').split(',').filter(Boolean);
    if (refs.includes(reference)) return res.status(200).end(); // Already counted (Paystack retries and resends).

    refs.push(reference);
    let refList = refs.join(',');
    while (refList.length > MAX_REFS && refs.length > 1) { refs.shift(); refList = refs.join(','); }

    const total = Math.round(((Number(f.cash_collected) || 0) + amount) * 100) / 100;
    const update = await fetch(ML_URL, {
      method: 'POST', headers,
      body: JSON.stringify({ email, fields: { aos_status: 'paid', cash_collected: total, paystack_refs: refList } }),
    });
    if (update.status !== 200 && update.status !== 201) {
      console.error('paystack-webhook: MailerLite update returned', update.status);
      return res.status(502).end(); // Paystack will retry; the reference check stops double counting.
    }

    await track('aos_paid', reference, {
      amount, currency, matched: true, first_payment: refs.length === 1,
      signup_source: f.signup_source || null, apply_source: f.apply_source || null,
      current_situation: f.current_situation || null, age_range: f.age_range || null,
    });
    return res.status(200).end();
  } catch (err) {
    console.error('paystack-webhook: failed', err && err.name);
    return res.status(502).end();
  }
};
