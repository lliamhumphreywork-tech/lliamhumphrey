// Collapses raw utm_source / referrer values into one clean channel name,
// so "https://l.instagram.com/?fbclid=...", "ig" and "instagram" all read as "Instagram".
const OWN_HOSTS = ['privatevictoriesclub.com', 'lliamhumphrey.com'];

const CHANNELS: [RegExp, string][] = [
  [/^(ig|instagram|l\.instagram\.com|instagram\.com)$/i, 'Instagram'],
  [/google/i, 'Google'],
  [/youtube|youtu\.be/i, 'YouTube'],
  [/whatsapp|wa\.me/i, 'WhatsApp'],
  [/linkedin|lnkd\.in/i, 'LinkedIn'],
  [/facebook|fb\.com|(^|\.)fb$|^m\.facebook/i, 'Facebook'],
  [/^(t\.co|x\.com|twitter\.com)$|twitter/i, 'X'],
  [/tiktok/i, 'TikTok'],
  [/brevo|sendinblue|email|newsletter/i, 'Email'],
  [/bing|duckduckgo|yahoo/i, 'Search'],
];

function channelFor(value: string): string | null {
  for (const [re, name] of CHANNELS) if (re.test(value)) return name;
  return null;
}

export function normalizeSource(utm?: string | null, referrer?: string | null): string {
  const u = (utm ?? '').trim();
  if (u) return u.toLowerCase() === 'direct' ? 'Direct' : (channelFor(u) ?? u.toLowerCase());

  const r = (referrer ?? '').trim();
  if (!r || r === '$direct') return 'Direct';

  let host = r;
  try {
    const url = new URL(/^https?:\/\//i.test(r) ? r : `https://${r}`);
    const tagged = url.searchParams.get('utm_source');
    if (tagged) return channelFor(tagged) ?? tagged.toLowerCase();
    if (url.searchParams.get('fbclid')) return 'Instagram';
    host = url.hostname.replace(/^www\./, '');
  } catch { /* keep raw value */ }

  if (OWN_HOSTS.some(h => host === h || host.endsWith(`.${h}`))) return 'Direct';
  return channelFor(host) ?? host;
}
