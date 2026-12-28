// Picks the right Member Intelligence row for a person. Pure on purpose, so it can be tested without Notion.
// Never matches on first name alone: two Daniels must never share a row.
export interface MIRow { id: string; name: string; email: string; crmPageId: string }

export const normName = (v: string) =>
  String(v ?? '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();

export type MatchHow = 'email' | 'crm-link' | 'full-name' | 'full-name+email' | 'ambiguous' | 'none';

export function matchMI(rows: MIRow[], crmIdsForEmail: string[], fullName: string, email: string): { row: MIRow | null; how: MatchHow } {
  const mail = String(email || '').trim().toLowerCase();
  if (mail) {
    const m = rows.filter(r => r.email && r.email.toLowerCase() === mail);
    if (m.length === 1) return { row: m[0], how: 'email' };
  }
  if (crmIdsForEmail.length) {
    const ids = new Set(crmIdsForEmail);
    const m = rows.filter(r => r.crmPageId && ids.has(r.crmPageId));
    if (m.length === 1) return { row: m[0], how: 'crm-link' };
  }
  const n = normName(fullName);
  const byName = rows.filter(r => normName(r.name) === n);
  if (byName.length === 1) return { row: byName[0], how: 'full-name' };
  if (byName.length > 1) {
    const both = byName.filter(r => r.email && r.email.toLowerCase() === mail);
    return both.length === 1 ? { row: both[0], how: 'full-name+email' } : { row: null, how: 'ambiguous' };
  }
  return { row: null, how: 'none' };
}

// Notion page -> MIRow
export function toMIRow(page: any): MIRow {
  const p = page.properties ?? {};
  const txt = (k: string) => (p[k]?.rich_text ?? []).map((t: any) => t.plain_text).join('').trim();
  return {
    id: page.id,
    name: (p.Member?.title ?? []).map((t: any) => t.plain_text).join(''),
    email: p.Email?.email ?? '',
    crmPageId: txt('CRM Page ID'),
  };
}
