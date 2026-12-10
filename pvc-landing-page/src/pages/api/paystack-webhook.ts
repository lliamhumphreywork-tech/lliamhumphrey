export const prerender = false;

import type { APIRoute } from 'astro';
import { waitUntil } from '@vercel/functions';
import crypto from 'crypto';
import { notionQuery, notionPatch, notionCreate, titleProp, textProp, emailProp, numProp, selectProp, dateProp, checkProp } from '../../lib/notion';
import { sendTemplate, enrollContact } from '../../lib/brevo';
import { postWebhook } from '../../lib/slack';
import { PADEL, buildPadelIcs } from '../../lib/padel-config';
import { isArtOfSalesPayment, forwardToArtOfSales, describePaymentShape } from '../../lib/artofsales-payment';

const NOTION_FINANCE_DB_ID  = import.meta.env.NOTION_FINANCE_DB_ID;
const NOTION_CRM_DB_ID      = '872bd20eee31468f91bed1cd472e157a';
const SLACK_FINANCE_URL     = import.meta.env.SLACK_FINANCE_URL ?? '';
const PAYSTACK_SECRET       = import.meta.env.PAYSTACK_SECRET_KEY;
const MEMBERS_PORTAL_URL    = 'https://members.privatevictoriesclub.com';
const MEMBERS_API_TOKEN     = import.meta.env.MEMBERS_API_TOKEN;
const PVC_WHATSAPP_GROUP_URL  = 'https://chat.whatsapp.com/DuGhsjERYRPCsnxWSUU17L?mode=gi_t';
const PVC_ONBOARDING_FORM_URL = 'https://privatevictoriesclub.com/onboardingform';
const PVC_BOOKING_URL         = import.meta.env.PVC_BOOKING_URL ?? 'https://cal.com/lliam-humphrey-q82xct/pvcintegrationcall';

const TEMPLATE_MEMBERSHIP_ONBOARDING = import.meta.env.BREVO_ONBOARDING_TEMPLATE_V2
  ? parseInt(import.meta.env.BREVO_ONBOARDING_TEMPLATE_V2, 10)
  : 28;
const TEMPLATE_EVENT_CONFIRMATION    = 29;
const BREVO_LIST_4MONTH              = 14;

const POSTHOG_HOST      = 'https://eu.posthog.com';
const POSTHOG_API_KEY   = import.meta.env.POSTHOG_API_KEY ?? '';
const MAGIC_LINK_SECRET = import.meta.env.MAGIC_LINK_SECRET ?? '';
const SITE_URL          = 'https://privatevictoriesclub.com';

