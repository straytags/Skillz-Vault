import { canonicalAppName, inferAppNames } from './apps/registry';

export type SkillClassification = { tags: string[]; apps: string[] };
export const MAX_CLASSIFICATION_LABELS = 12;
export const MAX_CLASSIFICATION_LABEL_LENGTH = 64;

// Covers the 39 source tags in the 1,653-skill starter catalog without modifying it.
export const PRIMARY_SKILL_CATEGORIES = [
  'development', 'testing', 'devops', 'security', 'ai-automation', 'data-analytics',
  'design', 'writing', 'research', 'marketing', 'product-management', 'sales', 'operations',
] as const;

const categoryGroups: Record<string, string[]> = {
  development: ['frontend', 'backend', 'api-development', 'mobile-development', 'software-architecture', 'python', 'typescript', 'javascript', 'java', 'dotnet', 'react', 'go', 'css', 'nextjs', 'rust'],
  testing: ['debugging', 'code-review', 'accessibility', 'performance', 'qa'],
  devops: ['cloud', 'terraform', 'kubernetes'],
  'ai-automation': ['artificial-intelligence-agents', 'model-context-protocol', 'automation', 'ai', 'mcp'],
  'data-analytics': ['database', 'postgresql', 'data-analysis', 'analytics'],
  design: ['animation', '3d', 'images', 'video', 'audio', 'ui', 'ux'],
  writing: ['documentation', 'documents', 'copywriting', 'literature'],
  marketing: ['search-engine-optimization', 'seo', 'advertising'],
  sales: ['ecommerce', 'e-commerce', 'marketplace'],
  operations: ['external-tools', 'integrations'],
};

export function primaryCategoriesForTags(tags: string[]): string[] {
  return [...new Set(tags.flatMap(tag => {
    const normalized = tag.trim().toLowerCase().replace(/[\s_]+/g, '-');
    if ((PRIMARY_SKILL_CATEGORIES as readonly string[]).includes(normalized)) return [normalized];
    return Object.entries(categoryGroups).filter(([, aliases]) => aliases.includes(normalized)).map(([category]) => category);
  }))];
}

const tagRules: [string, RegExp][] = [
  ['development', /\b(frontend|front end|backend|back end|react|next\.?js|css|html|api|coding|programming|software architecture|mobile app|python|typescript|javascript|rust|java|golang|dotnet)\b|разработк|фронтенд|бэкенд|программирован/iu],
  ['testing', /\b(testing|tests|test automation|playwright|qa|vitest|pytest|debugging|code review|accessibility|wcag|a11y|(?:web|website|application|runtime|code) performance|performance (?:audit|testing|optimization)|profiling)\b|тестирован|отладк|доступност|производительност/iu],
  ['security', /\b(security|threat model|vulnerabilit\w*)\b|безопасност/iu],
  ['devops', /\b(devops|deployment|docker|kubernetes|terraform|cloud|ci\/cd)\b|развёртыван|облачн/iu],
  ['ai-automation', /\b(ai agents?|agentic|llm|machine learning|mcp|model context protocol|workflow automation|automate workflows|prompt engineering)\b|автоматизаци|машинное обучение|нейросет/iu],
  ['data-analytics', /\b(data analysis|analytics|reports|spreadsheet|xlsx|excel|database|sql|postgresql)\b|аналитик|анализ.*данных|отчёт|отчет|баз[аы] данных/iu],
  ['design', /\b(design|typography|visual|ui|ux|branding|animation|animate|motion|gsap|3d|blender|three\.?js|webgl|svg|image generation|image editing|photoshop|illustration|portrait|video|cinematic|storyboard|actor style|method acting|audio|sound|speech|music)\b|дизайн|типограф|анимаци|изображени|иллюстраци|видео|раскадров|аудио|озвуч/iu],
  ['writing', /\b(writing|copywriting|editorial|blog|storytelling|literature|documentation|documents|docx|pdf|presentations|slides)\b|написани|редактур|литератур|документ|презентаци/iu],
  ['marketing', /\b(marketing|advertising|campaign|seo|social media)\b|маркетинг|реклам/iu],
  ['product-management', /\b(product management|product strategy|roadmap|product discovery|user stories|prioritization)\b|управлени.*продукт|продуктов|приоритизаци/iu],
  ['sales', /\b(sales|crm|ecommerce|e commerce|marketplace|ozon|wildberries)\b|маркетплейс|продаж/iu],
  ['operations', /\b(operations|integration|integrations|scheduling|calendar|inbox|task management|customer support|business process)\b|интеграци|расписани|календар|бизнес.процесс/iu],
  ['research', /\b(research|literature review)\b|исследован/iu],
];

