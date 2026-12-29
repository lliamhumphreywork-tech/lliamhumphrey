// Admin roles. The owner keeps the master ADMIN_KEY. Everyone else gets a short-lived signed token
// that the middleware swaps for the master key ONLY on the routes their role allows.
export type Role = 'owner' | 'ops' | 'odyssey' | 'imani';

export const OWNER_EMAILS = ['lliam@privatevictoriesclub.com'];

// Team logins: set ADMIN_ROLE_MAP in Vercel, e.g. {"wam@odyssey.co":"odyssey","imani@x.com":"imani","ops@x.com":"ops"}
export function roleForEmail(email: string, mapJson: string | undefined): Role | null {
  const e = (email || '').trim().toLowerCase();
  if (OWNER_EMAILS.includes(e)) return 'owner';
  try {
    const map = JSON.parse(mapJson || '{}') as Record<string, string>;
    for (const [k, v] of Object.entries(map)) {
      if (k.trim().toLowerCase() === e && (v === 'ops' || v === 'odyssey' || v === 'imani')) return v;
    }
  } catch { /* bad JSON means nobody extra gets in */ }
  return null;
}

// Tabs each role sees (the server enforces the same rules on the API, the tab list is just the menu)
export const ROLE_TABS: Record<Role, string[]> = {
  owner:   ['home', 'pipeline', 'members', 'analytics', 'agent', 'revenue', 'content', 'events', 'circuit', 'partners', 'recruitment'],
  ops:     ['pipeline', 'members', 'analytics', 'content', 'events', 'circuit', 'recruitment'],
  odyssey: ['pipeline', 'content', 'analytics'],
  imani:   ['pipeline', 'events', 'analytics'],
};

type Rule = { methods: string[]; prefix: string };
const GET = ['GET'], RW = ['GET', 'POST', 'PATCH', 'PUT'];

// API routes each non-owner role may call. Everything else is refused, and nobody but the owner can delete.
export const ROLE_API: Record<Exclude<Role, 'owner'>, Rule[]> = {
  odyssey: [
    { methods: GET, prefix: '/api/admin/applicants' },           // read only, contact details hidden by the route
    { methods: GET, prefix: '/api/admin/content' },
    { methods: ['POST'], prefix: '/api/admin/content-update' },
    { methods: GET, prefix: '/api/admin/analytics-overview' },
  ],
  imani: [
    { methods: GET, prefix: '/api/admin/applicants' },           // read only, contact details hidden by the route
    { methods: GET, prefix: '/api/admin/events-guests' },
    { methods: ['POST'], prefix: '/api/admin/events-update' },
    { methods: GET, prefix: '/api/admin/analytics-overview' },
  ],
  ops: [
    { methods: RW, prefix: '/api/admin/applicants' },
    { methods: RW, prefix: '/api/admin/members' },
    { methods: GET, prefix: '/api/admin/members-livemap' },
    { methods: ['PATCH', 'POST'], prefix: '/api/admin/update' },
    { methods: ['POST'], prefix: '/api/admin/mark-booked' },
    { methods: ['POST'], prefix: '/api/admin/mark-intro-sent' },
    { methods: ['POST'], prefix: '/api/admin/onboard' },
    { methods: ['POST'], prefix: '/api/admin/decision' },
    { methods: GET, prefix: '/api/admin/booking-needs' },
    { methods: GET, prefix: '/api/admin/stalled-onboarding' },
    { methods: GET, prefix: '/api/admin/content' },
    { methods: ['POST'], prefix: '/api/admin/content-update' },
    { methods: GET, prefix: '/api/admin/analytics-overview' },
    { methods: GET, prefix: '/api/admin/events-guests' },
    { methods: ['POST'], prefix: '/api/admin/events-update' },
    { methods: ['GET', 'PATCH'], prefix: '/api/admin/recruitment' },
    { methods: ['GET', 'PATCH'], prefix: '/api/admin/circuit' },
  ],
};

export function allowed(role: Exclude<Role, 'owner'>, method: string, pathname: string): boolean {
  const path = pathname.replace(/\/+$/, '');
  return ROLE_API[role].some(r => r.methods.includes(method.toUpperCase()) && (path === r.prefix || path.startsWith(r.prefix + '/')));
}
