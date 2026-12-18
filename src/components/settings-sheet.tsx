import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import {
  Captions,
  Check,
  ChevronDown,
  Cpu,
  Headphones,
  Languages,
  Library,
  Mic,
  RotateCcw,
  RotateCw,
  SlidersHorizontal,
  Sparkles,
  Volume2,
  X,
} from "lucide-react";

import { CudaPackageSwitch } from "@/components/cuda-package";
import { ModelLibrary } from "@/components/model-library";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import type { AudioDeviceController } from "@/hooks/use-audio-devices";
import type { CudaRuntimeController } from "@/hooks/use-cuda-runtime";
import {
  CHATBOX_MAX_CHARS,
  CHATBOX_MAX_DELAY_MS,
  CHATBOX_MIN_CHARS,
  CHATBOX_MIN_DELAY_MS,
  NOISE_MODE_DB,
  NOISE_THRESHOLD_MAX_DB,
  NOISE_THRESHOLD_MIN_DB,
  type AudioPreferences,
  type NoiseFilter,
} from "@/hooks/use-audio-settings";
import type { ModelInstallController } from "@/hooks/use-model-install";
import type { ModelLoadState } from "@/hooks/use-model-preload";
import type { SttSettings } from "@/hooks/use-stt-model";
import type { TranslationSettings } from "@/hooks/use-translation-model";
import {
  DEFAULT_DEVICE,
  type AudioDeviceInfo,
} from "@/lib/audio";
import type { CudaStatus } from "@/lib/audio";
import {
  UI_LANGUAGES,
  useI18n,
  type MessageKey,
  type UiLanguage,
} from "@/lib/i18n";
import type { ModelDevice } from "@/lib/model-filters";
import type { LibraryModel } from "@/lib/models";
import { STT_DEVICE_OPTIONS } from "@/lib/stt-models";
import { TRANSLATION_DEVICE_OPTIONS } from "@/lib/translation-models";
import { cn } from "@/lib/utils";

type SettingsSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  audio: AudioDeviceController;
  micError: string | null;
  headphonesError: string | null;
  models: ModelInstallController;
  stt: SttSettings;
  translation: TranslationSettings;
  cudaRuntime: CudaRuntimeController;
  sttLoad: ModelLoadState;
  translationLoad: ModelLoadState;
  audioPrefs: AudioPreferences;
  onRestartOnboarding: () => void;
  onResetSettings: () => void;
};

type DeviceSelectProps = {
  label: string;
  value: string | null;
  devices: AudioDeviceInfo[];
  onChange: (id: string | null) => void;
  disabled?: boolean;
};

const SELECT_TRIGGER_CLASS =
  "h-10 w-full min-w-0 rounded-xl border-white/10 bg-white/[0.03] px-3.5 py-0 text-[13px] text-white shadow-none transition-colors hover:border-white/15 hover:bg-white/[0.05] focus-visible:border-white/25 focus-visible:ring-0 data-[state=open]:border-white/25 data-[state=open]:bg-white/[0.05] [&>span]:min-w-0 [&>span]:truncate [&_svg]:text-white/35 [&_svg]:opacity-100";

