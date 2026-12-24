export function splitSkillMarkdownFrontmatter(markdown: string) {
  const normalizedMarkdown = markdown.replace(/^\uFEFF/, '').replace(/\r\n?/g, "\n");
  const frontmatterMatch = normalizedMarkdown.match(/^---\n[\s\S]*?\n[ \t]*---[ \t]*(?:\n|$)/);

  if (!frontmatterMatch) {
    return {
      body: normalizedMarkdown,
      frontmatter: null,
    };
  }

  return {
    body: normalizedMarkdown.slice(frontmatterMatch[0].length).replace(/^\n+/, ""),
    frontmatter: frontmatterMatch[0].replace(/\n$/, ""),
  };
}
