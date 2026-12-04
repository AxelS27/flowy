export const BUILTIN_APP_KEYTERMS: readonly string[] = [
  'Spotify',
  'Chrome',
  'Discord',
  'VS Code',
  'Word',
  'Excel',
  'Zoom',
  'Teams',
  'WhatsApp',
  'YouTube',
];

export const MAX_KEYTERMS = 50;
const MAX_KEYTERM_LENGTH = 50;

export function buildKeyterms(routineNames: unknown): string[] {
  const names: unknown[] = Array.isArray(routineNames) ? routineNames : [];
  const seen = new Set<string>();
  const result: string[] = [];

  const candidates = [
    ...names.filter((n): n is string => typeof n === 'string'),
    ...BUILTIN_APP_KEYTERMS,
  ];
  for (const raw of candidates) {
    const term = raw.trim().replace(/\s+/g, ' ');
    if (!term || term.length > MAX_KEYTERM_LENGTH) continue;
    const key = term.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(term);
    if (result.length >= MAX_KEYTERMS) break;
  }
  return result;
}