async function capturePayment(email: string, name: string, amountRands: string, paymentType: string, itemName: string, paymentId: string) {
  if (!POSTHOG_API_KEY) return;
  try {
    await fetch(`${POSTHOG_HOST}/capture/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: POSTHOG_API_KEY,
        event: 'payment_completed',
        distinct_id: email,
        properties: {
          email,
          name,
          amount_rands: parseFloat(amountRands),
          payment_type: paymentType,
          item_name: itemName,
          payment_id: paymentId,
          $set: { email, name },
        },
      }),
    });
  } catch (e: any) {
    console.error('[paystack-webhook] PostHog capture failed:', e.message);
  }
}

function verifyPaystackSignature(body: string, signature: string | null, secret: string | undefined): boolean {
  if (!secret || !signature) return false;
  const hash = crypto.createHmac('sha512', secret).update(body).digest('hex');
  return hash === signature;
}

async function isAlreadyProcessed(paymentId: string): Promise<boolean> {
  if (!NOTION_FINANCE_DB_ID || !paymentId) return false;
  try {
    const results = await notionQuery(NOTION_FINANCE_DB_ID, {
      property: 'Payment ID', rich_text: { equals: paymentId },
    });
    return results.length > 0;
  } catch {
    return false;
  }
}

async function createFinanceEntry(data: {
  name: string; email: string; amount: string;
  paymentId: string; itemName: string; paymentType: 'Membership' | 'Event' | 'Other';
}) {
  if (!NOTION_FINANCE_DB_ID) return;
  await notionCreate(NOTION_FINANCE_DB_ID, {
    'Entry Name': titleProp(data.name || 'Paystack Payment'),
    Email:        emailProp(data.email || ''),
    Amount:       numProp(parseFloat(data.amount)),
    'Payment ID': textProp(data.paymentId),
    Item:         textProp(data.itemName),
    Category:     selectProp(data.paymentType),
    Status:       selectProp('Complete'),
    Date:         dateProp(new Date().toISOString().split('T')[0]),
  });
}

// Returns the CRM page ID after finding/updating an existing record, or creating one when createIfMissing=true
async function updateCRMPaymentStatus(
  email: string,
  paymentType: 'Membership' | 'Event' | 'Other',
  opts: { name?: string; createIfMissing?: boolean } = {},
): Promise<string | null> {
  if (paymentType === 'Other' || !email) return null;
  const results = await notionQuery(NOTION_CRM_DB_ID, { property: 'Email', email: { equals: email } });
  const newStatus = paymentType === 'Membership' ? 'Member' : 'Event Attendee';

  if (results.length) {
    const pageId = results[0].id;
    const patch: Record<string, any> = { Status: selectProp(newStatus) };
    if (paymentType === 'Membership') {
      const existingPaymentDate = results[0].properties['Payment Date']?.date?.start;
      const existingSource      = results[0].properties['Onboarding Source']?.select?.name;
      if (!existingPaymentDate) patch['Payment Date'] = dateProp(new Date().toISOString().split('T')[0]);
      if (!existingSource)      patch['Onboarding Source'] = selectProp('Application');
    }
    await notionPatch(pageId, patch);
    return pageId;
  }

  if (!opts.createIfMissing) return null;

  // No existing record — create one for retargeting
  const newProps: Record<string, any> = {
    'Name':             titleProp(opts.name || email),
    'Email':            emailProp(email),
    'Status':           selectProp(newStatus),
    'Last Interaction': selectProp('Paid'),
    'Paid?':            checkProp(true),
  };
  if (paymentType === 'Membership') {
    newProps['Payment Date']     = dateProp(new Date().toISOString().split('T')[0]);
    newProps['Onboarding Source'] = selectProp('Unknown');
  }
  const page = await notionCreate(NOTION_CRM_DB_ID, newProps);
  console.log(`[paystack-webhook] Created new CRM record for ${email} (${newStatus})`);
  return page.id;
}

// Writes portal provision result back to CRM so we have a record
async function patchPortalProvisioned(crmPageId: string, portalUserId: string): Promise<void> {
  await notionPatch(crmPageId, {
    'Portal Provisioned': checkProp(true),
    'Portal User ID':     textProp(portalUserId),
  });
}

// Returns { id, created, magicLink } or null when config is missing
async function provisionPortalAccount(
  email: string,
  name: string,
  memberSince: string,
  renewalDate: string,
  plan: string,
): Promise<{ id: string; created: boolean; magicLink: string | null } | null> {
  if (!MEMBERS_API_TOKEN || !email) return null;
  const res = await fetch(`${MEMBERS_PORTAL_URL}/api/admin/invite`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${MEMBERS_API_TOKEN}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, name, memberSince, renewalDate, plan }),
  });
  if (!res.ok) throw new Error(`Portal invite error ${res.status}: ${await res.text()}`);
  const data = await res.json();
  return { id: data.id, created: data.created === true, magicLink: data.magicLink ?? null };
}

async function sendPaymentConfirmation(
  email: string,
  firstName: string,
  paymentType: 'Membership' | 'Event' | 'Other',
  itemName: string,
  magicLink?: string | null,
) {
  if (paymentType === 'Other') return;
  if (paymentType === 'Event') {
    await sendTemplate(TEMPLATE_EVENT_CONFIRMATION, { email, name: firstName }, { firstName, itemName });
    return;
  }
  // Membership onboarding — include all 4 step links
  const portalLink = magicLink ?? MEMBERS_PORTAL_URL;
  await sendTemplate(TEMPLATE_MEMBERSHIP_ONBOARDING, { email, name: firstName }, {
    firstName,
    itemName,
    portalLink,
    whatsappLink: PVC_WHATSAPP_GROUP_URL,
    onboardingFormLink: PVC_ONBOARDING_FORM_URL,
    bookingLink: PVC_BOOKING_URL,
  });
}

async function tag4MonthRenewal(email: string, name: string) {
  const renewalDate = new Date();
  renewalDate.setDate(renewalDate.getDate() + 105);
  const renewalStr = renewalDate.toISOString().split('T')[0];
  await enrollContact(email, {
    FIRSTNAME: name.split(' ')[0],
    RENEWAL_DUE: renewalStr,
    MEMBER_SINCE: new Date().toISOString().split('T')[0],
  }, [BREVO_LIST_4MONTH]);
}

function generateFormToken(paymentId: string, email: string): string {
  if (!MAGIC_LINK_SECRET) return '';
  return crypto.createHmac('sha256', MAGIC_LINK_SECRET).update(`${paymentId}:${email}`).digest('hex');
}

function isPadelTicket(itemName: string): boolean {
  const lower = itemName.toLowerCase();
  return lower.includes('padel social');
}

async function handlePadelPurchase(opts: {
  paymentId: string;
  email: string;
  name: string;
  firstName: string;
  amountRands: string;
  itemName: string;
  playing: string;
  ticketType: string;
  tier: string;
  utm_source?: string | null;
  utm_medium?: string | null;
  utm_campaign?: string | null;
  utm_content?: string | null;
}): Promise<void> {
  const { paymentId, email, name, firstName, amountRands, itemName, playing, ticketType, tier,
          utm_source, utm_medium, utm_campaign, utm_content } = opts;
  const tierLabel = tier === 'standard' ? 'Standard' : 'Early';

  // ── Webhook-side hard cap enforcement ──
  let rows: any[] = [];
  try { rows = await notionQuery(PADEL.NOTION_PADEL_DB_ID); } catch { /* non-fatal */ }
  const totalSold   = rows.length;
  const playersSold = rows.filter((r: any) => r.properties['Playing']?.select?.name === 'Yes').length;

  // If the event is now oversold, trigger a Paystack refund
  const oversoldTotal  = totalSold  >= PADEL.TICKET_CAP;
  const oversoldPlayer = playing === 'Yes' && playersSold >= PADEL.PLAYER_CAP;
  if (oversoldTotal || oversoldPlayer) {
    const reason = oversoldTotal ? 'Event sold out' : 'Player spots full';
    console.warn(`[paystack-webhook] Padel oversell detected (${reason}) — refunding ${paymentId}`);
    try {
      await fetch(`https://api.paystack.co/refund`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${import.meta.env.PAYSTACK_SECRET_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ transaction: paymentId }),
      });
    } catch (e: any) {
      console.error('[paystack-webhook] Padel refund failed:', e.message);
    }
    await postWebhook(import.meta.env.SLACK_FINANCE_URL ?? '', `⚠️ *Padel oversell refunded*\n*${name}* (${email}) | ${reason}\n*Ref:* ${paymentId}`);
    return;
  }

  // ── Generate form token ──
  const formToken = generateFormToken(paymentId, email);
  const formLink  = `${SITE_URL}/padel-confirm?token=${formToken}&ref=${paymentId}`;

  // ── Create Notion padel ticket row ──
  // NOTE: 4 UTM properties must be added manually in Notion as Text type:
  // "UTM Source", "UTM Medium", "UTM Campaign", "UTM Content"
  const purchasedAt = new Date().toISOString();
  const notionRow: Record<string, any> = {
    'Name':         titleProp(name),
    'Email':        emailProp(email),
    'Ticket Type':  selectProp(ticketType === 'member' ? 'PVC Member' : 'General Admission'),
    'Playing':      selectProp(playing === 'Yes' ? 'Yes' : 'No'),
    'Tier':         selectProp(tierLabel),
    'Payment ID':   textProp(paymentId),
    'Amount':       numProp(parseFloat(amountRands)),
    'Purchased At': dateProp(purchasedAt.split('T')[0]),
    'Form Token':   textProp(formToken),
    'Form Completed': checkProp(false),
    'Consent':      checkProp(false),
    'Refunded':     checkProp(false),
  };
  if (utm_source)   notionRow['UTM Source']   = textProp(utm_source);
  if (utm_medium)   notionRow['UTM Medium']   = textProp(utm_medium);
  if (utm_campaign) notionRow['UTM Campaign'] = textProp(utm_campaign);
  if (utm_content)  notionRow['UTM Content']  = textProp(utm_content);
  await notionCreate(PADEL.NOTION_PADEL_DB_ID, notionRow);

  // ── Brevo enrol into padel list ──
  await enrollContact(email, {
    FIRSTNAME: firstName,
    PADEL_PLAYING: playing === 'Yes' ? 'Yes' : 'No',
    PADEL_TICKET_TYPE: ticketType === 'member' ? 'Member' : 'GA',
    PADEL_TIER: tierLabel,
  }, [PADEL.BREVO_LIST_PADEL]);

  // ── Padel confirmation email (with .ics attachment) ──
  const icsBase64 = buildPadelIcs();
  await sendTemplate(
    PADEL.BREVO_TEMPLATE_PADEL_CONFIRM,
    { email, name: firstName },
    {
      firstName,
      playing:      playing === 'Yes' ? 'Yes, you\'re playing' : 'No, social only',
      ticketType:   `${ticketType === 'member' ? 'PVC Member' : 'General Admission'} · ${tierLabel} · R${amountRands}`,
      formLink,
      refundPolicy: PADEL.REFUND_POLICY,
      refundPolicyUrl: `${SITE_URL}/padel#refund-policy`,
      eventDate:    'Friday, 11 December 2026',
      venue:        PADEL.VENUE,
      address:      PADEL.ADDRESS,
      loungeEnd:     PADEL.LOUNGE_END,
      rainPlan:     PADEL.RAIN_PLAN,
    },
    [{ content: icsBase64, name: 'padel-social.ics' }],
  );

  // ── PostHog: padel_ticket_purchased ──
  if (POSTHOG_API_KEY) {
    try {
      await fetch(`${POSTHOG_HOST}/capture/`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          api_key: POSTHOG_API_KEY,
          event: 'padel_ticket_purchased',
          distinct_id: email,
          properties: {
            email, name, playing,
            ticket_type: ticketType,
            tier,
            amount_rands: parseFloat(amountRands),
            payment_id: paymentId,
            utm_source, utm_medium, utm_campaign, utm_content,
          },
        }),
      });
    } catch { /* non-fatal */ }
  }

  // ── Slack purchase notification ──
  const totalAfter   = totalSold + 1;
  const playersAfter = playing === 'Yes' ? playersSold + 1 : playersSold;
  const runningRevenue = rows.reduce((s: number, r: any) => s + (r.properties['Amount']?.number ?? 0), 0) + parseFloat(amountRands);
  await postWebhook(import.meta.env.SLACK_FINANCE_URL ?? '',
    `🎾 *Padel ticket sold!* R${amountRands}\n*${name}* (${email})\n*${playing === 'Yes' ? 'Playing' : 'Social only'}* | ${ticketType === 'member' ? 'Member' : 'GA'} · ${tierLabel}\n*Sold:* ${totalAfter}/${PADEL.TICKET_CAP} | ${playersAfter}/${PADEL.PLAYER_CAP} players\n*Revenue:* R${runningRevenue.toFixed(0)} | Break-even: ${PADEL.BREAK_EVEN} guests\n*Ref:* ${paymentId}`
  );
}

