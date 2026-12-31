export const prerender = false;
import type { APIRoute } from 'astro';
import { notionQuery, notionPatch, numProp, dateProp, checkProp } from '../../../lib/notion';
import { postWebhook } from '../../../lib/slack';

const ADMIN_KEY              = import.meta.env.ADMIN_KEY ?? '';
const NOTION_CRM_DB          = '872bd20eee31468f91bed1cd472e157a';
const NOTION_MI_DB           = 'd7f078c6-fd75-4feb-aba1-6d5d41d5c956';
const BREVO_API_KEY          = import.meta.env.BREVO_API_KEY ?? '';
const SLACK_MEMBER_INTEL_URL = import.meta.env.SLACK_MEMBER_INTEL_URL ?? '';
const ADMIN_URL              = 'https://privatevictoriesclub.com/admin';
const PVC_BOOKING_URL        = import.meta.env.PVC_BOOKING_URL ?? 'https://cal.com/lliam-humphrey-q82xct/pvcintegrationcall';
const PVC_ONBOARDING_FORM_URL = 'https://privatevictoriesclub.com/onboardingform';
// DRY_RUN=true: logs what would be sent without sending emails or writing to Notion.
// Defaults to true until explicitly set to 'false' in Vercel env vars.
const DRY_RUN = (import.meta.env.DRY_RUN ?? 'true') !== 'false';

// The scheduled run (CRON_SECRET) or an admin pressing Run in the Susan tab (admin key). Before, a set CRON_SECRET locked the admin key out.
function auth(req: Request): boolean {
  const secret = import.meta.env.CRON_SECRET ?? '';
  if (secret && req.headers.get('authorization') === `Bearer ${secret}`) return true;
  return ADMIN_KEY !== '' && req.headers.get('x-admin-key') === ADMIN_KEY;
}

function daysSince(isoDate: string): number {
  const ms = Date.now() - new Date(isoDate).getTime();
  return Math.floor(ms / 86400000);
}

function emailHtml(body: string): string {
  return `<!DOCTYPE html>
<html><head><meta charset="UTF-8"/></head>
<body style="margin:0;padding:0;background:#ffffff;font-family:sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;">
<tr><td style="padding:40px 24px;max-width:580px;">
${body}
</td></tr>
</table>
</body></html>`;
}

function p(text: string) {
  return `<p style="font-size:15px;color:#000000;line-height:1.6;margin:0 0 16px;">${text}</p>`;
}

function btn(url: string, label: string) {
  return `<p style="margin:24px 0;"><a href="${url}" style="display:inline-block;background:#000000;color:#ffffff;text-decoration:none;padding:12px 24px;font-size:14px;font-weight:600;">${label}</a></p>`;
}

function sig() {
  return p('Lliam<br/>Private Victories Club');
}

type FollowUpContent = { subject: string; html: string };

function buildFU1(firstName: string, callBooked: boolean, formDone: boolean): FollowUpContent {
  if (!callBooked) {
    return {
      subject: `One step left, ${firstName}`,
      html: emailHtml([
        p(`Hi ${firstName},`),
        p('Your membership is confirmed. The first step is to book your integration call.'),
        p("It's a short conversation where we find out what you're building and what's in the way. That's what lets us set you up properly and make the right introductions."),
        btn(PVC_BOOKING_URL, 'Book your integration call'),
        p('If anything has come up, reply and let us know.'),
        sig(),
      ].join('')),
    };
  }
  return {
    subject: `Complete your onboarding form, ${firstName}`,
    html: emailHtml([
      p(`Hi ${firstName},`),
      p('Your call is booked. Before we meet, there is a short form to complete.'),
      p('It helps us prepare so the conversation is useful from the first minute.'),
      btn(PVC_ONBOARDING_FORM_URL, 'Complete your onboarding form'),
      p('Takes about five minutes.'),
      sig(),
    ].join('')),
  };
}

function buildFU2(firstName: string, callBooked: boolean, formDone: boolean): FollowUpContent {
  if (!callBooked) {
    return {
      subject: `Following up, ${firstName}`,
      html: emailHtml([
        p(`Hi ${firstName},`),
        p("We haven't seen your integration call booked yet. It's a quick conversation and it's what gets you fully set up."),
        btn(PVC_BOOKING_URL, 'Book your integration call'),
        p("If you're stuck or something came up, just reply."),
        sig(),
      ].join('')),
    };
  }
  return {
    subject: `One thing before your call, ${firstName}`,
    html: emailHtml([
      p(`Hi ${firstName},`),
      p('Your integration call is coming up. The short form helps us prepare so we can make the right introductions from day one.'),
      btn(PVC_ONBOARDING_FORM_URL, 'Complete your onboarding form'),
      sig(),
    ].join('')),
  };
}

function buildFU3(firstName: string, callBooked: boolean, formDone: boolean): FollowUpContent {
  const links: string[] = [];
  if (!callBooked) links.push(btn(PVC_BOOKING_URL, 'Book your integration call'));
  if (!formDone)   links.push(btn(PVC_ONBOARDING_FORM_URL, 'Complete your onboarding form'));

  return {
    subject: `Before we close the loop, ${firstName}`,
    html: emailHtml([
      p(`Hi ${firstName},`),
      p("This is the last follow-up we'll send. If you're still planning to get set up, here's what's outstanding:"),
      ...links,
      p("If you've changed your mind, that's fine. Reply and we'll sort it out."),
      sig(),
    ].join('')),
  };
}

