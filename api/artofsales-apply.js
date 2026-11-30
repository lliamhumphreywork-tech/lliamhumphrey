// Art of Sales call application: saves the answers to the person's MailerLite subscriber (creating them if new,
// and adding them to the AoS Waitlist group) and decides whether they can book a call.
// Qualification rules (agreed 2026-11-30): under 18 can't book; "Not right now" on investing can't book.
// The API key is read from the MAILERLITE_API_KEY environment variable and never leaves the server.
const { isIP } = require('net');

const ML_URL = 'https://connect.mailerlite.com/api/subscribers';
const GROUP_ID = '204422368730285945'; // AoS Waitlist. Keep as a string: it's too long for a JS number.

const AGE = ['Under 18', '18 to 24', '25 to 34', '35 or older'];
const SITUATION = ['Studying', 'Employed full-time', 'Employed part-time or freelancing', 'Between jobs'];
const HOURS = ['Under 5', '5 to 10', '10 to 20', '20+'];
const INVEST = ['Yes, I\'m ready', 'Yes, with a payment plan', 'Not right now'];

// Statuses set later in the funnel (by hand in MailerLite, or by booking/payment webhooks). A new application
// never overwrites these, so re-applying can't push someone back a stage.
const LATER_STATUSES = ['booked', 'showed', 'no_show', 'paid'];

const WHATSAPP_RE = /^\+?\d{9,15}$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_NAME = 50;
const MAX_EMAIL = 254;
const MIN_WHY = 10;
const MAX_WHY = 600;
const MAX_SOURCE = 100;
const cleanSource = (v) => v.replace(/\s+/g, '-').replace(/[^A-Za-z0-9._~+\/-]/g, '').slice(0, MAX_SOURCE) || 'direct';

// Best-effort rate limit per IP. It lives in the function instance's memory, so it resets on cold starts.
const rateMap = new Map();
const RATE_LIMIT = 5;
const RATE_WINDOW = 60_000;
function isRateLimited(ip) {
  const now = Date.now();
  const entry = rateMap.get(ip);
  if (!entry || now > entry.reset) {
    rateMap.set(ip, { count: 1, reset: now + RATE_WINDOW });
    return false;
  }
  entry.count += 1;
  return entry.count > RATE_LIMIT;
}

const str = (v) => (typeof v === 'string' ? v.trim() : '');
const fail = (res, status, error) => res.status(status).json({ ok: false, error });

// Returns the list of reasons someone can't book; empty means qualified.
function disqualifiers({ age, invest }) {
  const reasons = [];
  if (age === 'Under 18') reasons.push('under_18');
  if (invest === 'Not right now') reasons.push('cant_invest');
  return reasons;
}

module.exports = async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', 'https://lliamhumphrey.com');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') return fail(res, 405, 'Method not allowed.');

  const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
  if (isRateLimited(ip)) return fail(res, 429, 'Too many attempts. Try again in a minute.');

  let body = req.body || {};
  if (typeof body === 'string') {
    try { body = JSON.parse(body); } catch { return fail(res, 400, 'Invalid request.'); }
  }

  // Honeypot: bots fill the hidden field. Pretend it worked, don't show the calendar, and do nothing.
  if (str(body.website)) return res.status(200).json({ ok: true, qualified: false });

  const name = str(body.name);
  const email = str(body.email).toLowerCase();
  const whatsapp = str(body.whatsapp).replace(/[\s()-]/g, '');
  const age = str(body.age_range);
  const situation = str(body.current_situation);
  const hours = str(body.hours_per_week);
  const why = str(body.why_now).replace(/\s+/g, ' ');
  const invest = str(body.can_invest);
  const source = cleanSource(str(body.apply_source));

  if (!name) return fail(res, 400, 'Add your first name.');
  if (name.length > MAX_NAME) return fail(res, 400, 'That name is too long.');
  if (!email || email.length > MAX_EMAIL || !EMAIL_RE.test(email)) return fail(res, 400, 'Enter a valid email address.');
  if (!WHATSAPP_RE.test(whatsapp)) return fail(res, 400, 'Check your WhatsApp number, e.g. +27 82 123 4567.');
  if (!AGE.includes(age)) return fail(res, 400, 'Pick your age range.');
  if (!SITUATION.includes(situation)) return fail(res, 400, 'Pick what describes you right now.');
  if (!HOURS.includes(hours)) return fail(res, 400, 'Pick how many hours a week you could give this.');
  if (why.length < MIN_WHY) return fail(res, 400, 'Tell me a little more about why now.');
  if (why.length > MAX_WHY) return fail(res, 400, 'Keep your answer under 600 characters.');
  if (!INVEST.includes(invest)) return fail(res, 400, 'Pick an answer about investing.');
  if (body.consent !== true) return fail(res, 400, 'Tick the box to agree to messages about your application.');

  const apiKey = process.env.MAILERLITE_API_KEY;
  if (!apiKey) {
    console.error('artofsales-apply: MAILERLITE_API_KEY is not set');
    return fail(res, 500, 'Something went wrong. Try again later.');
  }
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' };

  const reasons = disqualifiers({ age, invest });
  const qualified = reasons.length === 0;

  const fields = {
    name, whatsapp,
    age_range: age, current_situation: situation, hours_per_week: hours, why_now: why, can_invest: invest,
    apply_source: source,
    applied_at: new Date().toISOString().slice(0, 10),
    aos_status: qualified ? 'qualified' : 'not_qualified',
  };

  try {
    // Don't move someone who has already booked, shown up or paid back to "qualified".
    const existing = await fetch(`${ML_URL}/${encodeURIComponent(email)}`, { headers });
    if (existing.ok) {
      const data = await existing.json().catch(() => ({}));
      const current = data && data.data && data.data.fields && data.data.fields.aos_status;
      if (LATER_STATUSES.includes(current)) delete fields.aos_status;
    }

    const subscriber = { email, fields, groups: [GROUP_ID] };
    if (existing.status === 404) {
      // New to the list: record the opt-in (UTC time and a valid IP only). Never logged.
      subscriber.opted_in_at = new Date().toISOString().slice(0, 19).replace('T', ' ');
      if (isIP(ip)) subscriber.optin_ip = ip;
    }

    const mlRes = await fetch(ML_URL, { method: 'POST', headers, body: JSON.stringify(subscriber) });
    // 201 = new subscriber, 200 = existing subscriber updated. Both are fine.
    if (mlRes.status === 200 || mlRes.status === 201) {
      return res.status(200).json({ ok: true, qualified, reasons });
    }
    // Log the status only: the response body can echo the subscriber's details.
    console.error('artofsales-apply: MailerLite returned', mlRes.status);
    return fail(res, 502, 'Something went wrong. Try again.');
  } catch (err) {
    console.error('artofsales-apply: request to MailerLite failed', err && err.name);
    return fail(res, 502, 'Something went wrong. Try again.');
  }
};