export function normalizeClassificationLabels(value: unknown, kind: 'tags' | 'apps'): string[] {
  if (!Array.isArray(value)) return [];
  const labels = new Map<string, string>();
  for (const item of value) {
    if (typeof item !== 'string') continue;
    let label = item.trim().replace(/\s+/g, ' ');
    if (!label || Array.from(label).length > MAX_CLASSIFICATION_LABEL_LENGTH || /[\u0000-\u001f]/.test(item)) continue;
    if (kind === 'tags') label = label.toLowerCase();
    else label = canonicalAppName(label);
    if (!labels.has(label.toLowerCase())) labels.set(label.toLowerCase(), label);
    if (labels.size >= MAX_CLASSIFICATION_LABELS) break;
  }
  return [...labels.values()];
}

export function normalizeClassification(value: Partial<SkillClassification>): SkillClassification {
  return { tags: normalizeClassificationLabels(value.tags, 'tags'), apps: normalizeClassificationLabels(value.apps, 'apps') };
}

// Read only simple string/list fields at the root or under metadata. Never interpret
// YAML tags, aliases, objects, or indented examples in description blocks as labels.
function readFields(frontmatter: string, keys: string[]): string[] {
  const lines = frontmatter.slice(0, 65536).split(/\r?\n/);
  const values: string[] = [];
  let inMetadata = false;
  let metadataIndent: number | null = null;
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(/^( *)([\w-]+):\s*(.*?)\s*$/);
    if (!match) continue;
    const indent = match[1].length;
    const key = match[2].toLowerCase().replace(/[-_]/g, '');
    if (indent === 0) { inMetadata = key === 'metadata'; metadataIndent = null; }
    else if (inMetadata && metadataIndent === null) metadataIndent = indent;
    if (indent !== 0 && (!inMetadata || indent !== metadataIndent)) continue;
    if (!keys.includes(key)) continue;
    let raw = match[3];
    if (!raw) {
      const parts: string[] = [];
      while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1]) && lines[i + 1].search(/\S/) >= indent) {
        parts.push(lines[++i].replace(/^\s*-\s+/, ''));
      }
      raw = parts.join(',');
    }
    if (/^[|>&*!{]/.test(raw)) continue;
    const tokens = raw.replace(/^\[|\]\s*(?:#.*)?$/g, '').match(/"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^,]+/g) ?? [];
    for (const token of tokens) {
      const trimmed = token.trim().replace(/\s+#.*$/, '');
      const label = trimmed.replace(/^(['"])(.*)\1$/, '$2');
      if (label && !/[\[\]{}]/.test(label)) values.push(label);
    }
  }
  return values;
}

export function classifySkill(input: {
  name: string; description?: string | null; markdown?: string; frontmatter?: string;
  metadata?: { tags?: string[]; requiredApp?: string } | null;
}): SkillClassification {
  const frontmatter = input.frontmatter ?? input.markdown?.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1] ?? '';
  const text = `${input.name} ${input.description ?? ''}`.slice(0, 16000).replace(/[_-]/g, ' ');
  const tags = input.metadata?.tags?.length ? input.metadata.tags : readFields(frontmatter, ['tags', 'keywords', 'category', 'categories']);
  const apps = input.metadata?.requiredApp?.trim() ? input.metadata.requiredApp.split(',') : readFields(frontmatter, ['apps', 'app', 'requiredapp', 'requiredapps']);
  const compatibility = readFields(frontmatter, ['compatibility']).join(' ');
  const categories = primaryCategoriesForTags(tags);
  return normalizeClassification({
    tags: categories.length ? categories : tagRules.filter(([, pattern]) => pattern.test(`${text} ${tags.join(' ')}`)).map(([label]) => label),
    apps: apps.length ? apps : inferAppNames(`${text} ${compatibility}`),
  });
}
