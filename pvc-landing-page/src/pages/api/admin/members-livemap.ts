export const prerender = false;
import type { APIRoute } from 'astro';
import { notionQuery, getTitle, getText, getSelect, getMulti, getDate, getNum } from '../../../lib/notion';
import { buildMap } from '../../../lib/live-map';
import { saToday } from '../../../lib/seal-dates';

// Member "live map": reads the Live map fields on Member Intelligence. Read only, never writes to Notion.
const DB_ID = import.meta.env.NOTION_MEMBERS_DB_ID ?? 'd7f078c6-fd75-4feb-aba1-6d5d41d5c956';
const ADMIN_KEY = import.meta.env.ADMIN_KEY ?? '';
const auth = (req: Request) => ADMIN_KEY !== '' && req.headers.get('x-admin-key') === ADMIN_KEY;
const res = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const formulaStr = (p: any, k: string): string => p[k]?.formula?.string ?? '';

export const GET: APIRoute = async ({ request }) => {
  if (!auth(request)) return res(401, { error: 'Unauthorized' });
  try {
    const today = saToday();
    // Setting a Plan is what puts a member on the live map (see the Plan field description in Notion)
    const rows = await notionQuery(DB_ID, { property: 'Plan', select: { is_not_empty: true } });
    const members = rows.map((pg: any) => {
      const p = pg.properties;
      const input = {
        plan: getSelect(p, 'Plan'), joinedOn: getDate(p, 'Joined On'), integrationCall: getDate(p, 'Integration Call'),
        renewal: getDate(p, 'Renewal Date'), opensOn: getDate(p, 'Opens On'), checkinsDone: getMulti(p, 'Check-ins Done'),
        lastCheckin: getDate(p, 'Last Check-in'), lastActivity: getDate(p, 'Last Activity'), missedCalls: getNum(p, 'Missed Calls in a Row'),
      };
      const map = buildMap(input, today);
      // Notion's own answers, so a drift between the two is visible instead of silent
      const notionNext = formulaStr(p, 'Next Check-in Key').split('|')[0];
      const notionFlag = formulaStr(p, 'Flag');
      const drift = !!map && ((notionNext || '') !== (map.nextKey.split('|')[0] || '') || (notionFlag && notionFlag !== map.flags.join(' · ')));
      return {
        id: pg.id, url: pg.url, name: getTitle(p, 'Member'), paymentStatus: getSelect(p, 'Payment Status'), plan: input.plan,
        sealedGoal: getText(p, 'Sealed Goal'), sealedOn: getDate(p, 'Sealed On'), sealResult: getSelect(p, 'Seal Result'),
        goal12: getText(p, '12-Month Goal'), lastActivity: input.lastActivity, renewal: input.renewal, joinedOn: input.joinedOn,
        notes: getText(p, 'Live Map Notes'), map, drift, notionNext, notionFlag,
      };
    }).filter((m: any) => m.map && m.paymentStatus !== 'Not continuing');
    return res(200, { today, members });
  } catch (e) {
    console.error('[members-livemap]', (e as Error).message);
    return res(502, { error: 'Could not read the live map from Notion.' });
  }
};
