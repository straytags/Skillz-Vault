export type SkillMarkdownLink =
    | { kind: 'external'; href: string }
    | { kind: 'blocked' };

export function classifySkillMarkdownLink(value: string | undefined): SkillMarkdownLink {
    const raw = value?.trim();
    if (!raw) {
        return { kind: 'blocked' };
    }

    try {
        const url = new URL(raw);
        if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) {
            return { kind: 'blocked' };
        }

        return { kind: 'external', href: url.toString() };
    } catch {
        return { kind: 'blocked' };
    }
}
