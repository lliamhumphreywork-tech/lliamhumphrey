// A scheduled run is only trusted when it carries the CRON_SECRET that Vercel adds as "Authorization: Bearer <secret>".
// The old "x-vercel-cron" header check was not a secret: anyone who knew a URL could send it and trigger the job.
export function isCronRequest(request: Request): boolean {
  const secret = import.meta.env.CRON_SECRET ?? '';
  return !!secret && request.headers.get('authorization') === `Bearer ${secret}`;
}
