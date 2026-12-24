import { splitSkillMarkdownFrontmatter } from '../markdown/frontmatter';

// Agent Skills descriptions allow up to 1024 characters: https://agentskills.io/specification#description-field
export const CUSTOM_SKILL_LIMITS = { name: 100, description: 1024, markdownBytes: 2 * 1024 * 1024 } as const;

export function limitCustomSkillField(value: string, limit: number) {
  return Array.from(value).slice(0, limit).join('');
}
const encoder = new TextEncoder();

export function isValidCustomSkillDraft(draft: { name: string; description: string; markdown: string }) {
  const name = draft.name.trim();
  const description = draft.description.trim();
  const body = splitSkillMarkdownFrontmatter(draft.markdown.trimStart()).body.trim();
  if (!name || Array.from(name).length > CUSTOM_SKILL_LIMITS.name ||
      Array.from(description).length > CUSTOM_SKILL_LIMITS.description || !body || draft.markdown.includes('\0')) return false;
  const canonical = `---\nname: ${JSON.stringify(name)}\n${description ? `description: ${JSON.stringify(description)}\n` : ''}---\n\n${body}\n`;
  return encoder.encode(draft.markdown).length <= CUSTOM_SKILL_LIMITS.markdownBytes &&
    encoder.encode(canonical).length <= CUSTOM_SKILL_LIMITS.markdownBytes;
}
