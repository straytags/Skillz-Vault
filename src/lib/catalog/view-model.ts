import type { Locale } from "@/src/lib/i18n/ui";
import { getSkillLocaleText, localizeSkill } from "@/src/lib/i18n/ui";
import { normalizeSearch, splitRequiredApps } from "@/src/lib/catalog/filter";
import type { Skill } from "@/src/lib/catalog/types";

export type CatalogSortMode =
  | "name-asc"
  | "name-desc"
  | "source-asc"
  | "source-desc"
  | "enabled-first"
  | "disabled-first";

export type SkillDisplayText = ReturnType<typeof localizeSkill>;

export type SkillAgentCompatibility = {
  label: string;
  tag: string;
};

export type IndexedSkill = {
  skill: Skill;
  localized: SkillDisplayText;
  searchableText: string;
  tagSet: Set<string>;
  requiredApps: string[];
  requiredAppSet: Set<string>;
  displayRequiredApps: string[];
  displayTags: string[];
  worksBestWith: SkillAgentCompatibility[];
  sourceLabel: string;
  sortName: string;
  sortSourcePath: string;
  sortSourceRepo: string;
};

export type IndexedSkillFilter = {
  query: string;
  requiredApps?: string[];
  tags: string[];
};

export function isAgentCompatibilityTag(tag: string) {
  const normalized = tag.trim().toLowerCase();
  return normalized === "codex"
    || normalized === "claude"
    || normalized === "claude-code"
    || normalized === "claude code"
    || normalized === "cursor"
    || normalized === "custom-agent"
    || normalized === "custom agent";
}

export function formatAgentCompatibilityLabel(tag: string) {
  const normalized = tag.trim().toLowerCase();
  if (normalized === "claude" || normalized === "claude-code" || normalized === "claude code") {
    return "Claude Code";
  }
  if (normalized === "custom-agent" || normalized === "custom agent") {
    return "Custom agent";
  }
  if (normalized === "cursor") {
    return "Cursor";
  }
  return "Codex";
}

export function tagForAgentCompatibilityLabel(label: string) {
  const normalized = label.trim().toLowerCase();
  if (normalized === "claude" || normalized === "claude code" || normalized === "claude-code") {
    return "claude";
  }
  if (normalized === "cursor") {
    return "cursor";
  }
  if (normalized === "custom agent" || normalized === "custom-agent") {
    return "custom-agent";
  }
  return "codex";
}

function isClaudeFirstSkill(skill: Skill) {
  return /^claude(?:[-_\s]|$)/i.test(skill.name)
    || /^claude(?:[-_\s]|$)/i.test(skill.id)
    || skill.sourceRepo === "anthropics/skills";
}

function dedupeWorksBestWith(worksBestWith: SkillAgentCompatibility[]) {
  const seenTags = new Set<string>();
  const deduped: SkillAgentCompatibility[] = [];

  for (const target of worksBestWith) {
    if (seenTags.has(target.tag)) {
      continue;
    }
    seenTags.add(target.tag);
    deduped.push(target);
  }

  return deduped;
}

function normalizeWorksBestWith(skill: Skill, worksBestWith: SkillAgentCompatibility[]) {
  const dedupedWorksBestWith = dedupeWorksBestWith(worksBestWith);

  if (!isClaudeFirstSkill(skill)) {
    return dedupedWorksBestWith;
  }

  const withoutCodex = dedupedWorksBestWith.filter((target) => target.tag !== "codex");
  if (withoutCodex.some((target) => target.tag === "claude")) {
    return withoutCodex;
  }

  return [{ label: "Claude Code", tag: "claude" }, ...withoutCodex];
}

export function formatSkillSource(skill: Skill) {
  return `${skill.sourceRepo}${skill.sourcePath ? ` / ${skill.sourcePath}` : ""}`;
}

