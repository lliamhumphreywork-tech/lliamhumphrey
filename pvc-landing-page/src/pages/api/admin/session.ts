export const prerender = false;
import type { APIRoute } from 'astro';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { checkRateLimit, getClientIp } from '../../../lib/rate-limit';
import { roleForEmail, ROLE_TABS } from '../../../lib/roles';
import { signRoleToken } from '../../../lib/role-token';

const ADMIN_KEY = import.meta.env.ADMIN_KEY ?? process.env.ADMIN_KEY;
const FIREBASE_PROJECT_ID = 'pvc-workspace';
const ROLE_MAP = import.meta.env.ADMIN_ROLE_MAP ?? process.env.ADMIN_ROLE_MAP;

const JWKS = createRemoteJWKSet(
  new URL('https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com')
);

export const GET: APIRoute = async ({ request }) => {
  if (!ADMIN_KEY) {
    console.error('[admin/session] ADMIN_KEY not set');
    return new Response('Unauthorized', { status: 401 });
  }

  const ip = getClientIp(request);
  const { allowed, retryAfter } = checkRateLimit(ip);
  if (!allowed) {
    console.warn(`[admin/session] Rate limit hit for IP ${ip}`);
    return new Response('Too Many Requests', {
      status: 429,
      headers: { 'Retry-After': String(retryAfter) },
    });
  }

  const authHeader = request.headers.get('Authorization') ?? '';
  const idToken = authHeader.startsWith('Bearer ') ? authHeader.slice(7) : '';
  if (!idToken) return new Response('Unauthorized', { status: 401 });

  let claims: any;
  try {
    const verifyPromise = jwtVerify(idToken, JWKS, {
      issuer: `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`,
      audience: FIREBASE_PROJECT_ID,
    });
    const timeoutPromise = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('JWKS_TIMEOUT')), 10_000)
    );
    const { payload } = await Promise.race([verifyPromise, timeoutPromise]);
    claims = payload;
  } catch (err: any) {
    if (err?.message === 'JWKS_TIMEOUT') {
      console.error('[admin/session] JWKS fetch timed out');
      return new Response('Auth service timeout — please try again', { status: 503 });
    }
    console.error('[admin/session] JWT verification failed:', err);
    return new Response('Unauthorized', { status: 401 });
  }

  const role = roleForEmail(String(claims.email ?? ''), ROLE_MAP);
  if (!role) {
    console.error(`[admin/session] No role for: ${claims.email}`);
    return new Response('Unauthorized', { status: 401 });
  }

  if (role === 'owner') {
    return new Response(JSON.stringify({ key: ADMIN_KEY, role, tabs: ROLE_TABS.owner }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  // Everyone else gets an 8 hour signed token, never the master key
  const token = await signRoleToken(ADMIN_KEY, { e: String(claims.email), r: role, x: Date.now() + 8 * 3600_000 });
  return new Response(JSON.stringify({ token, role, tabs: ROLE_TABS[role] }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
