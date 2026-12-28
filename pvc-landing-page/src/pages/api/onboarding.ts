export const prerender = false;
import type { APIRoute } from 'astro';
import { notionQuery, notionPatch, notionCreate, titleProp, textProp, selectProp, dateProp, checkProp, emailProp, getTitle, getText, getDate } from '../../lib/notion';
import { postWebhook } from '../../lib/slack';
import { matchMI, toMIRow } from '../../lib/mi-match';
import { sealDates, addDays } from '../../lib/seal-dates';

const NOTION_MI_DB   = 'd7f078c6-fd75-4feb-aba1-6d5d41d5c956';
const NOTION_CRM_DB  = '872bd20eee31468f91bed1cd472e157a';
const NOTION_TOKEN   = import.meta.env.NOTION_TOKEN ?? '';
// Preview switch: reads Notion to prove the matching, but writes nothing and sends nothing. Never set in production.
const DRY_RUN        = (import.meta.env.ONBOARDING_DRY_RUN ?? process.env.ONBOARDING_DRY_RUN) === '1';
const SLACK_OPS_URL  = import.meta.env.SLACK_MEMBER_INTEL_URL ?? '';
const POSTHOG_HOST   = 'https://eu.posthog.com';
const POSTHOG_API_KEY = import.meta.env.POSTHOG_API_KEY ?? '';

function richText(content: string) {
  return [{ type: 'text', text: { content: content || '' } }];
}

function heading(text: string) {
  return {
    object: 'block',
    type: 'heading_3',
    heading_3: { rich_text: richText(text) },
  };
}

function paragraph(text: string) {
  return {
    object: 'block',
    type: 'paragraph',
    paragraph: { rich_text: richText(text || 'Not provided') },
  };
}

async function appendBlocks(pageId: string, children: any[]) {
  if (!NOTION_TOKEN || !children.length) return;
  await fetch(`https://api.notion.com/v1/blocks/${pageId}/children`, {
    method: 'PATCH',
    headers: {
      Authorization: `Bearer ${NOTION_TOKEN}`,
      'Content-Type': 'application/json',
      'Notion-Version': '2022-06-28',
    },
    body: JSON.stringify({ children }),
  });
}


// Find a member's Member Intelligence row (rules live in lib/mi-match.ts).
async function findMIRecord(fullName: string, email: string): Promise<{ page: any | null; how: string }> {
  const pages = await notionQuery(NOTION_MI_DB);
  const mail = String(email || '').trim().toLowerCase();
  let crmIds: string[] = [];
  if (mail) {
    try { crmIds = (await notionQuery(NOTION_CRM_DB, { property: 'Email', email: { equals: mail } })).map((c: any) => c.id); }
    catch (e: any) { console.error('[onboarding] CRM lookup failed:', e.message); }
  }
  const { row, how } = matchMI(pages.map(toMIRow), crmIds, fullName, email);
  return { page: row ? pages.find(pg => pg.id === row.id) ?? null : null, how };
}

