export const prerender = false;
import type { APIRoute } from 'astro';

// Read model for the admin Content tab: Posts, Wins, Call Insights and ICP from Content HQ (Notion).
const ADMIN_KEY = import.meta.env.ADMIN_KEY ?? '';
const NOTION    = import.meta.env.NOTION_TOKEN ?? '';
const DB = {
  posts: '43eb402f-dc12-81a0-af6a-c094ee118d33',
  wins:  '43eb402f-dc12-8141-90bf-e80a839f8339',
  calls: '43eb402f-dc12-815f-b1e0-d07cc91752fb',
  icp:   '43eb402f-dc12-816c-8210-eff0801d5ae9',
};
const H = { Authorization: `Bearer ${NOTION}`, 'Content-Type': 'application/json', 'Notion-Version': '2022-06-28' };

async function all(db: string, sorts?: unknown[]) {
  const out: any[] = []; let cursor: string | undefined;
  do {
    const res = await fetch(`https://api.notion.com/v1/databases/${db}/query`, { method: 'POST', headers: H, body: JSON.stringify({ page_size: 100, start_cursor: cursor, sorts }) });
    if (!res.ok) throw new Error(`Notion ${res.status}`);
    const j = await res.json(); out.push(...j.results); cursor = j.has_more ? j.next_cursor : undefined;
  } while (cursor && out.length < 1000);
  return out;
}
const txt = (p: any) => (p?.title ?? p?.rich_text ?? []).map((t: any) => t.plain_text).join('');
const num = (p: any) => (p?.number ?? null);
const sel = (p: any) => p?.select?.name ?? null;

export const GET: APIRoute = async ({ request }) => {
  const seesLinks = ['', 'owner', 'ops'].includes(request.headers.get('x-admin-role') ?? '');
  if (!ADMIN_KEY || request.headers.get('x-admin-key') !== ADMIN_KEY) return new Response('Unauthorized', { status: 401 });
  try {
    const [posts, wins, calls, icp] = await Promise.all([
      all(DB.posts, [{ property: 'Posted at', direction: 'descending' }]), all(DB.wins), all(DB.calls), all(DB.icp),
    ]);
    const body = {
      posts: posts.map(r => { const p = r.properties; return {
        id: r.id, post: txt(p.Post), at: p['Posted at']?.date?.start ?? null, format: sel(p.Format), status: sel(p.Status), hook: txt(p.Hook), angle: sel(p.Angle), goal: sel(p.Goal), icp: sel(p['ICP fit']),
        link: p.Link?.url ?? null, views: num(p.Views), reach: num(p.Reach), likes: num(p.Likes), comments: num(p.Comments), shares: num(p.Shares), saves: num(p.Saves),
        profileVisits: num(p['Profile visits']), follows: num(p.Follows), extraVisits: num(p['Extra site visits']), extraApps: num(p['Extra applications']),
        calls: num(p['Calls booked']), closes: num(p.Closes), overlaps: !!p['Overlaps another post']?.checkbox, overlapNote: txt(p['Overlap note']),
      }; }),
      wins: wins.map(r => { const p = r.properties; return { id: r.id, win: txt(p.Win), member: txt(p.Member), story: txt(p.Story), where: sel(p['Where it happened']), consent: !!p.Consent?.checkbox }; }),
      calls: calls.map(r => { const p = r.properties; return { id: r.id, call: txt(p.Call), type: sel(p['Call type']), outcome: sel(p.Outcome), date: p.Date?.date?.start ?? null, link: seesLinks ? (p['Fathom link']?.url ?? null) : null, summary: txt(p.Summary), objections: txt(p.Objections), reasons: txt(p['Reasons to join']), quotes: txt(p['Quotes worth using']) }; }),
      icp: icp.map(r => { const p = r.properties; return { id: r.id, version: txt(p.Version), author: sel(p.Author), status: sel(p.Status), url: r.url }; }),
    };
    return new Response(JSON.stringify(body), { headers: { 'Content-Type': 'application/json' } });
  } catch (e: any) {
    return new Response(JSON.stringify({ error: e.message }), { status: 500, headers: { 'Content-Type': 'application/json' } });
  }
};
