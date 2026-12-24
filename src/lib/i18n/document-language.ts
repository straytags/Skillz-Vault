import type { Locale } from "@/src/lib/i18n/ui";

type LanguageRoot = Pick<HTMLElement, "lang">;

export function syncDocumentLanguage(
  locale: Locale,
  root: LanguageRoot = document.documentElement,
) {
  root.lang = locale;
}
