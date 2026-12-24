export type SkillCatalogLocale = "ru" | "ja" | "zh-Hans" | "de" | "fr" | "es";

export type LocalizedSkillText = {
  description?: string;
};

export type Skill = {
  id: string;
  name: string;
  sourceRepo: string;
  sourcePath: string;
  description: string;
  requiredApp?: string;
  worksWellWith?: string[];
  notes?: string;
  tags: string[];
  versionKey: string;
  license?: string;
  attribution?: string;
  group?: string;
  i18n?: Partial<Record<SkillCatalogLocale, LocalizedSkillText>>;
};
