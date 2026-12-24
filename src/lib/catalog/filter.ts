import type { Skill } from "./types";
import { getSkillLocaleText, type Locale } from "../i18n/ui";
import { canonicalAppName } from "../apps/registry";

const TAG_ORDER = [
  "frontend",
  "backend",
  "mobile-development",
  "api-development",
  "database",
  "devops",
  "cloud",
  "security",
  "testing",
  "debugging",
  "code-review",
  "documentation",
  "software-architecture",
  "design",
  "accessibility",
  "data-analytics",
  "artificial-intelligence-agents",
  "model-context-protocol",
  "openai",
  "github",
  "search-engine-optimization",
  "marketing",
  "product-management",
  "sales",
  "operations",
  "writing",
  "research",
  "external-tools",
  "typescript",
  "python",
  "javascript",
  "react",
  "nextjs",
  "css",
  "rust",
  "go",
  "java",
  "dotnet",
  "kubernetes",
  "terraform",
  "postgresql",
  "microsoft-azure",
  "cloudflare",
  "netlify",
  "google-workspace",
  "stripe",
  "sentry",
];

function compareTags(a: string, b: string) {
  const aIndex = TAG_ORDER.indexOf(a);
  const bIndex = TAG_ORDER.indexOf(b);
  const aRank = aIndex === -1 ? 100 : aIndex;
  const bRank = bIndex === -1 ? 100 : bIndex;

  return aRank - bRank || a.localeCompare(b);
}

export type SkillViewFilter = {
  locale?: Locale;
  query: string;
  requiredApps?: string[];
  tags: string[];
};

export function normalizeSearch(value: string): string {
  return value.trim().toLowerCase();
}

export function getTagOptions(skills: Skill[]): string[] {
  return Array.from(new Set(skills.flatMap((skill) => skill.tags))).sort(compareTags);
}

export function splitRequiredApps(value?: string): string[] {
  return (value ?? "")
    .split(",")
    .map((item) => canonicalAppName(item.trim()))
    .filter(Boolean);
}

export function getRequiredAppOptions(skills: Skill[]): string[] {
  return Array.from(new Set(skills.flatMap((skill) => splitRequiredApps(skill.requiredApp))))
    .sort((a, b) => a.localeCompare(b));
}

export function filterSkills(skills: Skill[], filter: SkillViewFilter): Skill[] {
  const query = normalizeSearch(filter.query);
  const requiredApps = filter.requiredApps ?? [];
  const tags = filter.tags;

  return skills.filter((skill) => {
    const matchesTags = tags.every((tag) => skill.tags.includes(tag));
    if (!matchesTags) {
      return false;
    }

    const skillRequiredApps = splitRequiredApps(skill.requiredApp);
    const matchesRequiredApps = requiredApps.every((app) => skillRequiredApps.includes(app));
    if (!matchesRequiredApps) {
      return false;
    }

    if (!query) {
      return true;
    }

    const localized = filter.locale ? getSkillLocaleText(skill, filter.locale) : undefined;
    const searchable = [
      skill.name,
      skill.sourceRepo,
      skill.sourcePath,
      skill.description,
      skill.requiredApp,
      skill.group,
      localized?.description,
      skill.license,
      ...skill.tags,
    ]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();

    return searchable.includes(query);
  });
}
