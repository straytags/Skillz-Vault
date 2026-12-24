import reference from './registry.json';

export type AppReference = { name: string; aliases: string[]; detect: string[]; source: string; publisher?: string };
export const APP_REGISTRY: readonly AppReference[] = reference.apps;

export function normalizeAppTerm(value: string): string {
  return value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

// Ambiguous aliases are not allowed to silently select the first registry entry.
const names = new Map<string, AppReference | null>();
for (const app of APP_REGISTRY) {
  for (const value of [app.name, ...app.aliases]) {
    const key = normalizeAppTerm(value);
    const existing = names.get(key);
    names.set(key, existing === undefined || existing?.name === app.name ? app : null);
  }
}

export function canonicalAppName(value: string): string {
  return names.get(normalizeAppTerm(value))?.name ?? value.trim();
}

export function appMatchesQuery(name: string, query: string): boolean {
  const term = normalizeAppTerm(query);
  const app = names.get(normalizeAppTerm(name));
  return [name, ...(app?.aliases ?? [])].some(value => normalizeAppTerm(value).includes(term));
}

const searchable = APP_REGISTRY.map(app => ({ app, terms: [app.name, ...app.aliases].map(normalizeAppTerm) }));
const featured = ['Photoshop', 'Figma', 'Blender', 'Excel', 'Word', 'GitHub', 'Google Sheets', 'Playwright'];
export function searchAppRegistry(query: string, excluded: string[] = [], limit = 8): AppReference[] {
  const term = normalizeAppTerm(query);
  const excludedNames = new Set(excluded.map(value => normalizeAppTerm(canonicalAppName(value))));
  return searchable.filter(({ app, terms }) => !excludedNames.has(normalizeAppTerm(app.name)) && terms.some(value => value.includes(term)))
    .map(({ app, terms }) => ({ app, rank: !term ? (featured.includes(app.name) ? featured.indexOf(app.name) : featured.length) : terms.includes(term) ? 0 : terms.some(value => value.startsWith(term)) ? 1 : 2 }))
    .sort((a, b) => a.rank - b.rank || a.app.name.localeCompare(b.app.name))
    .slice(0, Math.max(0, limit)).map(({ app }) => app);
}

type Match = { name: string; words: string[]; contextual: boolean };
const firstWords = new Map<string, Match[]>();
const ambiguousNames = new Set(['agent', 'agents', 'code', 'access', 'word', 'linear', 'signal', 'cursor', 'arc', 'warp', 'flow', 'everything', 'outline', 'copy', 'share', 'task', 'tasks', 'craft', 'wave', 'open', 'close', 'aqua', 'brave', 'go', 'love', 'windows', 'terminal', 'text', 'search', 'table', 'file', 'fork', 'screen', 'bottom', 'render', 'notion', 'zoom', 'clerk', 'stripe']);
for (const app of APP_REGISTRY) {
  const strong = new Set(app.detect.map(normalizeAppTerm));
  for (const alias of new Set([normalizeAppTerm(app.name), ...strong])) {
    // Short abbreviations can be selected explicitly, but are never guessed.
    if (alias.length < 4 && !(alias.length === 3 && /\d/.test(alias) && strong.has(alias))) continue;
    if (!strong.has(alias) && ambiguousNames.has(alias)) continue;
    const words = alias.split(' ');
    const candidates = firstWords.get(words[0]) ?? [];
    candidates.push({ name: app.name, words, contextual: !strong.has(alias) });
    firstWords.set(words[0], candidates);
  }
}
const productContext = /\b(app|application|software|tool|editor|browser|workspace|plugin|integration)\b|приложени|программ|редактор|браузер|плагин|интеграци/u;

export function inferAppNames(text: string): string[] {
  const words = normalizeAppTerm(text.slice(0, 18000)).split(' ');
  const found = new Map<string, number>();
  for (let index = 0; index < words.length; index++) {
    const matches = (firstWords.get(words[index]) ?? []).filter(candidate =>
      candidate.words.every((word, offset) => words[index + offset] === word));
    const longest = Math.max(0, ...matches.map(match => match.words.length));
    for (const match of matches) {
      // "GitHub Desktop" should not also become the generic "GitHub" label.
      if (match.words.length !== longest) continue;
      const context = words.slice(Math.max(0, index - 4), index).concat(words.slice(index + longest, index + longest + 4)).join(' ');
      if (match.contextual && !productContext.test(context)) continue;
      if (!found.has(match.name)) found.set(match.name, index);
    }
  }
  return [...found].sort((a, b) => a[1] - b[1]).map(([name]) => name);
}

export function countAppSkills(groups: Iterable<readonly string[]>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const apps of groups) {
    for (const app of new Set(apps.map(canonicalAppName).filter(Boolean))) counts.set(app, (counts.get(app) ?? 0) + 1);
  }
  return counts;
}
