import { useRef, useState, type ReactNode } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  ArrowLeft,
  Check,
  Library,
  SlidersHorizontal,
  Trash2,
} from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WindowControls } from "@/components/window-controls";
import type {
  ModelInstallController,
  ModelInstallProgress,
} from "@/hooks/use-model-install";
import {
  useI18n,
  type MessageKey,
  type Translator,
} from "@/lib/i18n";
import {
  LANGUAGES,
  languageName,
  type LanguageScript,
} from "@/lib/languages";
import {
  DEFAULT_MODEL_FILTERS,
  LANGUAGE_COUNT_OPTIONS,
  LANGUAGE_TYPE_OPTIONS,
  MODE_OPTIONS,
  PRECISION_OPTIONS,
  RAM_OPTIONS,
  VRAM_OPTIONS,
  countActiveModelFilters,
  modelMatchesFilters,
  type FilterOption,
  type ModelFilters,
} from "@/lib/model-filters";
import { LIBRARY_MODELS, type LibraryModel } from "@/lib/models";
import { TRANSLATION_LIBRARY_MODELS } from "@/lib/translation-models";
import { cn } from "@/lib/utils";

type ModelLibraryKind = "stt" | "translation";

type ModelLibraryProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** État d'installation partagé avec Options (même liste de modèles installés). */
  models: ModelInstallController;
  /** Type de modèles affichés : transcription (par défaut) ou traduction. */
  kind?: ModelLibraryKind;
  /** Le paquet CUDA est prêt : sinon le filtre GPU est grisé. */
  gpuReady?: boolean;
};

const LIBRARY_DESCRIPTION: Record<ModelLibraryKind, MessageKey> = {
  stt: "library.descriptionStt",
  translation: "library.descriptionTranslation",
};

const FILTER_TRIGGER_CLASS =
  "h-10 w-full min-w-0 rounded-xl border-white/10 bg-white/[0.03] px-3.5 py-0 text-[13px] text-white shadow-none transition-colors hover:border-white/15 hover:bg-white/[0.05] focus-visible:border-white/25 focus-visible:ring-0 data-[state=open]:border-white/25 data-[state=open]:bg-white/[0.05] [&>span]:min-w-0 [&>span]:truncate [&_svg]:text-white/35 [&_svg]:opacity-100";

const DEVICES: { value: ModelFilters["device"]; label: string }[] = [
  { value: "cpu", label: "CPU" },
  { value: "gpu", label: "GPU" },
];

function FilterField({
  label,
  helper,
  children,
}: {
  label: string;
  helper?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-2">
      <span className="block text-[12px] font-medium text-white/60">
        {label}
      </span>
      {children}
      {helper ? (
        <p className="text-[11px] leading-relaxed text-white/35">{helper}</p>
      ) : null}
    </div>
  );
}

type FilterSelectProps<T extends string> = {
  label: string;
  value: T;
  options: ReadonlyArray<FilterOption<T>>;
  onChange: (value: T) => void;
};

