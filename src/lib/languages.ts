/** Système d'écriture utilisé par une langue. */
export type LanguageScript = "latin" | "cyrillic" | "cjk" | "hangul";

export type Language = {
  code: string;
  name: string;
  script: LanguageScript;
};

export const LANGUAGES: Language[] = [
  { code: "FR", name: "Français", script: "latin" },
  { code: "EN", name: "English", script: "latin" },
  { code: "ES", name: "Español", script: "latin" },
  { code: "DE", name: "Deutsch", script: "latin" },
  { code: "IT", name: "Italiano", script: "latin" },
  { code: "PT", name: "Português", script: "latin" },
  { code: "JA", name: "日本語", script: "cjk" },
  { code: "KO", name: "한국어", script: "hangul" },
  { code: "ZH", name: "中文", script: "cjk" },
  { code: "RU", name: "Русский", script: "cyrillic" },
];

export const DEFAULT_SOURCE = "FR";
export const DEFAULT_TARGET = "EN";

/** Nom complet d'une langue à partir de son code (« FR » → « Français »). */
export function languageName(code: string): string {
  return LANGUAGES.find((language) => language.code === code)?.name ?? code;
}
