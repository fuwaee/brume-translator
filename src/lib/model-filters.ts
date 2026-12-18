import type { MessageKey } from "@/lib/i18n/en";
import type { LanguageScript } from "@/lib/languages";
import type { LibraryModel } from "@/lib/models";

/** Périphérique sur lequel le modèle tourne. */
export type ModelDevice = "cpu" | "gpu";

/** Type de langue : système d'écriture (alphabet latin, cyrillique, caractères chinois, hangul). */
export type LanguageType = "any" | LanguageScript;

/** Nombre de langues prises en charge, par tranches. */
export type LanguageCount = "any" | "1" | "2-10" | "11-50" | "50+";

/** Précision du modèle (format des poids). */
export type ModelPrecision = "any" | "fp32" | "fp16" | "int8" | "int4";

/** Sortie du modèle : mots en direct ou phrases complètes. */
export type ModelMode = "any" | "sentence" | "streaming";

/** Budget de mémoire graphique (Go) : le modèle doit tenir dedans. */
export type VramAmount =
  | "any"
  | "2"
  | "4"
  | "6"
  | "8"
  | "12"
  | "16"
  | "24"
  | "32"
  | "48";

/** Budget de mémoire vive (Go) : le modèle doit tenir dedans. */
export type RamAmount = "any" | "4" | "8" | "16" | "32" | "64" | "128";

export type ModelFilters = {
  /** Codes de langue cochés (voir LANGUAGES). Liste vide = toutes les langues. */
  languages: string[];
  languageCount: LanguageCount;
  languageType: LanguageType;
  device: ModelDevice;
  /** Utilisé quand device vaut "gpu". */
  vram: VramAmount;
  /** Utilisé quand device vaut "cpu". */
  ram: RamAmount;
  precision: ModelPrecision;
  mode: ModelMode;
};

export type FilterOption<T extends string = string> = {
  value: T;
  /** Clé de traduction du libellé affiché. */
  labelKey: MessageKey;
};

export const DEFAULT_MODEL_FILTERS: ModelFilters = {
  languages: [],
  languageCount: "any",
  languageType: "any",
  device: "cpu",
  vram: "any",
  ram: "any",
  precision: "any",
  mode: "any",
};

export const LANGUAGE_COUNT_OPTIONS: FilterOption<LanguageCount>[] = [
  { value: "any", labelKey: "filters.anyNumber" },
  { value: "1", labelKey: "filters.oneLanguage" },
  { value: "2-10", labelKey: "filters.languages2to10" },
  { value: "11-50", labelKey: "filters.languages11to50" },
  { value: "50+", labelKey: "filters.moreThan50" },
];

export const LANGUAGE_TYPE_OPTIONS: FilterOption<LanguageType>[] = [
  { value: "any", labelKey: "filters.anyType" },
  { value: "latin", labelKey: "filters.latinAlphabet" },
  { value: "cyrillic", labelKey: "filters.cyrillicAlphabet" },
  { value: "cjk", labelKey: "filters.chineseCharacters" },
  { value: "hangul", labelKey: "filters.hangulKorean" },
];

export const VRAM_OPTIONS: FilterOption<VramAmount>[] = [
  { value: "any", labelKey: "filters.anyAmount" },
  { value: "2", labelKey: "filters.upToGb" },
  { value: "4", labelKey: "filters.upToGb" },
  { value: "6", labelKey: "filters.upToGb" },
  { value: "8", labelKey: "filters.upToGb" },
  { value: "12", labelKey: "filters.upToGb" },
  { value: "16", labelKey: "filters.upToGb" },
  { value: "24", labelKey: "filters.upToGb" },
  { value: "32", labelKey: "filters.upToGb" },
  { value: "48", labelKey: "filters.upToGb" },
];

export const RAM_OPTIONS: FilterOption<RamAmount>[] = [
  { value: "any", labelKey: "filters.anyAmount" },
  { value: "4", labelKey: "filters.upToGb" },
  { value: "8", labelKey: "filters.upToGb" },
  { value: "16", labelKey: "filters.upToGb" },
  { value: "32", labelKey: "filters.upToGb" },
  { value: "64", labelKey: "filters.upToGb" },
  { value: "128", labelKey: "filters.upToGb" },
];

export const PRECISION_OPTIONS: FilterOption<ModelPrecision>[] = [
  { value: "any", labelKey: "filters.anyPrecision" },
  { value: "fp32", labelKey: "filters.precisionFp32" },
  { value: "fp16", labelKey: "filters.precisionFp16" },
  { value: "int8", labelKey: "filters.precisionInt8" },
  { value: "int4", labelKey: "filters.precisionInt4" },
];

export const MODE_OPTIONS: FilterOption<ModelMode>[] = [
  { value: "any", labelKey: "filters.anyMode" },
  { value: "streaming", labelKey: "library.streaming" },
  { value: "sentence", labelKey: "library.sentence" },
];

/** Nombre de critères actifs (différents de leur valeur par défaut). */
export function countActiveModelFilters(filters: ModelFilters): number {
  let count = 0;
  if (filters.languages.length > 0) count += 1;
  if (filters.languageCount !== "any") count += 1;
  if (filters.languageType !== "any") count += 1;
  if (filters.device !== "cpu") count += 1;
  if (filters.device === "gpu" && filters.vram !== "any") count += 1;
  if (filters.device === "cpu" && filters.ram !== "any") count += 1;
  if (filters.precision !== "any") count += 1;
  if (filters.mode !== "any") count += 1;
  return count;
}

/** Vrai si le modèle correspond à tous les filtres actifs. */
export function modelMatchesFilters(
  model: LibraryModel,
  filters: ModelFilters
): boolean {
  // Toutes les langues cochées doivent être prises en charge par le modèle.
  if (
    filters.languages.length > 0 &&
    !filters.languages.every((code) =>
      model.languages.includes(code.toLowerCase())
    )
  ) {
    return false;
  }

  if (filters.languageCount !== "any") {
    const count = model.languageTotal ?? model.languages.length;
    if (filters.languageCount === "1" && count !== 1) return false;
    if (filters.languageCount === "2-10" && (count < 2 || count > 10)) {
      return false;
    }
    if (filters.languageCount === "11-50" && (count < 11 || count > 50)) {
      return false;
    }
    if (filters.languageCount === "50+" && count <= 50) return false;
  }

  if (
    filters.languageType !== "any" &&
    !model.scripts.includes(filters.languageType)
  ) {
    return false;
  }

  if (!model.devices.includes(filters.device)) return false;

  if (
    filters.device === "cpu" &&
    filters.ram !== "any" &&
    model.ramGb > Number(filters.ram)
  ) {
    return false;
  }
  if (
    filters.device === "gpu" &&
    filters.vram !== "any" &&
    model.vramGb > Number(filters.vram)
  ) {
    return false;
  }

  if (
    filters.precision !== "any" &&
    model.precision !== filters.precision
  ) {
    return false;
  }
  if (filters.mode !== "any" && model.mode !== filters.mode) return false;

  return true;
}
