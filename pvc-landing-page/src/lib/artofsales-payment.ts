// Art of Sales shares PVC's Paystack account, and Paystack only allows one webhook URL per account.
// Every payment lands on PVC's /api/paystack-webhook first. Payments that are clearly Art of Sales are
// forwarded, byte for byte with Paystack's original signature, to the Art of Sales handler on
// lliamhumphrey.com, and skip every PVC step (finance entry, CRM, portal, emails, Slack).
// Anything without an Art of Sales marker stays on the normal PVC path, exactly as before.
//
// A payment counts as Art of Sales only if one of these says so:
//   - metadata.product is "artofsales"
//   - the item name (metadata.item_name, custom field "item_name", or the plan name) contains "art of sales"
//   - the Paystack payment page it came from (metadata.referrer) has "artofsales" or "art-of-sales" in its address
// So every Art of Sales payment page or link must be named "Art of Sales ..." with a URL slug like
// paystack.com/pay/art-of-sales-...

export const AOS_WEBHOOK_URL = 'https://lliamhumphrey.com/api/paystack-webhook';
const AOS_FORWARD_TIMEOUT_MS = 8000;

// Paystack sometimes sends metadata as a JSON string (or an empty string) instead of an object.
function metadataOf(data: any): Record<string, any> {
  const m = data?.metadata;
  if (m && typeof m === 'object') return m;
  if (typeof m === 'string' && m.trim().startsWith('{')) {
    try { const parsed = JSON.parse(m); return parsed && typeof parsed === 'object' ? parsed : {}; } catch { return {}; }
  }
  return {};
}

const norm = (v: unknown): string => (typeof v === 'string' ? v : '').toLowerCase().replace(/[\s_-]+/g, ' ').trim();

export function isArtOfSalesPayment(data: any): boolean {
  const meta = metadataOf(data);
  if (norm(meta.product).replace(/ /g, '') === 'artofsales') return true;

  const customFields: any[] = Array.isArray(meta.custom_fields) ? meta.custom_fields : [];
  const itemField = customFields.find((f) => f && f.variable_name === 'item_name');
  const names = [meta.item_name, itemField && itemField.value, data?.plan?.name, data?.plan_object?.name];
  if (names.some((n) => norm(n).includes('art of sales'))) return true;

  const referrer = typeof meta.referrer === 'string' ? meta.referrer.toLowerCase() : '';
  if (/paystack\.(com|shop)\//.test(referrer) && /(artofsales|art-of-sales)/.test(referrer)) return true;

  return false;
}

// Sends the untouched Paystack request on to the Art of Sales handler. Returns true only when it was
// accepted (2xx). On false, PVC's webhook answers non-2xx so Paystack retries; the AoS handler ignores repeats.
export async function forwardToArtOfSales(body: string, signature: string | null): Promise<boolean> {
  try {
    const res = await fetch(AOS_WEBHOOK_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': signature ?? '' },
      body,
      signal: AbortSignal.timeout(AOS_FORWARD_TIMEOUT_MS),
    });
    if (!res.ok) console.error(`[paystack-webhook] Art of Sales forward returned ${res.status}`);
    return res.ok;
  } catch (e: any) {
    console.error('[paystack-webhook] Art of Sales forward failed:', e?.name ?? 'error');
    return false;
  }
}
