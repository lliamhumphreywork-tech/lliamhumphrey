// Tally API client (https://api.tally.so, Bearer key). Rate limit is 100 requests a minute.
const BASE = 'https://api.tally.so';

export interface TallySubmission { id: string; submittedAt: string; isCompleted: boolean; responses: { questionId: string; answer: unknown }[] }
export interface TallyQuestion { id: string; type: string; title?: string | null }
export interface TallyForm { questions: TallyQuestion[]; submissions: TallySubmission[] }

export const FORMS = { membership: 'jarg7Y', foundingDinner: '5B5j6E', capeTown: 'J94gk4' } as const;

export async function fetchSubmissions(key: string, formId: string, opts: { startDate?: string; endDate?: string } = {}): Promise<TallyForm> {
  const out: TallySubmission[] = [];
  let questions: TallyQuestion[] = [];
  for (let page = 1; page <= 20; page++) {
    const url = new URL(`${BASE}/forms/${formId}/submissions`);
    url.searchParams.set('page', String(page)); url.searchParams.set('limit', '500'); url.searchParams.set('filter', 'completed');
    if (opts.startDate) url.searchParams.set('startDate', opts.startDate);
    if (opts.endDate) url.searchParams.set('endDate', opts.endDate);
    const res = await fetch(url, { headers: { Authorization: `Bearer ${key}` } });
    if (res.status === 429) { await new Promise(r => setTimeout(r, 4000)); page--; continue; }
    if (!res.ok) throw new Error(`Tally ${res.status} on form ${formId}`);
    const j = await res.json();
    if (page === 1) questions = (j.questions ?? []).map((q: any) => ({ id: q.id, type: q.type, title: q.title ?? q.label ?? null }));
    out.push(...(j.submissions ?? []).map((s: any) => ({ id: s.id, submittedAt: s.submittedAt, isCompleted: !!s.isCompleted, responses: (s.responses ?? []).map((r: any) => ({ questionId: r.questionId, answer: r.answer })) })));
    if (!j.hasMore) break;
  }
  return { questions, submissions: out };
}

// Email answers and hidden fields, pulled out of one submission
export function readSubmission(form: TallyForm, s: TallySubmission) {
  const type = new Map(form.questions.map(q => [q.id, q.type]));
  const title = new Map(form.questions.map(q => [q.id, (q.title ?? '').toLowerCase()]));
  let email = '', heard = '';
  const hidden: Record<string, string> = {};
  for (const r of s.responses) {
    const t = type.get(r.questionId);
    if (t === 'INPUT_EMAIL' && typeof r.answer === 'string') email = r.answer.trim().toLowerCase();
    else if (t === 'HIDDEN_FIELDS' && r.answer && typeof r.answer === 'object') for (const [k, v] of Object.entries(r.answer as Record<string, unknown>)) hidden[k] = String(v);
    else if ((title.get(r.questionId) ?? '').includes('how did you hear') && typeof r.answer === 'string') heard = r.answer.trim();
  }
  return { email, heard, hidden, at: s.submittedAt };
}

export const isTestEmail = (e: string) => e.includes('lliamhumphreywork');
