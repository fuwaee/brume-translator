import type { CpuTier, HardwareInfo } from "@/lib/hardware";
import { FALLBACK_HARDWARE } from "@/lib/hardware";
import type { ModelDevice } from "@/lib/model-filters";
import { LIBRARY_MODELS, type LibraryModel } from "@/lib/models";
import { TRANSLATION_LIBRARY_MODELS } from "@/lib/translation-models";

/** Priorité choisie : rapidité, équilibre ou meilleure qualité. */
export type ModelPriority = "speed" | "balanced" | "quality";

/** Affichage du texte transcrit : mots en direct ou phrases complètes. */
export type SttTextMode = "live" | "sentence";

export type RecommendationInput = {
  device: ModelDevice;
  priority: ModelPriority;
  textMode: SttTextMode;
  /** Langues que l'utilisateur parle (codes interface, « FR »…). */
  sources: string[];
  /** Langues vers lesquelles traduire (codes interface). */
  targets: string[];
  hardware: HardwareInfo | null;
};

export type ModelRecommendation = {
  stt: LibraryModel;
  translation: LibraryModel;
  /** Modèles classés pour l'étape finale : le premier est le choix recommandé. */
  sttOptions: LibraryModel[];
  translationOptions: LibraryModel[];
};

/** Taille approximative du modèle en Go, lue depuis `sizeLabel` (« 640 MB », « 1.04 GB »). */
export function modelSizeGb(model: Pick<LibraryModel, "sizeLabel">): number {
  const match = /([\d.]+)\s*(GB|MB)/i.exec(model.sizeLabel);
  if (!match) return 0;
  const value = Number.parseFloat(match[1]);
  if (!Number.isFinite(value)) return 0;
  return match[2].toLowerCase() === "mb" ? value / 1000 : value;
}

/** Affiche une taille en Go (« 806 MB », « 1.4 GB »). */
export function formatSizeGb(sizeGb: number): string {
  if (sizeGb >= 1) return `${sizeGb.toFixed(1)} GB`;
  return `${Math.round(sizeGb * 1000)} MB`;
}

/** Taille maximale d'un modèle sur CPU en mode équilibré ou qualité, selon la classe du processeur. */
const CPU_ACCURACY_SIZE_CAP_GB: Record<CpuTier, number> = {
  low: 1.2,
  medium: 3,
  high: 8,
};

/**
 * Coût en points de précision par Go de modèle : plus le mode est rapide,
 * plus les gros modèles sont pénalisés (la vitesse dépend surtout de la taille).
 */
const SIZE_PENALTY: Record<
  ModelPriority,
  { cpu: Record<CpuTier, number>; gpu: number }
> = {
  speed: {
    cpu: { low: 5, medium: 4, high: 2.5 },
    gpu: 1.0,
  },
  balanced: {
    cpu: { low: 2.2, medium: 1.6, high: 1.0 },
    gpu: 0.45,
  },
  quality: {
    cpu: { low: 0.8, medium: 0.5, high: 0.25 },
    gpu: 0.1,
  },
};

function accuracyOf(model: LibraryModel): number {
  return model.accuracy ?? 80;
}

function normalizeLanguages(codes: string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const code of codes) {
    const lower = code.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    result.push(lower);
  }
  return result;
}

function languageCoverage(model: LibraryModel, languages: string[]): number {
  if (languages.length === 0) return 1;
  let covered = 0;
  for (const code of languages) {
    if (model.languages.includes(code)) covered += 1;
  }
  return covered / languages.length;
}

/** Garde les modèles qui couvrent le mieux toutes les langues demandées. */
function bestCoverage(
  models: LibraryModel[],
  languages: string[]
): LibraryModel[] {
  if (languages.length === 0 || models.length === 0) return models;
  let best = 0;
  const scored = models.map((model) => {
    const coverage = languageCoverage(model, languages);
    if (coverage > best) best = coverage;
    return { model, coverage };
  });
  return scored
    .filter((item) => item.coverage >= best - 1e-9)
    .map((item) => item.model);
}

function languageCountOf(model: LibraryModel): number {
  return model.languageTotal ?? model.languages.length;
}

/**
 * Bonus pour les modèles de traduction spécialisés : un modèle couvrant peu
 * de langues est souvent plus fort sur chacune d'elles, et les modèles
 * japonais / anglais-japonais sont favorisés quand ces langues sont choisies.
 */
