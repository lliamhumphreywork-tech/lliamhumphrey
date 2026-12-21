// Art of Sales free Loom guide: creates or updates a MailerLite subscriber and adds them to the
// AoS Waitlist group (same as the waitlist form, so the "AoS Waitlist – welcome" automation runs for new people)
// and the AoS Loom Guide group (its "AoS Loom Guide – delivery" automation emails the PDF link, to new and existing people).
// Existing subscribers are updated and still get a success response; their original signup_source and opt-in
// record are kept, so first-touch attribution isn't lost.
// The API key is read from the MAILERLITE_API_KEY environment variable and never leaves the server.
const { isIP } = require('net');

const ML_URL = 'https://connect.mailerlite.com/api/subscribers';
const GROUP_ID = '204422368730285945'; // AoS Waitlist. Keep ids as strings: they're too long for a JS number.
const GUIDE_GROUP_ID = '207471535639758729'; // AoS Loom Guide.

// Optional answers asked on the success screen, after the guide is already theirs (stage "answers").
// "How much would you be ready to invest in learning a skill like this?": same options as the waitlist form.
const WOULD_PAY = ['Under R1,000', 'R1,000 to R2,000', 'R2,000 to R3,000', 'Over R3,000', 'Not sure yet'];
const WHATSAPP_RE = /^\+?\d{9,15}$/; // After spaces, dashes and brackets are stripped.
const MAX_UNDERSTAND = 300; // "What do you most want to understand about remote sales?"

const SITUATION = ['Employed full-time', 'Employed part-time or freelancing', 'Studying', 'Between jobs', 'Other'];

// ?src= on the page link (e.g. "ig-guide"), or "guide-page" when there is none.
// Spaces become "-", other unusual characters are dropped.
const DEFAULT_SOURCE = 'loom-page';
const cleanSource = (v) => v.replace(/\s+/g, '-').replace(/[^A-Za-z0-9._~+\/-]/g, '').slice(0, 100) || DEFAULT_SOURCE;

const MAX_NAME = 50;
const MAX_EMAIL = 254;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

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

  // Honeypot: bots fill the hidden field. Pretend it worked and do nothing.
  if (str(body.website)) return res.status(200).json({ ok: true });

  // Stage 2: optional answers from the success screen. Only updates someone already in the AoS Loom Guide group
  // (never creates a subscriber), and only the answers they gave, so a blank never wipes an earlier value.
  if (body.stage === 'answers') return saveAnswers(req, res, body);

  const name = str(body.name);
  const email = str(body.email).toLowerCase();
  const situation = str(body.current_situation);
  const signupSource = cleanSource(str(body.signup_source));
  const whatsapp = str(body.whatsapp).replace(/[\s()-]/g, '');

  if (!name) return fail(res, 400, 'Add your first name.');
  if (name.length > MAX_NAME) return fail(res, 400, 'That name is too long.');
  if (!email || email.length > MAX_EMAIL || !EMAIL_RE.test(email)) return fail(res, 400, 'Enter a valid email address.');
  if (!whatsapp) return fail(res, 400, 'Add your WhatsApp number, e.g. +27 82 123 4567.');
  if (!WHATSAPP_RE.test(whatsapp)) return fail(res, 400, 'Check your WhatsApp number, e.g. +27 82 123 4567.');
  if (!SITUATION.includes(situation)) return fail(res, 400, 'Pick what best describes you right now.');

  const apiKey = process.env.MAILERLITE_API_KEY;
  if (!apiKey) {
    console.error('artofsales-loom: MAILERLITE_API_KEY is not set');
    return fail(res, 500, 'Something went wrong. Try again later.');
  }

  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' };
  const fields = { name, current_situation: situation, signup_source: signupSource, whatsapp };
  const subscriber = { email, fields, groups: [GROUP_ID, GUIDE_GROUP_ID] };

  try {
    // Already on the list? Keep their original signup_source and opt-in record.
    const found = await fetch(`${ML_URL}/${encodeURIComponent(email)}`, { headers });
    if (found.status !== 200 && found.status !== 404) {
      console.error('artofsales-loom: MailerLite lookup returned', found.status);
      return fail(res, 502, 'Something went wrong. Try again.');
    }
    if (found.status === 200) {
      const existing = (((await found.json().catch(() => ({}))) || {}).data || {}).fields || {};
      if (existing.signup_source) delete fields.signup_source;
    } else {
      // Opt-in record for new subscribers: when (UTC, "YYYY-MM-DD HH:MM:SS") and from which IP, only if valid. Never logged.
      subscriber.opted_in_at = new Date().toISOString().slice(0, 19).replace('T', ' ');
      if (isIP(ip)) subscriber.optin_ip = ip;
    }
  } catch (err) {
    console.error('artofsales-loom: MailerLite lookup failed', err && err.name);
    return fail(res, 502, 'Something went wrong. Try again.');
  }

  try {
    // MailerLite's POST /subscribers is an upsert: 201 = new subscriber, 200 = existing subscriber updated.
    const mlRes = await fetch(ML_URL, {
      method: 'POST',
      headers,
      body: JSON.stringify(subscriber),
    });
    if (mlRes.status === 200 || mlRes.status === 201) return res.status(200).json({ ok: true });

    // Log the status only: the response body can echo the subscriber's details.
    console.error('artofsales-loom: MailerLite returned', mlRes.status);
    return fail(res, 502, 'Something went wrong. Try again.');
  } catch (err) {
    console.error('artofsales-loom: request to MailerLite failed', err && err.name);
    return fail(res, 502, 'Something went wrong. Try again.');
  }
};

