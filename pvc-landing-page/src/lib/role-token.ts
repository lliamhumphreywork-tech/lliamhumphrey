// Signed role tokens (HMAC-SHA256). The signing key is derived from ADMIN_KEY, so no extra secret is needed.
const enc = new TextEncoder();
const b64 = (buf: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64 = (s: string) => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));

async function key(adminKey: string) {
  const base = await crypto.subtle.digest('SHA-256', enc.encode(`pvc-role-token|${adminKey}`));
  return crypto.subtle.importKey('raw', base, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

export interface TokenPayload { e: string; r: 'ops' | 'odyssey' | 'imani'; x: number }

export async function signRoleToken(adminKey: string, p: TokenPayload): Promise<string> {
  const body = b64(enc.encode(JSON.stringify(p)));
  const sig = await crypto.subtle.sign('HMAC', await key(adminKey), enc.encode(body));
  return `${body}.${b64(sig)}`;
}

export async function verifyRoleToken(adminKey: string, token: string): Promise<TokenPayload | null> {
  if (!adminKey || !token) return null;
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  try {
    const ok = await crypto.subtle.verify('HMAC', await key(adminKey), unb64(sig), enc.encode(body));
    if (!ok) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64(body))) as TokenPayload;
    if (!p.x || p.x < Date.now() || !['ops', 'odyssey', 'imani'].includes(p.r)) return null;
    return p;
  } catch { return null; }
}
