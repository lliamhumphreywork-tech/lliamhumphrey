export const prerender = false;
import type { APIRoute } from 'astro';

// Retired. Tally membership applications moved to the application form on the site (/apply),
// so this old Tally webhook no longer accepts anything. Remove the webhook in Tally as well.
// The previous version is in git history if it is ever needed.
export const POST: APIRoute = () =>
  new Response('Gone: this webhook is retired', { status: 410 });
