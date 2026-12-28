// Once-a-day rules for the Slack morning brief. Pure, so they can be tested without Notion or Slack.

export function parseBriefDay(title: string): string | null {
  const m = /last posted (\d{4}-\d{2}-\d{2})/.exec(title || '');
  return m ? m[1] : null;
}

export type BriefKind = 'cron' | 'manual' | 'view';
// view   = an admin opening the Home tab: read only, never posts.
// cron   = the scheduled daily job: posts once a day.
// manual = the "Post to Slack" button or the Susan tab: posts once a day unless forced.
// If the marker can't be read (null), cron and manual still post, so a Notion outage can't skip the daily brief.
export function decidePost(kind: BriefKind, postedDay: string | null, today: string, force = false): { post: boolean; reason: string } {
  if (kind === 'view') return { post: false, reason: 'view only' };
  if (postedDay === today && !force) return { post: false, reason: 'already posted today' };
  return { post: true, reason: postedDay === null ? 'no marker found' : 'not posted yet today' };
}
