// Circuit applications: where the person came from. Pure, so it can be tested without Notion.
// The carousel DM sends a link ending in ?src=circuit-carousel, so "Circuit carousel" is recorded exactly.
const KNOWN: Record<string, string> = {
  'circuit-carousel': 'Circuit carousel',
  'carousel': 'Circuit carousel',
  'instagram': 'Instagram',
  'ig': 'Instagram',
  'website': 'Website',
};

export function cleanSource(raw: unknown): { source: string; tag: string } {
  const tag = String(raw ?? '').toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 40);
  if (!tag) return { source: 'Website', tag: '' };          // arrived with no tag
  return { source: KNOWN[tag] ?? 'Other', tag };            // unknown tags are still kept in "Source tag"
}