export const POST: APIRoute = async ({ request }) => {
  const body      = await request.text();
  const signature = request.headers.get('x-paystack-signature');

  if (!verifyPaystackSignature(body, signature, PAYSTACK_SECRET)) {
    console.warn('[paystack-webhook] Signature verification failed');
    return new Response('Unauthorized', { status: 401 });
  }

  let payload: any;
  try { payload = JSON.parse(body); } catch { return new Response('Invalid JSON', { status: 400 }); }

  if (payload.event !== 'charge.success') {
    console.log(`[paystack-webhook] Event ${payload.event} - no action`);
    return new Response('OK', { status: 200 });
  }

  // Art of Sales payments share this Paystack account: hand them to the Art of Sales handler and skip
  // every PVC step. See src/lib/artofsales-payment.ts for how they're recognised.
  console.log(`[paystack-webhook] ${payload.data?.reference ?? ''} ${describePaymentShape(payload.data ?? {})}`);
  if (isArtOfSalesPayment(payload.data ?? {})) {
    console.log(`[paystack-webhook] Art of Sales payment ${payload.data?.reference ?? ''} - forwarding, no PVC action`);
    const accepted = await forwardToArtOfSales(body, signature);
    return accepted ? new Response('OK', { status: 200 }) : new Response('Retry', { status: 502 });
  }

  const data        = payload.data ?? {};
  const amountRands = (data.amount / 100).toFixed(2);
  const paymentId   = data.reference ?? '';
  const email       = data.customer?.email ?? data.metadata?.email ?? '';
  const name        = data.metadata?.name ?? data.metadata?.custom_fields?.find((f: any) => f.variable_name === 'name')?.value ?? `${data.customer?.first_name ?? ''} ${data.customer?.last_name ?? ''}`.trim();
  const firstName   = name.split(' ')[0] ?? '';
  const itemName    = data.metadata?.item_name ?? data.metadata?.custom_fields?.find((f: any) => f.variable_name === 'item_name')?.value ?? data.plan?.name ?? 'PVC Payment';
  // Product-link payments (member Paystack page) won't carry metadata fields —
  // detect by product/plan name and fill in the right defaults.
  const isMemberProduct = itemName.toLowerCase().includes('member');
  const playing     = data.metadata?.playing    ?? (isMemberProduct ? 'Yes' : 'No');
  const ticketType  = data.metadata?.ticket_type ?? (isMemberProduct ? 'member' : 'ga');
  // Product-link payments (member padel) carry no metadata.tier — infer from amount charged.
  const tier        = data.metadata?.tier === 'standard' ? 'standard'
    : data.metadata?.tier === 'early' ? 'early'
    : isMemberProduct ? (parseFloat(amountRands) >= PADEL.PRICE_STANDARD_MEMBER / 100 ? 'standard' : 'early')
    : 'early';

  const utm_source   = data.metadata?.utm_source   ?? null;
  const utm_medium   = data.metadata?.utm_medium   ?? null;
  const utm_campaign = data.metadata?.utm_campaign ?? null;
  const utm_content  = data.metadata?.utm_content  ?? null;

  const lower = itemName.toLowerCase();
  const paymentType: 'Membership' | 'Event' | 'Other' =
    lower.includes('membership') ? 'Membership' :
    lower.includes('padel') || lower.includes('event') || lower.includes('dinner') || lower.includes('ticket') ||
    lower.includes('admission') || lower.includes('mastermind') || lower.includes('cape town') ||
    lower.includes('summit') || lower.includes('workshop') ? 'Event' :
    'Other';

  console.log(`[paystack-webhook] charge.success - ${name} R${amountRands} | ${paymentType}`);

  if (await isAlreadyProcessed(paymentId)) {
    console.log(`[paystack-webhook] Duplicate - ${paymentId} already processed, skipping`);
    return new Response('OK', { status: 200 });
  }

  const is4Month = itemName.includes('4-Month');

  waitUntil((async () => {
    const failures: string[] = [];
    const ref = paymentId; // shorthand for log prefix

    // 1. Finance entry — idempotency anchor; if this fails everything re-runs on replay
    try {
      await createFinanceEntry({ name, email, amount: amountRands, paymentId, itemName, paymentType });
    } catch (e: any) {
      failures.push('finance-entry');
      console.error(`[paystack-webhook] [${ref}] Finance entry failed:`, e.message);
    }

    // 1b. PostHog payment event
    await capturePayment(email, name, amountRands, paymentType, itemName, paymentId);

    // 1c. Padel-specific flow (email, Notion row, Brevo, Slack, cap enforcement)
    const isPadel = isPadelTicket(itemName);
    if (isPadel) {
      try {
        await handlePadelPurchase({ paymentId, email, name, firstName, amountRands, itemName, playing, ticketType, tier,
          utm_source, utm_medium, utm_campaign, utm_content });
      } catch (e: any) {
        failures.push('padel-purchase-flow');
        console.error(`[paystack-webhook] [${ref}] Padel flow failed:`, e.message);
      }
    }

    // 2. CRM status update — returns page ID we need to write portal result back
    let crmPageId: string | null = null;
    try {
      crmPageId = await updateCRMPaymentStatus(email, paymentType, { name, createIfMissing: isPadel });
      if (!crmPageId && paymentType !== 'Other') {
        failures.push('crm-record-not-found');
        console.warn(`[paystack-webhook] [${ref}] No CRM record found for ${email}`);
      }
    } catch (e: any) {
      failures.push('crm-update');
      console.error(`[paystack-webhook] [${ref}] CRM update failed:`, e.message);
    }

    if (paymentType === 'Membership') {
      // 3. Portal provision
      const memberSince  = new Date().toISOString();
      const renewalDate  = new Date(Date.now() + 120 * 86400000).toISOString(); // 120 days
      const plan         = is4Month ? '4-Month Membership' : 'Membership';
      let portalResult: { id: string; created: boolean; magicLink: string | null } | null = null;
      try {
        portalResult = await provisionPortalAccount(email, name, memberSince, renewalDate, plan);
        if (portalResult) {
          console.log(`[paystack-webhook] [${ref}] Portal ${portalResult.created ? 'created' : 'already existed'} for ${email}`);
        } else {
          console.warn(`[paystack-webhook] [${ref}] Portal provision skipped — MEMBERS_API_TOKEN not set`);
        }
      } catch (e: any) {
        failures.push('portal-provision');
        console.error(`[paystack-webhook] [${ref}] Portal provision failed:`, e.message);
      }

      // 4. Write portal result back to CRM so we have a record of provisioning
      if (portalResult && crmPageId) {
        try {
          await patchPortalProvisioned(crmPageId, portalResult.id);
        } catch (e: any) {
          failures.push('portal-crm-patch');
          console.error(`[paystack-webhook] [${ref}] Portal CRM patch failed:`, e.message);
        }
      }

      // 5. Onboarding email
      // Send only when account was newly created — prevents re-send on webhook replay
      // when portal.created === false the account already existed (replayed webhook)
      // when portalResult is null (provision failed/skipped) still send so member hears something
      const shouldEmail = portalResult === null || portalResult.created === true;
      if (shouldEmail) {
        try {
          await sendPaymentConfirmation(email, firstName, paymentType, itemName, portalResult?.magicLink);
        } catch (e: any) {
          failures.push('onboarding-email');
          console.error(`[paystack-webhook] [${ref}] Onboarding email failed:`, e.message);
        }
      }

    } else if (!isPadel) {
      // Non-membership, non-padel: generic event confirmation
      try {
        await sendPaymentConfirmation(email, firstName, paymentType, itemName);
      } catch (e: any) {
        failures.push('event-email');
        console.error(`[paystack-webhook] [${ref}] Event email failed:`, e.message);
      }
    }

    // 6. Slack payment notification (padel has its own in handlePadelPurchase)
    // Suppress @channel for test payments (ref starts with "test_")
    if (!isPadel) try {
      const isTest = paymentId.startsWith('test_');
      const mention = isTest ? '' : '<!channel> ';
      const testTag = isTest ? ' [TEST]' : '';
      await postWebhook(SLACK_FINANCE_URL, `${mention}💰 *New Payment (Paystack) - R${amountRands}${testTag}*\n*${name}* (${email})\n*Type:* ${paymentType} | *Item:* ${itemName}\n*Ref:* ${paymentId}`);
    } catch (e: any) {
      console.error(`[paystack-webhook] [${ref}] Slack notify failed:`, e.message);
    }

    // 7. 4-month renewal tag
    if (is4Month) {
      try {
        await tag4MonthRenewal(email, name);
      } catch (e: any) {
        failures.push('renewal-tag');
        console.error(`[paystack-webhook] [${ref}] Renewal tag failed:`, e.message);
      }
    }

    // 8. Alert Slack if anything needs manual recovery
    if (failures.length) {
      console.error(`[paystack-webhook] [${ref}] NEEDS RECOVERY — failed steps: ${failures.join(', ')}`);
      try {
        await postWebhook(SLACK_FINANCE_URL, `⚠️ *[NEEDS RECOVERY] Payment processed but steps failed*\n*Person:* ${name} (${email})\n*Ref:* ${paymentId} | *Type:* ${paymentType}\n*Failed:* ${failures.join(', ')}\nCheck Notion CRM and portal for this member.`);
      } catch {
        // Slack itself failed — at least it's in the Vercel logs
      }
    } else {
      console.log(`[paystack-webhook] [${ref}] All steps completed for ${name}`);
    }
  })());

  return new Response('OK', { status: 200 });
};