export const POST: APIRoute = async ({ request }) => {
  let body: any;
  try { body = await request.json(); } catch { return new Response('Invalid JSON', { status: 400 }); }

  const {
    full_name, preferred_name, email, location, social,
    business_name, business_description, team_size,
    challenge,
    seal_goal, seal_why, seal_consent,
    pvc_goals, wants_from_room, support_areas, introductions,
    what_you_bring,
    interests_multi, interests_other, anything_else, outside_goal,
  } = body;

  if (!full_name || !email) {
    return new Response(JSON.stringify({ error: 'name and email required' }), { status: 400 });
  }
  const outsideGoal = String(outside_goal ?? '').trim().slice(0, 300);
  const sealGoal = String(seal_goal ?? '').trim().slice(0, 500);
  const sealWhy  = String(seal_why ?? '').trim().slice(0, 1000);
  const sealYes  = seal_consent === true;
  if (sealGoal.length < 3) {
    return new Response(JSON.stringify({ error: 'Write the one result you are sealing.' }), { status: 400 });
  }

  const { sealedOn, opensOn } = sealDates(new Date());
  const today = sealedOn;

  // Find the member's MI row (full name or email, never first name only), or create one
  let miPageId: string | null = null;
  let alreadySealed = false;
  let existingOpensOn = '';
  let matchHow = 'none';
  try {
    const { page, how } = DRY_RUN
      ? await findMIRecord(full_name, email).catch(() => ({ page: null, how: 'notion-not-read-in-preview' }))
      : await findMIRecord(full_name, email);
    matchHow = how;
    if (page) {
      miPageId = page.id;
      existingOpensOn = getDate(page.properties, 'Opens On');
      alreadySealed = !!getDate(page.properties, 'Sealed On');
    }

    const common: Record<string, any> = {
      'Current Bottleneck':       textProp(challenge ?? ''),
      'Last Check-in':            dateProp(today),
      'Onboarding Form Complete': checkProp(true),
      'Email':                    emailProp(String(email).trim().toLowerCase()),
    };
    if (outsideGoal) common['Outside the Business'] = textProp(outsideGoal);
    const sealProps: Record<string, any> = alreadySealed ? {} : {
      'Sealed Goal':  textProp(sealGoal),
      'Seal Why':     textProp(sealWhy),
      'Seal Consent': checkProp(sealYes),
      'Sealed On':    dateProp(sealedOn),
      'Opens On':     dateProp(opensOn),
    };

    if (DRY_RUN) {
      console.log('[onboarding:DRY_RUN]', JSON.stringify({ matchHow, miPageId, alreadySealed, sealedOn, opensOn, wouldWrite: Object.keys({ ...common, ...sealProps }) }));
    } else if (miPageId) {
      await notionPatch(miPageId, { ...common, ...sealProps });
    } else {
      const created = await notionCreate(NOTION_MI_DB, {
        'Member':             titleProp(full_name),
        'Business':           textProp(business_name ?? ''),
        'Next Follow-up':     dateProp(addDays(today, 7)),
        ...common, ...sealProps,
      });
      miPageId = created?.id ?? null;
    }
  } catch (e: any) {
    console.error('[onboarding] MI DB write failed:', e.message);
    return new Response(JSON.stringify({ error: 'We could not save your seal. Please try again in a minute.' }), { status: 502, headers: { 'Content-Type': 'application/json' } });
  }

  // Append full form data as page blocks so it's readable in Notion
  if (miPageId && !DRY_RUN) {
    const blocks: any[] = [
      heading(`Onboarding Form — ${today}`),
      ...(alreadySealed ? [] : [
        heading('Sealed victory'),
        paragraph(`Goal: ${sealGoal}`),
        paragraph(`Why: ${sealWhy || 'Not provided'}`),
        paragraph(`PVC can celebrate it publicly if hit: ${sealYes ? 'Yes' : 'No'}`),
        paragraph(`Sealed ${sealedOn}. Opens ${opensOn}.`),
      ]),
      heading('About'),
      paragraph(`Email: ${email}`),
      paragraph(`Preferred name: ${preferred_name || 'Not provided'}`),
      paragraph(`Location: ${location || 'Not provided'}`),
      paragraph(`Social: ${social || 'Not provided'}`),
      heading('Business'),
      paragraph(`${business_name || 'Not provided'}`),
      paragraph(business_description || 'Not provided'),
      paragraph(`Team size: ${team_size || 'Not provided'}`),
      heading('What they bring'),
      paragraph(what_you_bring || 'Not provided'),
      heading('Looking for in PVC'),
      paragraph(pvc_goals || 'Not provided'),
      paragraph(`What they want from the room: ${wants_from_room || 'Not provided'}`),
      heading('Support areas'),
      paragraph(support_areas || 'Not provided'),
      paragraph(`Intro target: ${introductions || 'Not provided'}`),
      heading('Beyond business'),
      paragraph(interests_multi || 'Not provided'),
      paragraph(`Working toward outside the business: ${outsideGoal || 'Not provided'}`),
      paragraph(`Other interests: ${interests_other || 'Not provided'}`),
      paragraph(`Other notes: ${anything_else || 'Not provided'}`),
    ];
    await appendBlocks(miPageId, blocks).catch(e =>
      console.error('[onboarding] Block append failed:', e.message)
    );
  }

  // Slack notification
  if (SLACK_OPS_URL && !DRY_RUN) {
    const msg = [
      `*New Member Onboarding Form — ${full_name}* (${email})`,
      business_name ? `*Business:* ${business_name}` : '',
      `*Team:* ${team_size || 'Not specified'}`,
      `*Challenge:* ${challenge || 'Not provided'}`,
      alreadySealed ? `*Seal:* already sealed, this resubmission did not change it` : `*Sealed victory:* ${sealGoal}\n*Why:* ${sealWhy || 'Not provided'}\n*Celebrate publicly if hit:* ${sealYes ? 'Yes' : 'No'}. Opens ${opensOn}.`,
      matchHow === 'none' || matchHow === 'ambiguous' ? `_No existing Member Intelligence row matched (${matchHow}). A new row was created, check for a duplicate._` : '',
      `*Looking for:* ${pvc_goals || 'Not provided'}`,
      `*Support areas:* ${support_areas || 'Not provided'}`,
      outsideGoal ? `*Outside the business:* ${outsideGoal}` : '',
      `*Brings:* ${what_you_bring || 'Not provided'}`,
    ].filter(Boolean).join('\n');
    await postWebhook(SLACK_OPS_URL, msg).catch(() => {});
  }

  // PostHog server-side capture
  if (POSTHOG_API_KEY && email && !DRY_RUN) {
    fetch(`${POSTHOG_HOST}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: POSTHOG_API_KEY,
        event: 'onboarding_form_completed',
        distinct_id: email,
        properties: { email, name: full_name, $set: { email, name: full_name } },
      }),
    }).catch(() => {});
  }

  return new Response(JSON.stringify({ ok: true, alreadySealed, sealedOn: alreadySealed ? '' : sealedOn, opensOn: alreadySealed ? existingOpensOn : opensOn, consent: sealYes, ...(DRY_RUN ? { dryRun: true, matchHow } : {}) }), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
};