function translationBonus(
  model: LibraryModel,
  languages: string[],
  priority: ModelPriority
): number {
  const strong = priority !== "speed";
  const count = Math.max(1, languageCountOf(model));
  let bonus = (strong ? 1.8 : 0.4) * Math.max(0, 1 - count / 120);

  const description = model.description.toLowerCase();
  if (languages.includes("ja") && description.includes("japanese-focused")) {
    bonus += strong ? 3 : 1.2;
  }
  const onlyEnglishJapanese =
    languages.length > 0 &&
    languages.every((code) => code === "en" || code === "ja");
  if (onlyEnglishJapanese && model.id.startsWith("lfm2")) {
    bonus += strong ? 2.5 : 1.2;
  }
  return bonus;
}

function scoreModel(
  model: LibraryModel,
  kind: "stt" | "translation",
  priority: ModelPriority,
  device: ModelDevice,
  cpuTier: CpuTier,
  languages: string[]
): number {
  const penalty = SIZE_PENALTY[priority];
  const sizePenalty =
    device === "gpu"
      ? penalty.gpu
      : (penalty.cpu[cpuTier] ?? penalty.cpu.medium);
  let score =
    accuracyOf(model) +
    languageCoverage(model, languages) * 4 -
    modelSizeGb(model) * sizePenalty;
  if (kind === "translation") {
    score += translationBonus(model, languages, priority);
  }
  return score;
}

type RankedModel = {
  model: LibraryModel;
  score: number;
  fits: boolean;
};

type ModelPair = {
  stt: LibraryModel;
  translation: LibraryModel;
};

/**
 * Classe les modèles et choisit le couple transcription + traduction le plus
 * adapté :
 * - les modèles doivent prendre en charge les langues choisies et le périphérique ;
 * - le mode de texte (mots en direct ou phrases) est respecté quand c'est possible ;
 * - ils doivent tenir ensemble dans la RAM (CPU) ou la VRAM et la RAM (GPU) ;
 * - le score mélange précision, taille du modèle et spécialité des langues.
 * Renvoie aussi les listes classées pour proposer d'autres choix similaires.
 */
