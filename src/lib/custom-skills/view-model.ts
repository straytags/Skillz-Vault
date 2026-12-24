import type { Skill } from '../catalog/types';
import { normalizeSearch } from '../catalog/filter';
import { buildSkillIndex, filterIndexedSkills, sortIndexedSkills, type CatalogSortMode, type IndexedSkill } from '../catalog/view-model';
import type { Locale } from '../i18n/ui';

export type CustomSkillReference = { name: string; sizeBytes: number };
export type CustomSkill = {
  id: string;
  name: string;
  description?: string | null;
  markdown: string;
  references: CustomSkillReference[];
  metadata?: Pick<Skill, 'sourceRepo' | 'sourcePath' | 'tags' | 'requiredApp' | 'license' | 'i18n'> | null;
};
export type DisplayedCustomSkill = CustomSkill & { displayDescription: string };
export type CustomSkillIndex = { items: IndexedSkill[]; originals: Map<string, CustomSkill> };

// Normalize the full Markdown once per library/locale change, not on every keystroke.
export function indexCustomSkills(skills: CustomSkill[], locale: Locale): CustomSkillIndex {
  const originals = new Map(skills.map(skill => [skill.id, skill]));
  const items = buildSkillIndex(skills.map(skill => ({
    sourceRepo: '', sourcePath: '', tags: [], versionKey: 'local',
    ...skill.metadata, id: skill.id, name: skill.name, description: skill.description ?? '',
  })), locale);
  for (const item of items) {
    item.searchableText = normalizeSearch(`${item.searchableText} ${originals.get(item.skill.id)?.markdown ?? ''}`);
  }
  return { items, originals };
}

export function selectCustomSkills(index: CustomSkillIndex, options: {
  query: string; tags: string[]; requiredApps: string[];
  enabledIds: Set<string>; favoriteIds: Set<string>;
  enabledOnly: boolean; favoritesOnly: boolean;
  sortMode: CatalogSortMode; collator: Intl.Collator;
}): DisplayedCustomSkill[] {
  const filtered = filterIndexedSkills(index.items, options).filter(item =>
    (!options.enabledOnly || options.enabledIds.has(item.skill.id)) &&
    (!options.favoritesOnly || options.favoriteIds.has(`custom:${item.skill.id}`)),
  );
  return sortIndexedSkills(filtered, { ...options, enabledSkillIds: options.enabledIds }).map(item => ({
    ...index.originals.get(item.skill.id)!, displayDescription: item.localized.description,
  }));
}
