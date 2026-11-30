// Art of Sales shares PVC's Paystack account, and Paystack only allows one webhook URL per account.
// Every payment lands on PVC's /api/paystack-webhook first. Payments that are clearly Art of Sales are
// forwarded, byte for byte with Paystack's original signature, to the Art of Sales handler on
// lliamhumphrey.com, and skip every PVC step (finance entry, CRM, portal, emails, Slack).
// Anything without an Art of Sales marker stays on the normal PVC path, exactly as before.
//
// A payment counts as Art of Sales only if one of these says so:
//   - its plan code is one of AOS_PLAN_CODES (the "Art Of Sales Payment Plan", R667 monthly)
//   - its plan name contains "art of sales"
//   - metadata.product is "artofsales"
//   - a product, item, page or plan name anywhere in the metadata contains "art of sales"
//     (custom form answers and the payer's own name are never looked at)
//   - a Paystack link in the metadata (e.g. referrer paystack.com/pay/... or /buy/...) contains
//     "artofsales" or "art-of-sales"
// So every Art of Sales product, page or plan in Paystack must have "Art of Sales" in its name.

// Paystack plan codes that are always Art of Sales.
const AOS_PLAN_CODES = ['PLN_1tf71tmfa6x1ft0']; // Art Of Sales Payment Plan, ZAR 667 monthly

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

const isAosName = (v: unknown): boolean => norm(v).includes('art of sales');
const PAYSTACK_LINK_RE = /paystack\.(com|shop|co)\//i;
const isAosLink = (v: unknown): boolean =>
  typeof v === 'string' && PAYSTACK_LINK_RE.test(v) && /(artofsales|art-of-sales)/i.test(v);

// Keys whose text values can name what was bought. Payer details and custom form answers are excluded.
const NAME_KEY_RE = /(product|item|plan|page|title|name)/i;
const SKIP_KEYS = new Set(['custom_fields', 'customer', 'email', 'first_name', 'last_name', 'phone', 'display_name', 'variable_name']);

// Plan can arrive as an object ({ name, plan_code }), a bare code string, or an empty object.
function planOf(data: any): { code: string; name: string } {
  const p = data?.plan, po = data?.plan_object;
  const code = typeof p === 'string' ? p : (p?.plan_code ?? po?.plan_code ?? '');
  const name = (p && typeof p === 'object' ? p.name : '') || po?.name || '';
  return { code: String(code || ''), name: String(name || '') };
}

// Walks the metadata (a few levels deep) looking for an Art of Sales product/item/page name or Paystack link.
function metadataSaysAos(node: any, depth: number, key: string): boolean {
  if (depth > 4 || node == null) return false;
  if (typeof node === 'string') {
    if (isAosLink(node)) return true;
    // The top-level "name" is the payer's name in PVC's own checkouts; only nested names (e.g. a product's) count.
    return NAME_KEY_RE.test(key) && !(depth === 1 && key === 'name') && isAosName(node);
  }
  if (Array.isArray(node)) return node.some((v) => metadataSaysAos(v, depth + 1, key));
  if (typeof node === 'object') {
    return Object.entries(node).some(([k, v]) => !SKIP_KEYS.has(k) && metadataSaysAos(v, depth + 1, k));
  }
  return false;
}

export function isArtOfSalesPayment(data: any): boolean {
  const plan = planOf(data);
  if (AOS_PLAN_CODES.includes(plan.code) || isAosName(plan.name)) return true;

  const meta = metadataOf(data);
  if (norm(meta.product).replace(/ /g, '') === 'artofsales') return true;

  // Custom fields: only a field whose variable name is about the item/product counts (never form answers).
  const customFields: any[] = Array.isArray(meta.custom_fields) ? meta.custom_fields : [];
  if (customFields.some((f) => f && /^(item|product)(_name)?$/.test(String(f.variable_name || '')) && isAosName(f.value))) return true;

  return metadataSaysAos(meta, 0, '');
}

// A privacy-safe outline of a payment for the logs: metadata field names, Paystack links and the plan.
// No names, emails, phone numbers or form answers. Used to check how Paystack describes each product.
export function describePaymentShape(data: any): string {
  const meta = metadataOf(data);
  const keys: string[] = [];
  const links: string[] = [];
  const walk = (node: any, path: string, depth: number) => {
    if (depth > 4 || node == null) return;
    if (typeof node === 'string') { if (PAYSTACK_LINK_RE.test(node)) links.push(node.split('?')[0]); return; }
    if (Array.isArray(node)) { node.slice(0, 5).forEach((v, i) => walk(v, `${path}[${i}]`, depth + 1)); return; }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) { keys.push(path ? `${path}.${k}` : k); if (k !== 'custom_fields') walk(v, path ? `${path}.${k}` : k, depth + 1); }
    }
  };
  walk(meta, '', 0);
  const plan = planOf(data);
  return `metadata keys=[${keys.join(',')}] links=[${links.join(',')}] plan=${plan.code || '-'}${plan.name ? ` "${plan.name}"` : ''}`;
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