export function buildSkillIndex(skills: Skill[], locale: Locale): IndexedSkill[] {
  return skills.map((skill) => {
    const localized = localizeSkill(skill, locale);
    const rawLocalized = getSkillLocaleText(skill, locale);
    const requiredApps = splitRequiredApps(skill.requiredApp);
    const displayRequiredApps = splitRequiredApps(skill.requiredApp);
    const displayTags = skill.tags.filter((tag) => !isAgentCompatibilityTag(tag));
    const rawWorksBestWith = skill.worksWellWith?.length
      ? skill.worksWellWith.map((target) => ({
        label: target,
        tag: tagForAgentCompatibilityLabel(target),
      }))
      : skill.tags.filter(isAgentCompatibilityTag).map((tag) => {
        const label = formatAgentCompatibilityLabel(tag);
        return {
          label,
          tag: tagForAgentCompatibilityLabel(label),
        };
      });
    const worksBestWith = normalizeWorksBestWith(skill, rawWorksBestWith);
    const searchableText = [
      skill.name,
      skill.sourceRepo,
      skill.sourcePath,
      skill.description,
      skill.requiredApp,
      skill.group,
      rawLocalized?.description,
      localized.description,
      skill.license,
      ...skill.tags,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    return {
      skill,
      localized,
      searchableText,
      tagSet: new Set(skill.tags),
      requiredApps,
      requiredAppSet: new Set(requiredApps),
      displayRequiredApps,
      displayTags,
      worksBestWith,
      sourceLabel: formatSkillSource(skill),
      sortName: localized.name,
      sortSourcePath: skill.sourcePath,
      sortSourceRepo: skill.sourceRepo,
    };
  });
}

export function filterIndexedSkills(indexedSkills: IndexedSkill[], filter: IndexedSkillFilter): IndexedSkill[] {
  const query = normalizeSearch(filter.query);
  const requiredApps = filter.requiredApps ?? [];
  const tags = filter.tags;

  return indexedSkills.filter((indexedSkill) => {
    for (const tag of tags) {
      if (!indexedSkill.tagSet.has(tag)) {
        return false;
      }
    }

    for (const app of requiredApps) {
      if (!indexedSkill.requiredAppSet.has(app)) {
        return false;
      }
    }

    return query ? indexedSkill.searchableText.includes(query) : true;
  });
}

export function sortIndexedSkills(
  indexedSkills: IndexedSkill[],
  options: {
    collator: Intl.Collator;
    enabledSkillIds: Set<string>;
    sortMode: CatalogSortMode;
  },
): IndexedSkill[] {
  const { collator, enabledSkillIds, sortMode } = options;
  const byName = (first: IndexedSkill, second: IndexedSkill) => (
    collator.compare(first.sortName, second.sortName)
    || collator.compare(first.sortSourceRepo, second.sortSourceRepo)
    || collator.compare(first.sortSourcePath, second.sortSourcePath)
    || collator.compare(first.skill.id, second.skill.id)
  );
  const bySource = (first: IndexedSkill, second: IndexedSkill) => (
    collator.compare(first.sortSourceRepo, second.sortSourceRepo)
    || collator.compare(first.sortSourcePath, second.sortSourcePath)
    || collator.compare(first.sortName, second.sortName)
    || collator.compare(first.skill.id, second.skill.id)
  );

  return [...indexedSkills].sort((first, second) => {
    if (sortMode === "name-asc") {
      return byName(first, second);
    }

    if (sortMode === "name-desc") {
      return -byName(first, second);
    }

    if (sortMode === "source-asc") {
      return bySource(first, second);
    }

    if (sortMode === "source-desc") {
      return -bySource(first, second);
    }

    if (sortMode === "enabled-first" || sortMode === "disabled-first") {
      const firstEnabled = enabledSkillIds.has(first.skill.id) ? 1 : 0;
      const secondEnabled = enabledSkillIds.has(second.skill.id) ? 1 : 0;
      const enabledOrder = sortMode === "enabled-first"
        ? secondEnabled - firstEnabled
        : firstEnabled - secondEnabled;

      return enabledOrder || bySource(first, second);
    }

    return bySource(first, second);
  });
}