async function sendEmail(to: string, name: string, subject: string, html: string): Promise<void> {
  if (!BREVO_API_KEY) return;
  await fetch('https://api.brevo.com/v3/smtp/email', {
    method: 'POST',
    headers: { 'api-key': BREVO_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      sender: { name: 'Lliam from PVC', email: 'lliam@privatevictoriesclub.com' },
      to: [{ email: to, name }],
      subject,
      htmlContent: html,
    }),
  });
}

async function getFormComplete(firstName: string): Promise<boolean> {
  try {
    const pages = await notionQuery(NOTION_MI_DB, {
      property: 'Member', title: { contains: firstName },
    });
    if (!pages.length) return false;
    return pages[0].properties['Onboarding Form Complete']?.checkbox === true;
  } catch {
    return false;
  }
}

export const GET: APIRoute = async ({ request }) => {
  if (!auth(request)) return new Response('Unauthorized', { status: 401 });

  const today = new Date().toISOString().split('T')[0];
  let processed = 0;
  let skipped = 0;
  let errors = 0;

  let members: any[];
  try {
    members = await notionQuery(NOTION_CRM_DB, {
      or: [
        { property: 'Status', select: { equals: 'Member' } },
        { property: 'Status', select: { equals: 'Founding Member' } },
        { property: 'Status', select: { equals: 'Membership Activated' } },
      ],
    });
  } catch (e: any) {
    console.error('[onboarding-followup] Failed to query CRM:', e.message);
    return new Response(JSON.stringify({ error: 'CRM query failed' }), { status: 500 });
  }

  for (const page of members) {
    const props = page.properties;
    const pageId: string = page.id;

    try {
      const paymentDateRaw: string | undefined = props['Payment Date']?.date?.start;
      if (!paymentDateRaw) { skipped++; continue; }

      // Skip if already stalled
      if (props['Onboarding Stalled']?.checkbox === true) { skipped++; continue; }

      const callBooked: boolean  = props['Onboarding Call Booked']?.checkbox === true;
      const fuCount: number      = props['Onboarding Followup Count']?.number ?? 0;
      const lastFURaw: string | undefined = props['Last Onboarding Followup']?.date?.start;

      const email: string     = props['Email']?.email ?? '';
      const nameParts: string = props['Name']?.title?.[0]?.plain_text ?? '';
      const firstName: string = nameParts.split(' ')[0] || nameParts;

      if (!email || !firstName) { skipped++; continue; }

      const formDone: boolean = await getFormComplete(firstName);

      // Skip if fully onboarded
      if (callBooked && formDone) { skipped++; continue; }

      const daysSincePayment = daysSince(paymentDateRaw);
      const daysSinceLastFU  = lastFURaw ? daysSince(lastFURaw) : 999;

      // Mark stalled at day 7+ (after FU3)
      if (daysSincePayment >= 7 && fuCount >= 3) {
        if (DRY_RUN) {
          console.log(`[onboarding-followup] DRY_RUN — would mark stalled: ${nameParts} (${email}), day ${daysSincePayment}`);
        } else {
          await notionPatch(pageId, { 'Onboarding Stalled': checkProp(true) });
          await postWebhook(SLACK_MEMBER_INTEL_URL,
            `⚠️ *Onboarding stalled — ${nameParts}* (${email})\nPayment was ${daysSincePayment} days ago. Call booked: ${callBooked ? 'yes' : 'no'}. Form done: ${formDone ? 'yes' : 'no'}.\n<${ADMIN_URL}|Open CRM>`
          ).catch(() => {});
        }
        processed++;
        continue;
      }

      let content: FollowUpContent | null = null;

      // FU1: 1+ day after payment, not yet sent
      if (fuCount === 0 && daysSincePayment >= 1) {
        content = buildFU1(firstName, callBooked, formDone);
      }
      // FU2: 2+ days after FU1 (day 3+), one FU sent
      else if (fuCount === 1 && daysSinceLastFU >= 2) {
        content = buildFU2(firstName, callBooked, formDone);
      }
      // FU3: 2+ days after FU2 (day 5+), two FUs sent
      else if (fuCount === 2 && daysSinceLastFU >= 2) {
        content = buildFU3(firstName, callBooked, formDone);
      }

      if (!content) { skipped++; continue; }

      if (DRY_RUN) {
        console.log(
          `[onboarding-followup] DRY_RUN — FU${fuCount + 1} to ${email}\n` +
          `  Subject: ${content.subject}\n` +
          `  Call booked: ${callBooked}, Form done: ${formDone}, Day ${daysSincePayment}`
        );
      } else {
        await sendEmail(email, nameParts, content.subject, content.html);
        await notionPatch(pageId, {
          'Onboarding Followup Count': numProp(fuCount + 1),
          'Last Onboarding Followup':  dateProp(today),
        });
      }

      console.log(`[onboarding-followup] ${DRY_RUN ? 'DRY_RUN' : 'SENT'} FU${fuCount + 1} → ${email}`);
      processed++;

    } catch (e: any) {
      errors++;
      console.error(`[onboarding-followup] Error for ${page.id}:`, e.message);
    }
  }

  console.log(`[onboarding-followup] done — dry_run:${DRY_RUN} processed:${processed} skipped:${skipped} errors:${errors}`);
  return new Response(JSON.stringify({ ok: true, dry_run: DRY_RUN, processed, skipped, errors }), {
    headers: { 'Content-Type': 'application/json' },
  });
};
