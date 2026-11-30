// cal.com webhook for the "AOS Application Call" event: keeps each applicant's stage in MailerLite up to date.
//   Booked or rescheduled  -> aos_status "booked", call_at = the call's date (Johannesburg time)
//   Cancelled              -> back to "qualified" (only if they were "booked")
//   Marked no-show in cal  -> "no_show" (and back to "booked" if the no-show is undone)
// "showed" and "paid" are never overwritten here ("paid" comes from Paystack, "showed" is set by hand).
// Also sends PostHog events (no email or name, just where the person came from) for the funnel.
//
// Setup: in cal.com, Settings -> Developer -> Webhooks (or the event's Webhooks tab), add
//   URL https://lliamhumphrey.com/api/cal-webhook, with a secret, triggers: Booking created, rescheduled,
//   cancelled, no-show updated. Put the same secret in Vercel as CAL_WEBHOOK_SECRET.
const crypto = require('crypto');

const ML_URL = 'https://connect.mailerlite.com/api/subscribers';
const AOS_GROUP_ID = '204422368730285945'; // AoS Waitlist. Keep as a string.
const AOS_EVENT_SLUG = 'aos-application-call';
const POSTHOG_URL = 'https://eu.i.posthog.com/capture/';
const POSTHOG_KEY = 'phc_vLNSCyr3FYD3AZPU4eVvzbecZS5Mhq9vP9QgdUyQWR43'; // Public project key (same as the site).
const LOCKED = ['showed', 'paid']; // Stages a booking change never moves someone out of.

// Read the stream before touching req.body: on Vercel, reading req.body parses (and consumes) it.
async function rawBody(req) {
  const chunks = [];
  try { for await (const c of req) chunks.push(Buffer.from(c)); } catch { /* stream already read */ }
  if (chunks.length) return Buffer.concat(chunks).toString('utf8');
  if (typeof req.body === 'string') return req.body;
  if (Buffer.isBuffer(req.body)) return req.body.toString('utf8');
  return req.body ? JSON.stringify(req.body) : '';
}

function validSignature(body, signature, secret) {
  if (!signature || typeof signature !== 'string') return false;
  const expected = crypto.createHmac('sha256', secret).update(body).digest('hex');
  const a = Buffer.from(expected, 'utf8'), b = Buffer.from(signature.replace(/^sha256=/, ''), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// The call's date in Johannesburg time, as MailerLite wants dates: YYYY-MM-DD.
function sastDate(iso) {
  const d = new Date(iso);
  if (isNaN(d)) return null;
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Johannesburg', year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

async function track(event, distinctId, properties) {
  try {
    await fetch(POSTHOG_URL, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ api_key: POSTHOG_KEY, event, distinct_id: distinctId, properties: { site: 'artofsales', $process_person_profile: false, ...properties } }),
    });
  } catch { /* analytics must never break the booking record */ }
}

module.exports = async function handler(req, res) {
  if (req.method !== 'POST') return res.status(405).end();

  const secret = process.env.CAL_WEBHOOK_SECRET;
  const mlKey = process.env.MAILERLITE_API_KEY;
  if (!secret || !mlKey) {
    console.error('cal-webhook: missing', !secret ? 'CAL_WEBHOOK_SECRET' : 'MAILERLITE_API_KEY');
    return res.status(500).end();
  }

  const body = await rawBody(req);
  if (!validSignature(body, req.headers['x-cal-signature-256'], secret)) return res.status(401).end();

  let evt;
  try { evt = JSON.parse(body); } catch { return res.status(400).end(); }
  const trigger = evt && evt.triggerEvent;
  const p = (evt && evt.payload) || {};

  const isBooking = ['BOOKING_CREATED', 'BOOKING_RESCHEDULED', 'BOOKING_CANCELLED'].includes(trigger);
  const isNoShow = trigger === 'BOOKING_NO_SHOW_UPDATED';
  if (!isBooking && !isNoShow) return res.status(200).end(); // Pings and other triggers: nothing to do.
  // Booking events carry the event type's slug: only Art of Sales application calls count.
  if (isBooking && p.type !== AOS_EVENT_SLUG) return res.status(200).end();

  const attendees = Array.isArray(p.attendees) ? p.attendees : [];
  const people = attendees
    .map((a) => ({ email: String((a && a.email) || '').trim().toLowerCase(), noShow: a && a.noShow }))
    .filter((a) => a.email);
  if (!people.length) return res.status(200).end();
  const ref = String(p.uid || p.bookingUid || 'cal').slice(0, 100);

  const headers = { Authorization: `Bearer ${mlKey}`, 'Content-Type': 'application/json', Accept: 'application/json' };
  try {
    for (const person of people) {
      const found = await fetch(`${ML_URL}/${encodeURIComponent(person.email)}`, { headers });
      if (found.status === 404) {
        // Booked without applying (e.g. someone was sent the cal.com link directly). Nothing to update.
        if (trigger === 'BOOKING_CREATED') await track('aos_call_booked_server', ref, { matched: false });
        continue;
      }
      if (!found.ok) {
        console.error('cal-webhook: MailerLite lookup returned', found.status);
        return res.status(502).end(); // cal.com retries failed webhooks.
      }
      const sub = ((await found.json().catch(() => ({}))) || {}).data || {};
      if (!(Array.isArray(sub.groups) && sub.groups.some((g) => String(g.id) === AOS_GROUP_ID))) continue;
      const f = sub.fields || {};
      const current = f.aos_status || '';
      const fields = {};
      let event = null;

      if (trigger === 'BOOKING_CREATED' || trigger === 'BOOKING_RESCHEDULED') {
        const day = sastDate(p.startTime);
        if (day) fields.call_at = day;
        if (!LOCKED.includes(current)) fields.aos_status = 'booked';
        event = trigger === 'BOOKING_CREATED' ? 'aos_call_booked_server' : 'aos_call_rescheduled';
      } else if (trigger === 'BOOKING_CANCELLED') {
        if (current === 'booked') fields.aos_status = 'qualified';
        event = 'aos_call_cancelled';
      } else if (isNoShow) {
        if (person.noShow === true && !LOCKED.includes(current)) { fields.aos_status = 'no_show'; event = 'aos_no_show'; }
        else if (person.noShow === false && current === 'no_show') fields.aos_status = 'booked';
      }

      if (Object.keys(fields).length) {
        const update = await fetch(ML_URL, { method: 'POST', headers, body: JSON.stringify({ email: person.email, fields }) });
        if (update.status !== 200 && update.status !== 201) {
          console.error('cal-webhook: MailerLite update returned', update.status);
          return res.status(502).end();
        }
      }
      if (event) {
        await track(event, ref, {
          matched: true, signup_source: f.signup_source || null, apply_source: f.apply_source || null,
          current_situation: f.current_situation || null, can_invest: f.can_invest || null,
        });
      }
    }
    return res.status(200).end();
  } catch (err) {
    console.error('cal-webhook: failed', err && err.name);
    return res.status(502).end();
  }
};
