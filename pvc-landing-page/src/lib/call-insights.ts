// Which Fathom calls matter, and keeping private details out of Notion.
export type CallType = 'Application' | 'Onboarding' | 'Sales';

const EXCLUDE = /impromptu|masterclass|master class|\bboard\b|content|community|roundtable|partnership|founding members|setter|\bss\b|skarvy|project clover|\bonyx\b|garrin|imani and lesego|meeting with liam|fatima|nhlanhla/i;

// Title rules: onboarding and application calls, plus named one-to-one meets with a prospect
export function classifyCall(title: string): CallType | null {
  const t = (title || '').trim();
  if (!t || EXCLUDE.test(t)) return null;
  if (/onboard|onbaord/i.test(t)) return 'Onboarding';
  if (/application/i.test(t)) return 'Application';
  if (/\bmeet\b|\b(x|and)\s+lliam\b|\blliam\s+x\b|\bwith liam\b/i.test(t)) return 'Sales';
  return null;
}

// Call Insights never hold phone numbers, emails or money figures
export function redact(text: string): string {
  return (text || '')
    .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[email]')
    .replace(/(?:\+?\d[\s().-]?){9,}\d/g, '[phone]')
    .replace(/(?:R|ZAR|\$|USD|€|£)\s?\d[\d\s,.]*(?:\s?(?:k|m|mil|million|thousand|bn))?\b(?:\s?(?:per|a|\/)\s?(?:month|mo|year|yr|week))?/gi, '[amount]')
    .replace(/\b\d[\d,.]*\s?(?:k|m)\b(?:\s?(?:per|a|\/)\s?(?:month|mo|year|yr))?/gi, '[amount]')
    .replace(/\b\d[\d\s,.]*\s?(?:million|thousand|billion)\b(?:\s?(?:rand|dollars|usd|zar))?/gi, '[amount]')
    .replace(/\b\d[\d\s,.]*\s?(?:rand|dollars|usd|zar)\b/gi, '[amount]');
}

// First name from titles like "Clayton x Lliam Private Victories Application Call"
export function whoFrom(title: string): string {
  const m = (title || '').match(/^(.+?)\s+(?:x|and|&)\s+lliam/i) || (title || '').match(/lliam\s+x\s+(.+?)(?:\s+meet|\s*$)/i);
  return m ? m[1].trim() : '';
}
