import { defineMiddleware } from 'astro:middleware';
import { verifyRoleToken } from './lib/role-token';
import { allowed } from './lib/roles';

// For /api/admin/* only. A request carrying x-role-token is checked against the role's allow-list; if it passes,
// the master key is attached for the route handler. Requests with the master key itself are untouched.
export const onRequest = defineMiddleware(async (context, next) => {
  const { pathname } = context.url;
  if (!pathname.startsWith('/api/admin/') || pathname === '/api/admin/session') return next();

  const tokenHeader = context.request.headers.get('x-role-token');
  if (!tokenHeader) return next();

  const ADMIN_KEY = import.meta.env.ADMIN_KEY ?? process.env.ADMIN_KEY ?? '';
  const payload = await verifyRoleToken(ADMIN_KEY, tokenHeader);
  if (!payload) return new Response(JSON.stringify({ error: 'Session expired' }), { status: 401, headers: { 'Content-Type': 'application/json' } });
  if (!allowed(payload.r, context.request.method, pathname)) {
    return new Response(JSON.stringify({ error: 'Not allowed for your role' }), { status: 403, headers: { 'Content-Type': 'application/json' } });
  }

  console.log(JSON.stringify({ audit: true, role: payload.r, email: payload.e, method: context.request.method, path: pathname, ts: new Date().toISOString() }));
  // Attach the master key for the route handler (set on the live request so the handler sees it)
  const h = context.request.headers;
  h.delete('x-role-token');
  h.set('x-admin-key', ADMIN_KEY);
  h.set('x-admin-role', payload.r);
  h.set('x-admin-email', payload.e);
  return next();
});