function FilterSelect<T extends string>({
  label,
  value,
  options,
  onChange,
}: FilterSelectProps<T>) {
  const { t } = useI18n();
  const selected = options.find((option) => option.value === value);
  const selectedLabel = selected
    ? t(selected.labelKey, { count: selected.value })
    : "";

  return (
    <Select value={value} onValueChange={(next) => onChange(next as T)}>
      <SelectTrigger aria-label={label} className={FILTER_TRIGGER_CLASS}>
        <SelectValue>{selectedLabel}</SelectValue>
      </SelectTrigger>
      <SelectContent className="max-h-[min(18rem,var(--radix-select-content-available-height))]">
        {options.map((option) => (
          <SelectItem key={option.value} value={option.value}>
            <span className="truncate">
              {t(option.labelKey, { count: option.value })}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

type LanguageFilterProps = {
  label: string;
  selected: string[];
  onChange: (selected: string[]) => void;
};

/**
 * Choix de langues multiple, bâti sur le même Select que les autres filtres.
 * Chaque langue est une case à cocher ; la liste reste ouverte après un clic.
 */
function LanguageFilter({ label, selected, onChange }: LanguageFilterProps) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const keepOpenRef = useRef(false);

  const summary =
    selected.length === 0
      ? t("common.anyLanguage")
      : selected.length === 1
        ? languageName(selected[0])
        : t("common.languageCount", { count: selected.length });

  // Le Select se ferme après un choix ; on l'en empêche le temps du clic.
  function keepOpen() {
    keepOpenRef.current = true;
    window.setTimeout(() => {
      keepOpenRef.current = false;
    }, 0);
  }

  function handleOpenChange(nextOpen: boolean) {
    if (!nextOpen && keepOpenRef.current) return;
    setOpen(nextOpen);
  }

  function toggle(value: string) {
    onChange(
      selected.includes(value)
        ? selected.filter((code) => code !== value)
        : [...selected, value]
    );
  }

  return (
    <Select open={open} onOpenChange={handleOpenChange} value={summary}>
      <SelectTrigger aria-label={label} className={FILTER_TRIGGER_CLASS}>
        <SelectValue>{summary}</SelectValue>
      </SelectTrigger>
      <SelectContent className="max-h-[min(18rem,var(--radix-select-content-available-height))]">
        {LANGUAGES.map((language) => {
          const option = { value: language.code, label: language.name };
          const checked = selected.includes(option.value);
          return (
            <SelectItem
              key={option.value}
              value={option.value}
              aria-selected={checked}
              className="py-2 pr-3"
              onPointerUp={keepOpen}
              onClick={() => {
                keepOpen();
                toggle(option.value);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  keepOpen();
                  toggle(option.value);
                }
              }}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <span
                  className={cn(
                    "flex size-4 shrink-0 items-center justify-center rounded-[5px] border transition-colors",
                    checked
                      ? "border-white bg-white text-black"
                      : "border-white/20"
                  )}
                >
                  {checked ? (
                    <Check className="size-3" strokeWidth={3} />
                  ) : null}
                </span>
                <span className="min-w-0 truncate">{option.label}</span>
              </span>
            </SelectItem>
          );
        })}
      </SelectContent>
    </Select>
  );
}

function DeviceSwitch({
  value,
  onChange,
  gpuReady,
}: {
  value: ModelFilters["device"];
  onChange: (value: ModelFilters["device"]) => void;
  gpuReady: boolean;
}) {
  const { t } = useI18n();
  return (
    <div
      role="group"
      aria-label={t("library.device")}
      className="grid grid-cols-2 gap-1 rounded-xl border border-white/10 bg-white/[0.03] p-1"
    >
      {DEVICES.map((device) => {
        const active = device.value === value;
        const locked = device.value === "gpu" && !gpuReady;
        return (
          <button
            key={device.value}
            type="button"
            aria-pressed={active}
            disabled={locked}
            title={locked ? t("cuda.lockedHint") : undefined}
            onClick={() => {
              if (!locked) onChange(device.value);
            }}
            className={cn(
              "h-8 rounded-lg text-[13px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-white/25",
              active
                ? "bg-white text-black"
                : "text-white/50 hover:text-white",
              locked && "cursor-not-allowed text-white/25 hover:text-white/25"
            )}
          >
            {device.label}
          </button>
        );
      })}
    </div>
  );
}

const SCRIPT_KEY: Record<LanguageScript, MessageKey> = {
  latin: "library.scriptLatin",
  cyrillic: "library.scriptCyrillic",
  cjk: "library.scriptCjk",
  hangul: "library.scriptHangul",
};

const MODE_KEY: Record<LibraryModel["mode"], MessageKey> = {
  streaming: "library.streaming",
  sentence: "library.sentence",
};

/** Badges d'un modèle : un par critère de tri de la bibliothèque. */
function modelBadges(model: LibraryModel, t: Translator): string[] {
  const badges = [
    t("library.badgeLanguages", {
      count: model.languageTotal ?? model.languages.length,
    }),
  ];
  if (model.scripts.length > 0) {
    badges.push(
      model.scripts.map((script) => t(SCRIPT_KEY[script])).join(" · ")
    );
  }
  badges.push(
    model.precision.toUpperCase(),
    ...model.devices.map((device) => device.toUpperCase())
  );
  if (model.devices.includes("cpu")) {
    badges.push(t("library.badgeRam", { count: model.ramGb }));
  }
  if (model.devices.includes("gpu")) {
    badges.push(t("library.badgeVram", { count: model.vramGb }));
  }
  badges.push(t(MODE_KEY[model.mode]));
  return badges;
}

/**
 * Seuils de précision (%) pour les 4 points, du plus haut au plus bas.
 * La traduction utilise sa propre échelle : ses scores sont plus bas que ceux de la transcription.
 */
const ACCURACY_THRESHOLDS: Record<ModelLibraryKind, [number, number, number]> = {
  stt: [95, 92, 88],
  translation: [90, 87, 84],
};

/** Niveau de qualité (nombre de points allumés) selon la précision en %. */
function accuracyLevel(
  accuracy: number,
  kind: ModelLibraryKind
): 1 | 2 | 3 | 4 {
  const [blue, green, yellow] = ACCURACY_THRESHOLDS[kind];
  if (accuracy >= blue) return 4;
  if (accuracy >= green) return 3;
  if (accuracy >= yellow) return 2;
  return 1;
}

const ACCURACY_DOT_COLOR: Record<1 | 2 | 3 | 4, string> = {
  1: "bg-red-500",
  2: "bg-yellow-400",
  3: "bg-green-500",
  4: "bg-blue-500",
};

/** Précision du modèle en % avec 4 points de puissance (rouge, jaune, vert, bleu). */
function AccuracyBadge({
  accuracy,
  note,
  kind,
}: {
  accuracy: number;
  note?: string;
  kind: ModelLibraryKind;
}) {
  const { t } = useI18n();
  const level = accuracyLevel(accuracy, kind);
  const accuracyLabel = t("library.accuracy", { value: accuracy.toFixed(1) });
  const label = `${accuracyLabel}${note ? ` — ${note}` : ""}`;

  return (
    <span
      title={label}
      aria-label={label}
      className="inline-flex h-6 items-center gap-2 rounded-full border border-white/10 bg-white/[0.02] px-2.5 text-[11px] font-medium text-white/55"
    >
      <span aria-hidden="true" className="flex items-center gap-0.5">
        {[1, 2, 3, 4].map((dot) => (
          <span
            key={dot}
            className={cn(
              "size-1.5 rounded-full",
              dot <= level ? ACCURACY_DOT_COLOR[level] : "bg-white/15"
            )}
          />
        ))}
      </span>
      {accuracyLabel}
    </span>
  );
}

function formatMegabytes(bytes: number): string {
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

function ModelBadge({ children }: { children: ReactNode }) {
  return (
    <span className="inline-flex h-6 items-center rounded-full border border-white/10 bg-white/[0.02] px-2.5 text-[11px] font-medium text-white/55">
      {children}
    </span>
  );
}

type ModelCardProps = {
  model: LibraryModel;
  kind: ModelLibraryKind;
  installed: boolean;
  progress: ModelInstallProgress | undefined;
  error: string | undefined;
  desktop: boolean;
  onInstall: (id: string) => Promise<void>;
  onUninstall: (id: string) => Promise<void>;
};

function ModelCard({
  model,
  kind,
  installed,
  progress,
  error,
  desktop,
  onInstall,
  onUninstall,
}: ModelCardProps) {
  const { t } = useI18n();
  const [removing, setRemoving] = useState(false);

  const percent =
    progress?.phase === "downloading" &&
    progress.total !== null &&
    progress.total > 0
      ? Math.min(100, Math.round((progress.received / progress.total) * 100))
      : null;

  const statusLabel = !progress
    ? null
    : progress.phase === "extracting"
      ? t("common.extracting")
      : percent !== null
        ? t("library.downloadingPercent", { percent })
        : t("library.downloading");

  const detail =
    progress?.phase === "downloading"
      ? progress.total !== null && progress.total > 0
        ? `${formatMegabytes(progress.received)} / ${formatMegabytes(progress.total)}`
        : formatMegabytes(progress.received)
      : null;

  return (
    <li className="rounded-2xl border border-white/[0.08] bg-white/[0.02] p-5">
      <div className="flex items-start justify-between gap-5">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <h3 className="text-[14px] font-semibold tracking-tight text-white/90">
              {model.name}
            </h3>
            <span className="text-[12px] text-white/35">
              {model.publisher}
            </span>
          </div>
          <p className="mt-1 text-[13px] leading-relaxed text-white/45">
            {model.description}
          </p>
        </div>

        <div className="flex shrink-0 flex-col items-end gap-2">
          {installed ? (
            <>
              <Button
                type="button"
                variant="ghost"
                disabled={!desktop || removing || Boolean(progress)}
                onClick={() => {
                  setRemoving(true);
                  void onUninstall(model.id).finally(() =>
                    setRemoving(false)
                  );
                }}
                className="h-8 gap-1.5 rounded-full border border-white/10 px-3.5 text-[12px] font-medium text-white/70 hover:border-white/20 hover:bg-white/[0.06] hover:text-white"
              >
                <Trash2 className="size-3.5" />
                {removing ? t("library.uninstalling") : t("library.uninstall")}
              </Button>
              <span className="inline-flex items-center gap-1 text-[11px] font-medium text-white/55">
                <Check className="size-3" strokeWidth={2.5} />
                {t("common.installed")}
              </span>
            </>
          ) : (
            <Button
              type="button"
              disabled={!desktop || Boolean(progress)}
              onClick={() => void onInstall(model.id)}
              title={desktop ? undefined : t("common.desktopInstall")}
              className="h-8 gap-1.5 rounded-full px-4 text-[12px] font-semibold"
            >
              {progress ? statusLabel : t("common.install")}
            </Button>
          )}
          <span className="text-[11px] text-white/35">
            {model.sizeLabel} · {model.license}
          </span>
        </div>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-1.5">
        {model.accuracy !== undefined ? (
          <AccuracyBadge
            accuracy={model.accuracy}
            note={model.accuracyNote}
            kind={kind}
          />
        ) : null}
        {modelBadges(model, t).map((badge) => (
          <ModelBadge key={badge}>{badge}</ModelBadge>
        ))}
      </div>

      {progress ? (
        <div className="mt-4 space-y-1.5">
          <div className="h-1 w-full overflow-hidden rounded-full bg-white/10">
            <div
              className={cn(
                "h-full rounded-full bg-white transition-[width] duration-300",
                progress.phase === "extracting" && "w-full animate-pulse"
              )}
              style={
                progress.phase === "extracting"
                  ? undefined
                  : { width: `${percent ?? 0}%` }
              }
            />
          </div>
          <p className="text-[11px] text-white/35">
            {detail ? `${statusLabel} · ${detail}` : statusLabel}
          </p>
        </div>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="mt-4 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[12px] leading-relaxed text-white/60"
        >
          {error}
        </p>
      ) : null}
    </li>
  );
}

/**
 * Bibliothèque de modèles, ouverte en grand dans la fenêtre.
 * Panneau de filtres à gauche ; liste des modèles correspondants à droite.
 */
export function ModelLibrary({
  open,
  onOpenChange,
  models,
  kind = "stt",
  gpuReady = false,
}: ModelLibraryProps) {
  const { t } = useI18n();
  const [filters, setFilters] = useState<ModelFilters>(DEFAULT_MODEL_FILTERS);
  const { installed, installing, errors, install, uninstall, desktop } = models;

  const activeCount = countActiveModelFilters(filters);
  const usingGpu = filters.device === "gpu";
  const libraryModels =
    kind === "translation" ? TRANSLATION_LIBRARY_MODELS : LIBRARY_MODELS;
  // Modèles correspondants, les modèles déjà installés en premier.
  const filteredModels = libraryModels
    .filter((model) => modelMatchesFilters(model, filters))
    .sort(
      (a, b) =>
        Number(installed.includes(b.id)) - Number(installed.includes(a.id))
    );

  function update<K extends keyof ModelFilters>(
    key: K,
    value: ModelFilters[K]
  ) {
    setFilters((current) => ({ ...current, [key]: value }));
  }

  const resetFilters = () =>
    setFilters({ ...DEFAULT_MODEL_FILTERS, languages: [] });

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-[60] bg-black/80 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <Dialog.Content className="fixed inset-0 z-[60] flex h-full w-full flex-col bg-[#060606] outline-none data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:duration-150 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:duration-200">
          <div
            data-tauri-drag-region
            className="flex h-16 shrink-0 items-center gap-1 border-b border-white/[0.06] pr-4 pl-4"
          >
            <Dialog.Close asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("library.backToOptions")}
                title={t("library.backToOptions")}
                className="size-9 rounded-full text-white/55 hover:bg-white/[0.06] hover:text-white"
              >
                <ArrowLeft className="size-4" />
              </Button>
            </Dialog.Close>
            <Dialog.Title className="pointer-events-none ml-1 text-[15px] font-semibold tracking-tight select-none">
              {t("library.title")}
            </Dialog.Title>
            <div className="ml-auto">
              <WindowControls />
            </div>
          </div>

          <Dialog.Description className="sr-only">
            {t(LIBRARY_DESCRIPTION[kind])}
          </Dialog.Description>

          <div className="flex min-h-0 flex-1">
            <aside
              aria-label={t("library.filtersAria")}
              className="brume-scroll w-[288px] shrink-0 overflow-y-auto border-r border-white/[0.06]"
            >
              <div className="space-y-7 px-6 py-6">
                <div className="flex items-center justify-between">
                  <h3 className="text-[13px] font-semibold tracking-tight text-white/80">
                    {t("library.filters")}
                  </h3>
                  {activeCount > 0 ? (
                    <button
                      type="button"
                      onClick={resetFilters}
                      title={t("library.resetAll")}
                      className="-mr-1.5 rounded-lg px-2 py-1 text-[12px] font-medium text-white/45 outline-none transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:ring-[3px] focus-visible:ring-white/25"
                    >
                      {t("common.reset")}
                    </button>
                  ) : null}
                </div>

                <section aria-label={t("library.language")} className="space-y-4">
                  <h4 className="text-[11px] font-medium tracking-[0.16em] text-white/35 uppercase">
                    {t("library.language")}
                  </h4>
                  <FilterField label={t("library.languages")}>
                    <LanguageFilter
                      label={t("library.languages")}
                      selected={filters.languages}
                      onChange={(value) => update("languages", value)}
                    />
                  </FilterField>
                  <FilterField label={t("library.languageCount")}>
                    <FilterSelect
                      label={t("library.languageCount")}
                      value={filters.languageCount}
                      options={LANGUAGE_COUNT_OPTIONS}
                      onChange={(value) => update("languageCount", value)}
                    />
                  </FilterField>
                  <FilterField
                    label={t("library.languageType")}
                    helper={t("library.languageTypeHelper")}
                  >
                    <FilterSelect
                      label={t("library.languageType")}
                      value={filters.languageType}
                      options={LANGUAGE_TYPE_OPTIONS}
                      onChange={(value) => update("languageType", value)}
                    />
                  </FilterField>
                </section>

                <section aria-label={t("library.hardware")} className="space-y-4">
                  <h4 className="text-[11px] font-medium tracking-[0.16em] text-white/35 uppercase">
                    {t("library.hardware")}
                  </h4>
                  <FilterField
                    label={t("library.device")}
                    helper={gpuReady ? undefined : t("cuda.lockedHint")}
                  >
                    <DeviceSwitch
                      value={filters.device}
                      onChange={(value) => update("device", value)}
                      gpuReady={gpuReady}
                    />
                  </FilterField>
                  {usingGpu ? (
                    <FilterField
                      label={t("library.vram")}
                      helper={t("library.vramHelper")}
                    >
                      <FilterSelect
                        label={t("library.vram")}
                        value={filters.vram}
                        options={VRAM_OPTIONS}
                        onChange={(value) => update("vram", value)}
                      />
                    </FilterField>
                  ) : (
                    <FilterField
                      label={t("library.ram")}
                      helper={t("library.ramHelper")}
                    >
                      <FilterSelect
                        label={t("library.ram")}
                        value={filters.ram}
                        options={RAM_OPTIONS}
                        onChange={(value) => update("ram", value)}
                      />
                    </FilterField>
                  )}
                </section>

                <section aria-label={t("library.model")} className="space-y-4">
                  <h4 className="text-[11px] font-medium tracking-[0.16em] text-white/35 uppercase">
                    {t("library.model")}
                  </h4>
                  <FilterField label={t("library.precision")}>
                    <FilterSelect
                      label={t("library.precision")}
                      value={filters.precision}
                      options={PRECISION_OPTIONS}
                      onChange={(value) => update("precision", value)}
                    />
                  </FilterField>
                  <FilterField label={t("library.mode")}>
                    <FilterSelect
                      label={t("library.mode")}
                      value={filters.mode}
                      options={MODE_OPTIONS}
                      onChange={(value) => update("mode", value)}
                    />
                  </FilterField>
                </section>
              </div>
            </aside>

            <section
              aria-live="polite"
              className="flex min-w-0 flex-1 flex-col overflow-hidden"
            >
              {filteredModels.length > 0 ? (
                <div className="brume-scroll min-h-0 flex-1 overflow-y-auto px-8 py-7">
                  <div className="mx-auto w-full max-w-3xl space-y-4">
                    <div className="flex items-baseline justify-between gap-4">
                      <h2 className="text-[13px] font-medium text-white/50">
                        {filteredModels.length === 1
                          ? t("library.modelOne", {
                              count: filteredModels.length,
                            })
                          : t("library.modelMany", {
                              count: filteredModels.length,
                            })}
                      </h2>
                      {!desktop ? (
                        <span className="text-[11px] text-white/35">
                          {t("library.installDesktop")}
                        </span>
                      ) : null}
                    </div>
                    <ul className="space-y-3">
                      {filteredModels.map((model) => (
                        <ModelCard
                          key={model.id}
                          model={model}
                          kind={kind}
                          installed={installed.includes(model.id)}
                          progress={installing[model.id]}
                          error={errors[model.id]}
                          desktop={desktop}
                          onInstall={install}
                          onUninstall={uninstall}
                        />
                      ))}
                    </ul>
                  </div>
                </div>
              ) : activeCount > 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 pb-16 text-center">
                  <div className="flex size-14 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.02] text-white/35">
                    <SlidersHorizontal
                      className="size-6"
                      strokeWidth={1.75}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <p className="text-[15px] font-medium text-white/80">
                      {t("library.noMatch")}
                    </p>
                    <p className="text-[13px] leading-relaxed text-white/35">
                      {t("library.noMatchHint")}
                    </p>
                  </div>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={resetFilters}
                    className="mt-1 h-9 gap-2 rounded-full border border-white/10 px-4 text-[13px] font-medium text-white/70 hover:bg-white/[0.06] hover:text-white"
                  >
                    {t("library.resetFilters")}
                  </Button>
                </div>
              ) : (
                <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 pb-16 text-center">
                  <div className="flex size-14 items-center justify-center rounded-2xl border border-white/10 bg-white/[0.02] text-white/35">
                    <Library className="size-6" strokeWidth={1.75} />
                  </div>
                  <div className="space-y-1.5">
                    <p className="text-[15px] font-medium text-white/80">
                      {t("library.nothingTitle")}
                    </p>
                    <p className="text-[13px] leading-relaxed text-white/35">
                      {t("library.nothingHint")}
                    </p>
                  </div>
                </div>
              )}
            </section>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
