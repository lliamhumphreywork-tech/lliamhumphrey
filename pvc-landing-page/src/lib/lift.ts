// Lift attribution: with one bio link there is no per-post tracking, so each post is credited
// with the extra site visits / applications in the hours after it went live, compared with the
// usual hourly level. Overlapping posts are flagged, never guessed.

export interface HourRow { hour: string; siteVisits: number; applyVisits: number; applications: number; instagramVisits: number }
export interface PostTime { id: string; at: number }          // at = epoch ms
export interface LiftResult {
  windowHours: number;
  baselineVisitsPerHour: number;
  actualVisits: number; extraVisits: number;
  actualApplications: number; extraApplications: number;
  overlaps: string[];
}

const HOUR = 3600_000;
const hourKey = (ms: number) => Math.floor(ms / HOUR);

// Index hourly rows by absolute hour (rows carry a +02:00 offset, Date.parse handles it)
export function indexHours(rows: HourRow[]) {
  const m = new Map<number, HourRow>();
  for (const r of rows) m.set(hourKey(Date.parse(r.hour)), r);
  return m;
}

export function computeLift(post: PostTime, others: PostTime[], idx: Map<number, HourRow>, windowHours = 72, baselineDays = 14): LiftResult {
  const start = hourKey(post.at);
  const end = start + windowHours;                     // exclusive

  // Hours that belong to some other post's window are left out of the baseline
  const busy = new Set<number>();
  for (const o of others) {
    const s = hourKey(o.at);
    for (let h = s; h < s + windowHours; h++) busy.add(h);
  }

  let bSum = 0, bApps = 0, bHours = 0;
  for (let h = start - baselineDays * 24; h < start; h++) {
    if (busy.has(h)) continue;
    const r = idx.get(h);
    bSum += r?.siteVisits ?? 0; bApps += r?.applications ?? 0; bHours++;
  }
  const visitsPerHour = bHours ? bSum / bHours : 0;
  const appsPerHour   = bHours ? bApps / bHours : 0;

  let visits = 0, apps = 0;
  for (let h = start; h < end; h++) { const r = idx.get(h); visits += r?.siteVisits ?? 0; apps += r?.applications ?? 0; }

  const overlaps = others
    .filter(o => o.id !== post.id && o.at !== post.at && hourKey(o.at) < end && hourKey(o.at) + windowHours > start)
    .map(o => o.id);

  const r1 = (n: number) => Math.round(n * 10) / 10;
  return {
    windowHours,
    baselineVisitsPerHour: Math.round(visitsPerHour * 1000) / 1000,
    actualVisits: visits, extraVisits: r1(visits - visitsPerHour * windowHours),
    actualApplications: apps, extraApplications: r1(apps - appsPerHour * windowHours),
    overlaps,
  };
}