async function saveAnswers(req, res, body) {
  const email = str(body.email).toLowerCase();
  const wouldPay = str(body.would_pay);
  const whatsapp = str(body.whatsapp).replace(/[\s()-]/g, '');
  const understand = str(body.wants_to_understand).replace(/\s+/g, ' ');

  if (!email || email.length > MAX_EMAIL || !EMAIL_RE.test(email)) return fail(res, 400, 'Enter a valid email address.');
  if (wouldPay && !WOULD_PAY.includes(wouldPay)) return fail(res, 400, 'Pick one of the options.');
  if (whatsapp && !WHATSAPP_RE.test(whatsapp)) return fail(res, 400, 'Check your WhatsApp number, e.g. +27 82 123 4567.');
  if (understand.length > MAX_UNDERSTAND) return fail(res, 400, `Keep it under ${MAX_UNDERSTAND} characters.`);

  const fields = {};
  if (wouldPay) fields.would_pay = wouldPay;
  if (whatsapp) fields.whatsapp = whatsapp;
  if (understand) fields.wants_to_understand = understand;
  if (!Object.keys(fields).length) return fail(res, 400, 'Answer at least one question, or skip this.');

  const apiKey = process.env.MAILERLITE_API_KEY;
  if (!apiKey) {
    console.error('artofsales-loom: MAILERLITE_API_KEY is not set');
    return fail(res, 500, 'Something went wrong. Try again later.');
  }
  const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json', Accept: 'application/json' };

  try {
    const found = await fetch(`${ML_URL}/${encodeURIComponent(email)}`, { headers });
    if (found.status === 404) return res.status(200).json({ ok: true }); // Not signed up: nothing to update.
    if (found.status !== 200) {
      console.error('artofsales-guide answers: MailerLite lookup returned', found.status);
      return fail(res, 502, 'Something went wrong. Try again.');
    }
    const sub = ((await found.json().catch(() => ({}))) || {}).data || {};
    if (!(Array.isArray(sub.groups) && sub.groups.some((g) => String(g.id) === GUIDE_GROUP_ID))) {
      return res.status(200).json({ ok: true }); // Not a guide signup: leave them alone.
    }
    const mlRes = await fetch(ML_URL, { method: 'POST', headers, body: JSON.stringify({ email, fields }) });
    if (mlRes.status === 200 || mlRes.status === 201) return res.status(200).json({ ok: true });
    console.error('artofsales-guide answers: MailerLite returned', mlRes.status);
    return fail(res, 502, 'Something went wrong. Try again.');
  } catch (err) {
    console.error('artofsales-guide answers: request to MailerLite failed', err && err.name);
    return fail(res, 502, 'Something went wrong. Try again.');
  }
}
