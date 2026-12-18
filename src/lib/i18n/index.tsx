import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

import { de } from "./de";
import { en, type MessageKey } from "./en";
import { es } from "./es";
import { fr } from "./fr";
import { it } from "./it";
import { ja } from "./ja";
import { ko } from "./ko";
import { pl } from "./pl";
import { pt } from "./pt";
import { ru } from "./ru";
import { tr } from "./tr";
import { zh } from "./zh";

export type { MessageKey };

export type UiLanguage =
  | "en"
  | "fr"
  | "es"
  | "de"
  | "it"
  | "pt"
  | "ru"
  | "ja"
  | "ko"
  | "zh"
  | "tr"
  | "pl";

/** Langues proposées pour l'interface (noms natifs). */
export const UI_LANGUAGES: { code: UiLanguage; name: string }[] = [
  { code: "en", name: "English" },
  { code: "fr", name: "Français" },
  { code: "es", name: "Español" },
  { code: "de", name: "Deutsch" },
  { code: "it", name: "Italiano" },
  { code: "pt", name: "Português" },
  { code: "ru", name: "Русский" },
  { code: "ja", name: "日本語" },
  { code: "ko", name: "한국어" },
  { code: "zh", name: "中文" },
  { code: "tr", name: "Türkçe" },
  { code: "pl", name: "Polski" },
];

const MESSAGES: Record<UiLanguage, Partial<Record<MessageKey, string>>> = {
  en,
  fr,
  es,
  de,
  it,
  pt,
  ru,
  ja,
  ko,
  zh,
  tr,
  pl,
};

const STORAGE_LANGUAGE = "brume.ui.language";

export type Translator = (
  key: MessageKey,
  vars?: Record<string, string | number>
) => string;

function isUiLanguage(value: string | null | undefined): value is UiLanguage {
  return (
    typeof value === "string" &&
    UI_LANGUAGES.some((language) => language.code === value)
  );
}

/** Langue du PC (navigateur / WebView) ramenée à une langue proposée. */
export function detectSystemLanguage(): UiLanguage {
  try {
    const candidates = [
      navigator.language,
      ...(Array.isArray(navigator.languages) ? navigator.languages : []),
    ];
    for (const raw of candidates) {
      if (!raw) continue;
      const base = raw.toLowerCase().split("-")[0];
      if (isUiLanguage(base)) return base;
    }
  } catch {
    // Détection indisponible : anglais.
  }
  return "en";
}

/** Langue mémorisée, sinon celle du PC dès le premier lancement. */
function readStoredLanguage(): UiLanguage {
  try {
    const stored = window.localStorage.getItem(STORAGE_LANGUAGE);
    if (isUiLanguage(stored)) return stored;
  } catch {
    // Stockage indisponible : on garde la langue du PC.
  }
  return detectSystemLanguage();
}

let currentLanguage: UiLanguage = "en";

/** Traduction utilisable aussi hors des composants (hooks, erreurs). */
export function translate(
  key: MessageKey,
  vars?: Record<string, string | number>,
  language: UiLanguage = currentLanguage
): string {
  let text = MESSAGES[language]?.[key] ?? en[key];
  if (vars) {
    for (const [name, value] of Object.entries(vars)) {
      text = text.split(`{${name}}`).join(String(value));
    }
  }
  return text;
}

type I18nValue = {
  lang: UiLanguage;
  setLang: (language: UiLanguage) => void;
  t: Translator;
};

const I18nContext = createContext<I18nValue | null>(null);

export function I18nProvider({ children }: { children: ReactNode }) {
  const [lang, setLang] = useState<UiLanguage>(readStoredLanguage);
  currentLanguage = lang;

  useEffect(() => {
    currentLanguage = lang;
    try {
      window.localStorage.setItem(STORAGE_LANGUAGE, lang);
    } catch {
      // Stockage indisponible : la langue reste en mémoire seulement.
    }
    document.documentElement.lang = lang;
  }, [lang]);

  const t = useCallback<Translator>(
    (key, vars) => translate(key, vars, lang),
    [lang]
  );
  const value = useMemo<I18nValue>(
    () => ({ lang, setLang, t }),
    [lang, t]
  );

  return <I18nContext.Provider value={value}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nValue {
  const context = useContext(I18nContext);
  if (!context) {
    throw new Error("useI18n must be used inside I18nProvider");
  }
  return context;
}