export function recommendModels(
  input: RecommendationInput
): ModelRecommendation {
  const { device, priority, textMode } = input;
  const hardware = input.hardware ?? FALLBACK_HARDWARE;
  const ramBudget = Math.max(1, hardware.ramGb);
  const vramBudget = Math.max(1, hardware.vramGb);
  const cpuTier: CpuTier = hardware.cpuTier ?? "medium";

  const sources = normalizeLanguages(input.sources);
  const targets = normalizeLanguages(input.targets);
  let wantedLanguages = normalizeLanguages([...sources, ...targets]);
  if (wantedLanguages.length === 0) wantedLanguages = ["fr", "en"];

  // --- Modèles de transcription ---
  const sttByDevice = LIBRARY_MODELS.filter((model) =>
    model.devices.includes(device)
  );
  const sttLangPool = bestCoverage(sttByDevice, wantedLanguages);
  const sttBasePool = sttLangPool.length > 0 ? sttLangPool : sttByDevice;
  const wantedMode = textMode === "live" ? "streaming" : "sentence";
  const sttModePool = sttBasePool.filter((model) => model.mode === wantedMode);
  let sttPool = sttModePool.length > 0 ? sttModePool : sttBasePool;

  // --- Modèles de traduction ---
  const translationByDevice = TRANSLATION_LIBRARY_MODELS.filter((model) =>
    model.devices.includes(device)
  );
  const translationLangPool = bestCoverage(
    translationByDevice,
    wantedLanguages
  );
  let translationPool =
    translationLangPool.length > 0
      ? translationLangPool
      : translationByDevice;

  // Sur CPU en mode équilibré ou qualité, on écarte les modèles trop lourds.
  if (device === "cpu" && priority !== "speed") {
    const cap = CPU_ACCURACY_SIZE_CAP_GB[cpuTier] ?? 3;
    const cappedStt = sttPool.filter((model) => modelSizeGb(model) <= cap);
    const cappedTranslation = translationPool.filter(
      (model) => modelSizeGb(model) <= cap
    );
    if (cappedStt.length > 0) sttPool = cappedStt;
    if (cappedTranslation.length > 0) translationPool = cappedTranslation;
  }

  // Filets de sécurité si aucun modèle ne correspond.
  if (sttPool.length === 0) {
    sttPool = LIBRARY_MODELS.filter((model) => model.devices.includes(device));
  }
  if (sttPool.length === 0) sttPool = LIBRARY_MODELS;
  if (translationPool.length === 0) {
    translationPool = TRANSLATION_LIBRARY_MODELS.filter((model) =>
      model.devices.includes(device)
    );
  }
  if (translationPool.length === 0) {
    translationPool = TRANSLATION_LIBRARY_MODELS;
  }

  function modelFits(model: LibraryModel): boolean {
    if (device === "gpu") {
      return model.vramGb <= vramBudget && model.ramGb <= ramBudget;
    }
    return model.ramGb <= ramBudget;
  }

  function pairFits(sttModel: LibraryModel, translationModel: LibraryModel): boolean {
    if (!modelFits(sttModel) || !modelFits(translationModel)) return false;
    const activeBudget = device === "gpu" ? vramBudget : ramBudget;
    const memoryOf = (model: LibraryModel): number =>
      device === "gpu" ? model.vramGb : model.ramGb;
    if (memoryOf(sttModel) + memoryOf(translationModel) > activeBudget) {
      return false;
    }
    if (
      device === "gpu" &&
      sttModel.ramGb + translationModel.ramGb > ramBudget
    ) {
      return false;
    }
    return true;
  }

  function rank(
    pool: LibraryModel[],
    kind: "stt" | "translation"
  ): RankedModel[] {
    return pool
      .map((model) => ({
        model,
        score: scoreModel(
          model,
          kind,
          priority,
          device,
          cpuTier,
          wantedLanguages
        ),
        fits: modelFits(model),
      }))
      .sort((a, b) => {
        if (Math.abs(b.score - a.score) > 1e-9) return b.score - a.score;
        const sizeDiff = modelSizeGb(a.model) - modelSizeGb(b.model);
        if (Math.abs(sizeDiff) > 1e-9) return sizeDiff;
        return a.model.name.localeCompare(b.model.name);
      });
  }

  const rankedStt = rank(sttPool, "stt");
  const rankedTranslation = rank(translationPool, "translation");

  const fitStt = rankedStt.filter((item) => item.fits);
  const fitTranslation = rankedTranslation.filter((item) => item.fits);
  const sttList = fitStt.length > 0 ? fitStt : rankedStt;
  const translationList =
    fitTranslation.length > 0 ? fitTranslation : rankedTranslation;

  function findBestPair(
    sttItems: RankedModel[],
    translationItems: RankedModel[],
    requirePairFit: boolean
  ): ModelPair | null {
    let best: ModelPair | null = null;
    let bestScore = Number.NEGATIVE_INFINITY;
    let bestSize = Number.POSITIVE_INFINITY;
    for (const sttItem of sttItems) {
      for (const translationItem of translationItems) {
        if (requirePairFit && !pairFits(sttItem.model, translationItem.model)) {
          continue;
        }
        const total = sttItem.score + translationItem.score;
        const size =
          modelSizeGb(sttItem.model) + modelSizeGb(translationItem.model);
        if (
          total > bestScore + 1e-9 ||
          (Math.abs(total - bestScore) <= 1e-9 && size < bestSize)
        ) {
          best = {
            stt: sttItem.model,
            translation: translationItem.model,
          };
          bestScore = total;
          bestSize = size;
        }
      }
    }
    return best;
  }

  const pair =
    findBestPair(sttList, translationList, true) ??
    findBestPair(sttList, translationList, false) ??
    findBestPair(rankedStt, rankedTranslation, false) ?? {
      stt: rankedStt[0]?.model ?? LIBRARY_MODELS[0],
      translation:
        rankedTranslation[0]?.model ?? TRANSLATION_LIBRARY_MODELS[0],
    };

  function buildOptions(
    ranked: RankedModel[],
    chosen: LibraryModel,
    limit = 8
  ): LibraryModel[] {
    const fitting = ranked
      .filter((item) => item.fits)
      .map((item) => item.model);
    const ordered =
      fitting.length > 0 ? fitting : ranked.map((item) => item.model);
    const others = ordered.filter((model) => model.id !== chosen.id);
    return [chosen, ...others].slice(0, limit);
  }

  return {
    stt: pair.stt,
    translation: pair.translation,
    sttOptions: buildOptions(rankedStt, pair.stt),
    translationOptions: buildOptions(rankedTranslation, pair.translation),
  };
}