function DeviceSelect({
  label,
  value,
  devices,
  onChange,
  disabled,
}: DeviceSelectProps) {
  const { t } = useI18n();
  const current =
    value && devices.some((device) => device.id === value) ? value : null;

  return (
    <Select
      value={current ?? DEFAULT_DEVICE}
      onValueChange={(next) =>
        onChange(next === DEFAULT_DEVICE ? null : next)
      }
      disabled={disabled}
    >
      <SelectTrigger aria-label={label} className={SELECT_TRIGGER_CLASS}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-h-72">
        <SelectItem value={DEFAULT_DEVICE}>
          {t("common.systemDefault")}
        </SelectItem>
        {devices.map((device) => (
          <SelectItem key={device.id} value={device.id}>
            <span className="block max-w-[260px] truncate">{device.name}</span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function DeviceSwitch({
  devices,
  value,
  onChange,
  gpuReady,
}: {
  devices: ModelDevice[];
  value: ModelDevice;
  onChange: (device: ModelDevice) => void;
  gpuReady: boolean;
}) {
  const { t } = useI18n();
  const options = STT_DEVICE_OPTIONS.filter((option) =>
    devices.includes(option.value)
  );

  return (
    <div
      role="group"
      aria-label={t("options.device")}
      className="grid gap-1 rounded-xl border border-white/10 bg-white/[0.03] p-1"
      style={{
        gridTemplateColumns: `repeat(${Math.max(options.length, 1)}, minmax(0, 1fr))`,
      }}
    >
      {options.map((option) => {
        const active = option.value === value;
        const locked = option.value === "gpu" && !gpuReady;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            disabled={locked}
            title={locked ? t("cuda.lockedHint") : undefined}
            onClick={() => {
              if (!locked) onChange(option.value);
            }}
            className={cn(
              "h-8 rounded-lg text-[13px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-white/25",
              active
                ? "bg-white text-black"
                : "text-white/50 hover:text-white",
              locked && "cursor-not-allowed text-white/25 hover:text-white/25"
            )}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

function NoiseSwitch({
  value,
  onChange,
}: {
  value: NoiseFilter;
  onChange: (value: NoiseFilter) => void;
}) {
  const { t } = useI18n();
  const options: { value: NoiseFilter; labelKey: MessageKey }[] = [
    { value: "sensitive", labelKey: "noise.sensitive" },
    { value: "balanced", labelKey: "noise.balanced" },
    { value: "strong", labelKey: "noise.strong" },
  ];

  return (
    <div
      role="group"
      aria-label={t("options.noiseFilter")}
      className="grid grid-cols-3 gap-1 rounded-xl border border-white/10 bg-white/[0.03] p-1"
    >
      {options.map((option) => {
        const active = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={cn(
              "h-8 rounded-lg text-[12px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-white/25",
              active
                ? "bg-white text-black"
                : "text-white/50 hover:text-white"
            )}
          >
            {t(option.labelKey)}
          </button>
        );
      })}
    </div>
  );
}

function noiseHintKey(filter: NoiseFilter): MessageKey {
  if (filter === "sensitive") return "noise.sensitiveHint";
  if (filter === "strong") return "noise.strongHint";
  return "noise.balancedHint";
}

function NoiseAdvanced({
  filter,
  customDb,
  onChange,
}: {
  filter: NoiseFilter;
  customDb: number | null;
  onChange: (value: number | null) => void;
}) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  const modeDb = NOISE_MODE_DB[filter];
  const effective = customDb ?? modeDb;
  // Le curseur modifie un brouillon ; le seuil n'est appliqué (et le micro
  // relancé) qu'au relâchement, pour ne pas redémarrer la capture à chaque pas.
  const [draft, setDraft] = useState(effective);

  useEffect(() => {
    setDraft(effective);
  }, [effective]);

  const commit = (raw: number) => {
    const next = Math.min(
      NOISE_THRESHOLD_MAX_DB,
      Math.max(NOISE_THRESHOLD_MIN_DB, Math.round(raw))
    );
    onChange(next === modeDb ? null : next);
  };

  return (
    <div className="space-y-2">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((value) => !value)}
        className="flex items-center gap-1.5 rounded text-[12px] font-medium text-white/40 outline-none transition-colors hover:text-white/70 focus-visible:ring-[3px] focus-visible:ring-white/25"
      >
        <ChevronDown
          className={cn(
            "size-3.5 transition-transform",
            open && "rotate-180"
          )}
        />
        {t("noise.advanced")}
        {customDb !== null ? (
          <span className="text-white/25">· {customDb} dB</span>
        ) : null}
      </button>

      {open ? (
        <div className="space-y-2 rounded-xl border border-white/10 bg-white/[0.02] p-3">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-medium text-white/80">
              {t("noise.threshold")}
            </span>
            <span className="flex items-center gap-2">
              {customDb !== null ? (
                <button
                  type="button"
                  onClick={() => onChange(null)}
                  className="rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[11px] font-medium text-white/50 outline-none transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:ring-[3px] focus-visible:ring-white/25"
                >
                  {t("common.reset")}
                </button>
              ) : null}
              <span className="rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[11px] font-medium text-white/60 tabular-nums">
                {draft} dB
              </span>
            </span>
          </div>
          <input
            type="range"
            aria-label={t("noise.threshold")}
            min={NOISE_THRESHOLD_MIN_DB}
            max={NOISE_THRESHOLD_MAX_DB}
            step={1}
            value={draft}
            onChange={(event) => setDraft(Number(event.target.value))}
            onPointerUp={(event) =>
              commit(Number(event.currentTarget.value))
            }
            onKeyUp={(event) => commit(Number(event.currentTarget.value))}
            onBlur={(event) => commit(Number(event.currentTarget.value))}
            className="w-full cursor-pointer accent-white outline-none focus-visible:ring-[3px] focus-visible:ring-white/25"
          />
          <p className="text-[12px] leading-relaxed text-white/35">
            {t("noise.thresholdHint", { db: modeDb })}
          </p>
        </div>
      ) : null}
    </div>
  );
}

function formatDelay(ms: number): string {
  return `${(ms / 1000).toFixed(2).replace(/\.?0+$/, "")}`;
}

function RangeField({
  label,
  value,
  display,
  min,
  max,
  step,
  onChange,
}: {
  label: string;
  value: number;
  display: string;
  min: number;
  max: number;
  step: number;
  onChange: (value: number) => void;
}) {
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[13px] font-medium text-white/80">{label}</span>
        <span className="rounded-full border border-white/10 bg-white/[0.03] px-2 py-0.5 text-[11px] font-medium text-white/60 tabular-nums">
          {display}
        </span>
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        className="w-full cursor-pointer accent-white outline-none focus-visible:ring-[3px] focus-visible:ring-white/25"
      />
    </div>
  );
}

const NO_MODEL_VALUE = "__none__";

type ModelPickerProps = {
  ariaLabel: string;
  model: LibraryModel | null;
  installedModels: LibraryModel[];
  onChange: (id: string | null) => void;
};

function ModelPicker({
  ariaLabel,
  model,
  installedModels,
  onChange,
}: ModelPickerProps) {
  const { t } = useI18n();
  if (installedModels.length === 0) {
    return (
      <div className="flex h-10 w-full items-center rounded-xl border border-white/10 bg-white/[0.02] px-3.5 text-[13px] text-white/35">
        {t("options.noModelInstalled")}
      </div>
    );
  }

  return (
    <Select
      value={model ? model.id : NO_MODEL_VALUE}
      onValueChange={(next) =>
        onChange(next === NO_MODEL_VALUE ? null : next)
      }
    >
      <SelectTrigger aria-label={ariaLabel} className={SELECT_TRIGGER_CLASS}>
        <SelectValue>{model ? model.name : t("options.none")}</SelectValue>
      </SelectTrigger>
      <SelectContent className="max-h-72">
        <SelectItem value={NO_MODEL_VALUE} className="py-2.5">
          <span className="flex min-w-0 flex-col gap-0.5">
            <span className="truncate text-[13px] font-medium">
              {t("options.none")}
            </span>
            <span className="truncate text-[11px] text-white/35">
              {t("options.noModelLoaded")}
            </span>
          </span>
        </SelectItem>
        {installedModels.map((item) => (
          <SelectItem key={item.id} value={item.id} className="py-2.5">
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="truncate text-[13px] font-medium">
                {item.name}
              </span>
              <span className="truncate text-[11px] text-white/35">
                {item.publisher}
              </span>
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function LoadStatus({ load }: { load: ModelLoadState | null }) {
  const { t } = useI18n();
  if (!load) return null;
  return (
    <span
      role="status"
      className="flex shrink-0 items-center gap-1.5 text-[11px] font-medium text-white/45"
    >
      <span className="flex size-3 shrink-0 items-center justify-center">
        {load.phase === "loading" ? (
          <RotateCw className="size-3 animate-spin" />
        ) : load.phase === "loaded" ? (
          <Check className="size-3" strokeWidth={2.5} />
        ) : load.phase === "error" ? (
          <X className="size-3" />
        ) : (
          <span className="size-1.5 rounded-full bg-white/25" />
        )}
      </span>
      {load.phase === "loading"
        ? t("common.loading")
        : load.phase === "loaded"
          ? t("common.loaded")
          : load.phase === "error"
            ? t("common.failed")
            : t("common.notLoaded")}
    </span>
  );
}

type ModelDeviceFieldProps = {
  devices: ModelDevice[];
  device: ModelDevice;
  onChange: (device: ModelDevice) => void;
  cudaStatus: CudaStatus | null;
  load: ModelLoadState | null;
};

function ModelDeviceField({
  devices,
  device,
  onChange,
  cudaStatus,
  load,
}: ModelDeviceFieldProps) {
  const { t } = useI18n();
  const gpuReady = Boolean(cudaStatus?.ready);
  const gpuHint =
    devices.includes("gpu") && cudaStatus && !cudaStatus.ready
      ? !cudaStatus.supported
        ? t("cuda.onlyWindows")
        : !cudaStatus.installed
          ? t("cuda.lockedHint")
          : !cudaStatus.driverFound
            ? t("cuda.noDriver")
            : null
      : null;
  return (
    <div className="space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Cpu className="size-3.5 text-white/40" />
          <span className="text-[13px] font-medium text-white/80">
            {t("options.device")}
          </span>
        </div>
        <LoadStatus load={load} />
      </div>
      <DeviceSwitch
        devices={devices}
        value={device}
        onChange={onChange}
        gpuReady={gpuReady}
      />
      <p className="text-[12px] leading-relaxed text-white/35">
        {t("options.deviceHint")}
      </p>
      {gpuHint ? (
        <p
          role="status"
          className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[12px] leading-relaxed text-white/60"
        >
          {gpuHint}
        </p>
      ) : null}
      {load &&
      load.phase === "error" &&
      load.message &&
      load.message !== gpuHint &&
      load.message !== cudaStatus?.message ? (
        <p
          role="alert"
          className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[12px] leading-relaxed text-white/60"
        >
          {load.message}
        </p>
      ) : null}
    </div>
  );
}

/** Tiroir « Options » : modèles de transcription et de traduction, microphone et casque. */
export function SettingsSheet({
  open,
  onOpenChange,
  audio,
  micError,
  headphonesError,
  models,
  stt,
  translation,
  cudaRuntime,
  sttLoad,
  translationLoad,
  audioPrefs,
  onRestartOnboarding,
  onResetSettings,
}: SettingsSheetProps) {
  const { t, lang, setLang } = useI18n();
  const cudaStatus = cudaRuntime.status;
  const {
    supported,
    devices,
    loading,
    error,
    micId,
    setMicId,
    outputId,
    setOutputId,
    refresh,
    testOutput,
    clearError,
  } = audio;

  const [library, setLibrary] = useState<"stt" | "translation" | null>(null);
  const [confirmReset, setConfirmReset] = useState(false);
  const { model, installedModels, device, setModel, setDevice } = stt;
  const {
    model: translationModel,
    installedModels: installedTranslationModels,
    device: translationDevice,
    setModel: setTranslationModel,
    setDevice: setTranslationDevice,
  } = translation;
  const translationDevices: ModelDevice[] = translationModel
    ? translationModel.devices
    : TRANSLATION_DEVICE_OPTIONS.map((option) => option.value);

  // La liste des périphériques est relue à chaque ouverture du tiroir.
  useEffect(() => {
    if (!open) return;
    void refresh();
  }, [open, refresh]);

  // Fermer le tiroir ferme aussi la bibliothèque et annule la confirmation.
  useEffect(() => {
    if (!open) {
      setLibrary(null);
      setConfirmReset(false);
    }
  }, [open]);

  const hasInputs = devices.inputs.length > 0;
  const hasOutputs = devices.outputs.length > 0;

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-black/70 backdrop-blur-[3px] data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:animate-in data-[state=open]:fade-in-0" />
        <Dialog.Content className="fixed inset-y-0 right-0 z-50 flex h-full w-full max-w-[380px] flex-col border-l border-white/10 bg-[#080808] shadow-[-24px_0_80px_rgba(0,0,0,0.6)] outline-none data-[state=closed]:animate-out data-[state=closed]:slide-out-to-right data-[state=closed]:duration-200 data-[state=open]:animate-in data-[state=open]:slide-in-from-right data-[state=open]:duration-300">
          <div className="flex h-16 shrink-0 items-center justify-between border-b border-white/[0.06] pr-4 pl-6">
            <Dialog.Title className="text-[15px] font-semibold tracking-tight">
              {t("bar.options")}
            </Dialog.Title>
            <Dialog.Close asChild>
              <Button
                variant="ghost"
                size="icon"
                aria-label={t("common.close")}
                className="size-9 rounded-full text-white/50 hover:bg-white/[0.06] hover:text-white"
              >
                <X className="size-4" />
              </Button>
            </Dialog.Close>
          </div>

          <Dialog.Description className="sr-only">
            {t("options.description")}
          </Dialog.Description>

          <div className="brume-scroll flex-1 overflow-y-auto px-6 py-6">
            <div className="space-y-8">
              <section className="space-y-2.5">
                <h3 className="text-[11px] font-medium tracking-[0.16em] text-white/35 uppercase">
                  {t("options.interfaceLanguage")}
                </h3>
                <Select
                  value={lang}
                  onValueChange={(next) => setLang(next as UiLanguage)}
                >
                  <SelectTrigger
                    aria-label={t("options.interfaceLanguage")}
                    className={SELECT_TRIGGER_CLASS}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="max-h-72">
                    {UI_LANGUAGES.map((language) => (
                      <SelectItem key={language.code} value={language.code}>
                        {language.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[12px] leading-relaxed text-white/35">
                  {t("options.interfaceLanguageHint")}
                </p>
              </section>

              <CudaPackageSwitch
                controller={cudaRuntime}
                onRemove={() => {
                  setDevice("cpu");
                  setTranslationDevice("cpu");
                  void cudaRuntime.remove();
                }}
              />

              <section className="space-y-5">
                <h3 className="text-[11px] font-medium tracking-[0.16em] text-white/35 uppercase">
                  {t("options.speechToText")}
                </h3>

                <div className="space-y-2.5">
                  <div className="flex items-center gap-2">
                    <Captions className="size-3.5 text-white/40" />
                    <span className="text-[13px] font-medium text-white/80">
                      {t("options.model")}
                    </span>
                  </div>
                  <ModelPicker
                    ariaLabel={t("options.speechToText")}
                    model={model}
                    installedModels={installedModels}
                    onChange={setModel}
                  />
                  <p className="text-[12px] leading-relaxed text-white/35">
                    {model
                      ? t("options.transcribes")
                      : installedModels.length === 0
                        ? t("options.installFromLibrary")
                        : t("options.noModelSelected")}
                  </p>
                </div>

                {model ? (
                  <ModelDeviceField
                    devices={model.devices}
                    device={device}
                    onChange={setDevice}
                    cudaStatus={cudaStatus}
                    load={sttLoad}
                  />
                ) : null}

                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setLibrary("stt")}
                  title={t("options.browseSttTitle")}
                  className="h-10 w-full justify-start gap-2 rounded-xl border border-white/10 bg-white/[0.02] px-3.5 text-[13px] font-medium text-white/70 hover:border-white/20 hover:bg-white/[0.06] hover:text-white"
                >
                  <Library className="size-4 text-white/45" />
                  {t("options.browseLibrary")}
                </Button>
              </section>

              <section className="space-y-5">
                <h3 className="text-[11px] font-medium tracking-[0.16em] text-white/35 uppercase">
                  {t("options.translation")}
                </h3>

                <div className="space-y-2.5">
                  <div className="flex items-center gap-2">
                    <Languages className="size-3.5 text-white/40" />
                    <span className="text-[13px] font-medium text-white/80">
                      {t("options.model")}
                    </span>
                  </div>
                  <ModelPicker
                    ariaLabel={t("options.translation")}
                    model={translationModel}
                    installedModels={installedTranslationModels}
                    onChange={setTranslationModel}
                  />
                  <p className="text-[12px] leading-relaxed text-white/35">
                    {translationModel
                      ? t("options.translates")
                      : installedTranslationModels.length === 0
                        ? t("options.installFromLibrary")
                        : t("options.noModelSelected")}
                  </p>
                </div>

                <ModelDeviceField
                  devices={translationDevices}
                  device={translationDevice}
                  onChange={setTranslationDevice}
                  cudaStatus={cudaStatus}
                  load={translationModel ? translationLoad : null}
                />

                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => setLibrary("translation")}
                  title={t("options.browseTranslationTitle")}
                  className="h-10 w-full justify-start gap-2 rounded-xl border border-white/10 bg-white/[0.02] px-3.5 text-[13px] font-medium text-white/70 hover:border-white/20 hover:bg-white/[0.06] hover:text-white"
                >
                  <Library className="size-4 text-white/45" />
                  {t("options.browseLibrary")}
                </Button>
              </section>

              <section className="space-y-5">
                <div className="flex items-center justify-between">
                  <h3 className="text-[11px] font-medium tracking-[0.16em] text-white/35 uppercase">
                    {t("options.audio")}
                  </h3>
                  {supported ? (
                    <button
                      type="button"
                      onClick={() => {
                        clearError();
                        void refresh();
                      }}
                      aria-label={t("options.refreshDevicesAria")}
                      title={t("options.refreshDevices")}
                      className="flex size-7 items-center justify-center rounded-full text-white/40 outline-none transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:ring-[3px] focus-visible:ring-white/25"
                    >
                      <RotateCw
                        className={cn("size-3.5", loading && "animate-spin")}
                      />
                    </button>
                  ) : null}
                </div>

                {!supported ? (
                  <div className="flex items-start gap-3 rounded-2xl border border-white/[0.07] bg-white/[0.02] p-4">
                    <SlidersHorizontal className="mt-0.5 size-4 shrink-0 text-white/30" />
                    <p className="text-[13px] leading-relaxed text-white/45">
                      {t("options.audioDesktop")}
                    </p>
                  </div>
                ) : (
                  <>
                    <div className="space-y-2.5">
                      <div className="flex items-center gap-2">
                        <Mic className="size-3.5 text-white/40" />
                        <span className="text-[13px] font-medium text-white/80">
                          {t("options.microphone")}
                        </span>
                      </div>
                      <DeviceSelect
                        label={t("options.microphone")}
                        value={micId}
                        devices={devices.inputs}
                        onChange={setMicId}
                        disabled={loading && !hasInputs}
                      />
                      <p className="text-[12px] leading-relaxed text-white/35">
                        {hasInputs || loading
                          ? t("options.micHint")
                          : t("options.noMicrophone")}
                      </p>
                      {micError ? (
                        <p
                          role="alert"
                          className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[12px] leading-relaxed text-white/60"
                        >
                          {micError}
                        </p>
                      ) : null}
                    </div>

                    <div className="space-y-2.5">
                      <div className="flex items-center gap-2">
                        <SlidersHorizontal className="size-3.5 text-white/40" />
                        <span className="text-[13px] font-medium text-white/80">
                          {t("options.noiseFilter")}
                        </span>
                      </div>
                      <NoiseSwitch
                        value={audioPrefs.noiseFilter}
                        onChange={audioPrefs.setNoiseFilter}
                      />
                      <p className="text-[12px] leading-relaxed text-white/35">
                        {t(noiseHintKey(audioPrefs.noiseFilter))}{" "}
                        {t("noise.hintSuffix")}
                      </p>
                      <NoiseAdvanced
                        filter={audioPrefs.noiseFilter}
                        customDb={audioPrefs.customNoiseThresholdDb}
                        onChange={audioPrefs.setNoiseThresholdDb}
                      />
                    </div>

                    <div className="h-px bg-white/[0.06]" />

                    <div className="space-y-2.5">
                      <div className="flex items-center gap-2">
                        <Headphones className="size-3.5 text-white/40" />
                        <span className="text-[13px] font-medium text-white/80">
                          {t("options.headphones")}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <DeviceSelect
                            label={t("options.headphones")}
                            value={outputId}
                            devices={devices.outputs}
                            onChange={setOutputId}
                            disabled={loading && !hasOutputs}
                          />
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => void testOutput()}
                          disabled={loading && !hasOutputs}
                          title={t("options.testSound")}
                          className="h-10 shrink-0 gap-1.5 rounded-xl border border-white/10 px-3.5 text-[13px] font-medium text-white/70 hover:bg-white/[0.06] hover:text-white"
                        >
                          <Volume2 className="size-4" />
                          {t("common.test")}
                        </Button>
                      </div>
                      <p className="text-[12px] leading-relaxed text-white/35">
                        {hasOutputs || loading
                          ? t("options.headphonesHint")
                          : t("options.noHeadphones")}
                      </p>
                      {headphonesError ? (
                        <p
                          role="alert"
                          className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[12px] leading-relaxed text-white/60"
                        >
                          {headphonesError}
                        </p>
                      ) : null}
                    </div>

                    {error ? (
                      <p
                        role="alert"
                        className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[12px] leading-relaxed text-white/60"
                      >
                        {error}
                      </p>
                    ) : null}

                    <div className="h-px bg-white/[0.06]" />

                    <div className="space-y-4">
                      <div>
                        <h4 className="text-[13px] font-medium text-white/80">
                          {t("options.chatboxTitle")}
                        </h4>
                        <p className="mt-1 text-[12px] leading-relaxed text-white/35">
                          {t("options.chatboxText")}
                        </p>
                      </div>
                      <RangeField
                        label={t("options.messageLength")}
                        value={audioPrefs.chatboxMaxChars}
                        display={t("units.chars", {
                          count: audioPrefs.chatboxMaxChars,
                        })}
                        min={CHATBOX_MIN_CHARS}
                        max={CHATBOX_MAX_CHARS}
                        step={4}
                        onChange={audioPrefs.setChatboxMaxChars}
                      />
                      <RangeField
                        label={t("options.delayBetween")}
                        value={audioPrefs.chatboxDelayMs}
                        display={t("units.seconds", {
                          value: formatDelay(audioPrefs.chatboxDelayMs),
                        })}
                        min={CHATBOX_MIN_DELAY_MS}
                        max={CHATBOX_MAX_DELAY_MS}
                        step={250}
                        onChange={audioPrefs.setChatboxDelayMs}
                      />
                      <p className="text-[12px] leading-relaxed text-white/35">
                        {t("options.chatboxHint")}
                      </p>
                    </div>
                  </>
                )}
              </section>

              <section className="space-y-5">
                <h3 className="text-[11px] font-medium tracking-[0.16em] text-white/35 uppercase">
                  {t("options.setup")}
                </h3>

                <button
                  type="button"
                  onClick={onRestartOnboarding}
                  className="flex w-full items-center gap-3 rounded-xl border border-white/10 bg-white/[0.02] px-3.5 py-3 text-left outline-none transition-colors hover:border-white/20 hover:bg-white/[0.06] focus-visible:ring-[3px] focus-visible:ring-white/25"
                >
                  <Sparkles className="size-4 shrink-0 text-white/45" />
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13px] font-medium text-white/80">
                      {t("options.restartPlume")}
                    </span>
                    <span className="block text-[12px] leading-relaxed text-white/35">
                      {t("options.restartPlumeHint")}
                    </span>
                  </span>
                </button>

                {confirmReset ? (
                  <div className="space-y-3 rounded-xl border border-white/15 bg-white/[0.03] p-3.5">
                    <p className="text-[12px] leading-relaxed text-white/60">
                      {t("options.confirmReset")}
                    </p>
                    <div className="flex items-center gap-2">
                      <Button
                        type="button"
                        variant="ghost"
                        onClick={() => setConfirmReset(false)}
                        className="h-8 flex-1 rounded-lg border border-white/10 text-[12px] font-medium text-white/65 hover:bg-white/[0.06] hover:text-white"
                      >
                        {t("common.cancel")}
                      </Button>
                      <Button
                        type="button"
                        onClick={onResetSettings}
                        className="h-8 flex-1 rounded-lg bg-white text-[12px] font-semibold text-black hover:bg-white/90"
                      >
                        {t("options.resetEverything")}
                      </Button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => setConfirmReset(true)}
                    className="flex w-full items-center gap-3 rounded-xl border border-white/10 bg-white/[0.02] px-3.5 py-3 text-left outline-none transition-colors hover:border-white/20 hover:bg-white/[0.06] focus-visible:ring-[3px] focus-visible:ring-white/25"
                  >
                    <RotateCcw className="size-4 shrink-0 text-white/45" />
                    <span className="min-w-0 flex-1">
                      <span className="block text-[13px] font-medium text-white/80">
                        {t("options.resetAll")}
                      </span>
                      <span className="block text-[12px] leading-relaxed text-white/35">
                        {t("options.resetAllHint")}
                      </span>
                    </span>
                  </button>
                )}
              </section>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>

      <ModelLibrary
        open={library === "stt"}
        onOpenChange={(next) => setLibrary(next ? "stt" : null)}
        models={models}
        gpuReady={Boolean(cudaStatus?.ready)}
      />
      <ModelLibrary
        open={library === "translation"}
        onOpenChange={(next) => setLibrary(next ? "translation" : null)}
        models={models}
        gpuReady={Boolean(cudaStatus?.ready)}
        kind="translation"
      />
    </Dialog.Root>
  );
}
