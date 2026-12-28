// "Has today's Slack brief gone out?" The marker lives in the title of one small Notion page, because the old
// Vercel Blob marker was silently rejected by the store, so nothing was ever remembered and every admin page load posted.
// The decision rules are in brief-rules.ts.
import { NOTION_HEADERS } from './notion';
import { parseBriefDay } from './brief-rules';

const STATE_PAGE_ID = '444b402f-dc12-81e3-9312-ee9c738e3169';

export async function lastBriefDay(): Promise<string | null> {
  try {
    const res = await fetch(`https://api.notion.com/v1/pages/${STATE_PAGE_ID}`, { headers: NOTION_HEADERS });
    if (!res.ok) { console.error('[brief-state] read failed', res.status); return null; }
    const data = await res.json();
    return parseBriefDay((data.properties?.title?.title ?? []).map((t: any) => t.plain_text).join(''));
  } catch (e: any) { console.error('[brief-state] read error', e.message); return null; }
}

export async function setBriefDay(day: string): Promise<boolean> {
  try {
    const res = await fetch(`https://api.notion.com/v1/pages/${STATE_PAGE_ID}`, {
      method: 'PATCH', headers: NOTION_HEADERS,
      body: JSON.stringify({ properties: { title: { title: [{ text: { content: `Morning brief state | last posted ${day}` } }] } } }),
    });
    if (!res.ok) console.error('[brief-state] write failed', res.status, await res.text());
    return res.ok;
  } catch (e: any) { console.error('[brief-state] write error', e.message); return false; }
}
