import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";
import {
  Activity,
  AlignLeft,
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronDown,
  Cpu,
  Download,
  Headphones,
  Languages,
  Mic,
  Monitor,
  RotateCw,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Target,
  Volume2,
  Zap,
} from "lucide-react";

import { CudaPackageSwitch } from "@/components/cuda-package";
import { Plume, type PlumeMood } from "@/components/plume";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { WindowControls } from "@/components/window-controls";
import type { AudioDeviceController } from "@/hooks/use-audio-devices";
import type { AudioPreferences } from "@/hooks/use-audio-settings";
import type { CudaRuntimeController } from "@/hooks/use-cuda-runtime";
import type {
  ModelInstallController,
  ModelInstallProgress,
} from "@/hooks/use-model-install";
import type { SttSettings } from "@/hooks/use-stt-model";
import type { TranslationSettings } from "@/hooks/use-translation-model";
import {
  DEFAULT_DEVICE,
  isTauriRuntime,
  type AudioDeviceInfo,
} from "@/lib/audio";
import {
  FALLBACK_HARDWARE,
  invokeHardwareInfo,
  type HardwareInfo,
} from "@/lib/hardware";
import { useI18n, type MessageKey, type Translator } from "@/lib/i18n";
import { LANGUAGES, languageName } from "@/lib/languages";
import type { ModelDevice } from "@/lib/model-filters";
import type { LibraryModel } from "@/lib/models";
import {
  formatSizeGb,
  modelSizeGb,
  recommendModels,
  type ModelPriority,
  type SttTextMode,
} from "@/lib/recommend-models";
import { cn } from "@/lib/utils";

export type OnboardingResult = {
  /** Langue active (première langue parlée choisie). */
  source: string;
  /** Langue active de traduction (première langue cible différente de la source). */
  target: string;
  /** Toutes les langues que l'utilisateur parle. */
  sources: string[];
  /** Toutes les langues vers lesquelles traduire. */
  targets: string[];
};

type OnboardingProps = {
  audio: AudioDeviceController;
  models: ModelInstallController;
  stt: SttSettings;
  translation: TranslationSettings;
  cudaRuntime: CudaRuntimeController;
  initialSource: string;
  initialTarget: string;
  audioPrefs: AudioPreferences;
  onComplete: (result: OnboardingResult) => void;
};

type Step =
  | "welcome"
  | "audio"
  | "device"
  | "priority"
  | "languages"
  | "review"
  | "installing";

/** Étapes affichées dans les petits points de progression. */
const STEPS: Step[] = ["audio", "device", "priority", "languages", "review"];

/** Ordre complet des étapes, pour savoir si on avance ou si on recule. */
const STEP_FLOW: Step[] = [
  "welcome",
  "audio",
  "device",
  "priority",
  "languages",
  "review",
  "installing",
];

const SELECT_TRIGGER_CLASS =
  "h-9 w-full min-w-0 rounded-lg border-white/10 bg-white/[0.03] px-3 py-0 text-[12px] text-white shadow-none transition-colors hover:border-white/15 hover:bg-white/[0.05] focus-visible:border-white/25 focus-visible:ring-0 data-[state=open]:border-white/25 data-[state=open]:bg-white/[0.05] [&>span]:min-w-0 [&>span]:truncate [&_svg]:text-white/35 [&_svg]:opacity-100";

type Reaction = {
  mood: PlumeMood;
  line: string;
};

const POKE_LINES: MessageKey[] = [
  "plume.poke1",
  "plume.poke2",
  "plume.poke3",
  "plume.poke4",
  "plume.poke5",
  "plume.poke6",
];

const POKE_MOODS: PlumeMood[] = ["love", "excited", "happy"];

function progressPercent(progress: ModelInstallProgress): number | null {
  if (progress.phase === "extracting") return 100;
  if (progress.total !== null && progress.total > 0) {
    return Math.min(100, Math.round((progress.received / progress.total) * 100));
  }
  return null;
}

function priorityLabel(priority: ModelPriority, t: Translator): string {
  if (priority === "speed") return t("onboarding.fast");
  if (priority === "balanced") return t("onboarding.balanced");
  return t("onboarding.best");
}

function AudioDeviceSelect({
  label,
  value,
  devices,
  onChange,
  disabled,
}: {
  label: string;
  value: string | null;
  devices: AudioDeviceInfo[];
  onChange: (id: string | null) => void;
  disabled?: boolean;
}) {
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
            <span className="block max-w-[240px] truncate">
              {device.name}
            </span>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function OptionCard({
  selected,
  disabled,
  icon,
  title,
  detail,
  onSelect,
}: {
  selected: boolean;
  disabled?: boolean;
  icon: ReactNode;
  title: string;
  detail?: string;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      aria-pressed={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        "flex w-full items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-white/25",
        selected
          ? "border-white/35 bg-white/[0.06]"
          : "border-white/[0.08] bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.04]",
        disabled &&
          "cursor-not-allowed opacity-40 hover:border-white/[0.08] hover:bg-white/[0.02]"
      )}
    >
      <span className="shrink-0 text-white/55">{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block truncate text-[13px] font-medium text-white/90">
          {title}
        </span>
        {detail ? (
          <span className="block truncate text-[11px] text-white/35">
            {detail}
          </span>
        ) : null}
      </span>
      <span
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors",
          selected ? "border-white bg-white text-black" : "border-white/20"
        )}
      >
        {selected ? <Check className="size-3" strokeWidth={3} /> : null}
      </span>
    </button>
  );
}

function ChoiceCard({
  selected,
  recommended,
  icon,
  title,
  detail,
  onSelect,
}: {
  selected: boolean;
  recommended?: boolean;
  icon: ReactNode;
  title: string;
  detail?: string;
  onSelect: () => void;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      aria-pressed={selected}
      onClick={onSelect}
      className={cn(
        "relative flex flex-col items-center gap-1 rounded-xl border px-2 py-2.5 text-center outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-white/25",
        selected
          ? "border-white/35 bg-white/[0.06]"
          : "border-white/[0.08] bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.04]"
      )}
    >
      <span
        className={cn(
          "absolute top-2 right-2 flex size-3.5 items-center justify-center rounded-full border transition-colors",
          selected ? "border-white bg-white text-black" : "border-white/20"
        )}
      >
        {selected ? <Check className="size-2.5" strokeWidth={3} /> : null}
      </span>
      <span className="text-white/55">{icon}</span>
      <span className="text-[12px] font-medium text-white/90">{title}</span>
      {detail ? (
        <span className="text-[10.5px] leading-tight text-white/35">
          {detail}
        </span>
      ) : null}
      {recommended ? (
        <span className="mt-0.5 rounded-full border border-sky-200/25 bg-sky-200/[0.08] px-1.5 py-px text-[8.5px] font-medium tracking-wide text-sky-200/85">
          {t("onboarding.recommended")}
        </span>
      ) : null}
    </button>
  );
}

function LanguageGrid({
  values,
  onToggle,
}: {
  values: string[];
  onToggle: (code: string) => void;
}) {
  return (
    <div role="group" className="flex flex-wrap gap-1.5">
      {LANGUAGES.map((language) => {
        const active = values.includes(language.code);
        return (
          <button
            key={language.code}
            type="button"
            aria-pressed={active}
            onClick={() => onToggle(language.code)}
            className={cn(
              "h-8 rounded-full border px-3 text-[12px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-white/25",
              active
                ? "border-white bg-white text-black"
                : "border-white/10 bg-white/[0.02] text-white/60 hover:border-white/20 hover:bg-white/[0.05] hover:text-white"
            )}
          >
            {language.name}
          </button>
        );
      })}
    </div>
  );
}

function AlternativeList({
  label,
  options,
  selectedId,
  recommendedId,
  onPick,
}: {
  label: string;
  options: LibraryModel[];
  selectedId: string;
  recommendedId: string;
  onPick: (id: string | null) => void;
}) {
  const { t } = useI18n();
  return (
    <div>
      <p className="text-[10px] font-medium tracking-[0.14em] text-white/35 uppercase">
        {label}
      </p>
      <div className="mt-1.5 space-y-1.5">
        {options.map((model) => {
          const active = model.id === selectedId;
          const recommended = model.id === recommendedId;
          return (
            <button
              key={model.id}
              type="button"
              aria-pressed={active}
              onClick={() => onPick(recommended || active ? null : model.id)}
              className={cn(
                "flex w-full items-center gap-2 rounded-lg border px-2.5 py-2 text-left outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-white/25",
                active
                  ? "border-white/35 bg-white/[0.06]"
                  : "border-white/[0.07] bg-white/[0.02] hover:border-white/20 hover:bg-white/[0.04]"
              )}
            >
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="truncate text-[12px] font-medium text-white/85">
                    {model.name}
                  </span>
                  {recommended ? (
                    <span className="shrink-0 rounded-full border border-sky-200/25 px-1.5 py-px text-[9px] font-medium text-sky-200/70">
                      {t("onboarding.bestMatch")}
                    </span>
                  ) : null}
                </span>
                <span className="block truncate text-[10.5px] text-white/35">
                  {model.publisher} · {model.sizeLabel}
                  {model.accuracy !== undefined
                    ? ` · ${model.accuracy.toFixed(1)}%`
                    : ""}
                  {model.mode === "streaming"
                    ? ` · ${t("onboarding.liveBadge")}`
                    : ""}
                </span>
              </span>
              {active ? (
                <Check className="size-3.5 shrink-0" strokeWidth={2.5} />
              ) : null}
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Nav({
  onBack,
  onNext,
  nextLabel,
  nextDisabled,
}: {
  onBack: () => void;
  onNext: () => void;
  nextLabel?: string;
  nextDisabled?: boolean;
}) {
  const { t } = useI18n();
  return (
    <div className="mt-5 flex items-center justify-between gap-3">
      <Button
        type="button"
        variant="ghost"
        onClick={onBack}
        className="h-9 gap-1 rounded-full px-3 text-[12px] font-medium text-white/45 hover:bg-white/[0.05] hover:text-white"
      >
        <ArrowLeft className="size-3.5" />
        {t("common.back")}
      </Button>
      <Button
        type="button"
        disabled={nextDisabled}
        onClick={onNext}
        className="h-9 gap-1 rounded-full px-4 text-[12px] font-semibold"
      >
        {nextLabel ?? t("common.continue")}
        <ArrowRight className="size-3.5" />
      </Button>
    </div>
  );
}

/** Petit assistant de premier démarrage : Plume marche et nous parle. */
export function Onboarding({
  audio,
  models,
  stt,
  translation,
  cudaRuntime,
  initialSource,
  initialTarget,
  audioPrefs,
  onComplete,
}: OnboardingProps) {
  const { t } = useI18n();
  const cudaStatus = cudaRuntime.status;
  const [step, setStep] = useState<Step>("welcome");
  const [hardware, setHardware] = useState<HardwareInfo | null>(null);
  const [hardwareLoading, setHardwareLoading] = useState(true);
  const [hardwareFailed, setHardwareFailed] = useState(false);
  const [deviceChoice, setDeviceChoice] = useState<ModelDevice | null>(null);
  const [priority, setPriority] = useState<ModelPriority>("balanced");
  const [textMode, setTextMode] = useState<SttTextMode>("sentence");
  const [sources, setSources] = useState<string[]>([initialSource]);
  const [targets, setTargets] = useState<string[]>([initialTarget]);
  const [direction, setDirection] = useState<1 | -1>(1);
  const [sttOverrideId, setSttOverrideId] = useState<string | null>(null);
  const [translationOverrideId, setTranslationOverrideId] = useState<
    string | null
  >(null);
  const [showAlternatives, setShowAlternatives] = useState(false);
  // Proposition d'installer CUDA quand on sélectionne la carte graphique.
  const [cudaOffer, setCudaOffer] = useState(false);

  // Réplique temporaire de Plume et mouvement de sa bouche.
  const [reaction, setReaction] = useState<Reaction | null>(null);
  const reactionTimer = useRef<number | null>(null);
  const [chatter, setChatter] = useState(false);
  const [look, setLook] = useState({ x: 0, y: 0 });
  const lookRef = useRef({ x: 0, y: 0 });
  const mascotRef = useRef<HTMLButtonElement | null>(null);
  const pokeCount = useRef(0);

  function triggerReaction(next: Reaction, duration = 1500) {
    setReaction(next);
    if (reactionTimer.current !== null) {
      window.clearTimeout(reactionTimer.current);
    }
    reactionTimer.current = window.setTimeout(() => {
      reactionTimer.current = null;
      setReaction(null);
    }, duration);
  }

  useEffect(() => {
    return () => {
      if (reactionTimer.current !== null) {
        window.clearTimeout(reactionTimer.current);
      }
    };
  }, []);

  // Change d'étape en gardant le sens du glissement (avant / arrière).
  function goTo(next: Step) {
    const from = STEP_FLOW.indexOf(step);
    const to = STEP_FLOW.indexOf(next);
    setDirection(to >= from ? 1 : -1);
    setStep(next);
    setShowAlternatives(false);
    if (reactionTimer.current !== null) {
      window.clearTimeout(reactionTimer.current);
      reactionTimer.current = null;
    }
    setReaction(null);
  }

  // Détection automatique du matériel du PC (RAM, CPU, carte graphique).
  const loadHardware = useCallback(() => {
    if (!isTauriRuntime()) {
      setHardware(FALLBACK_HARDWARE);
      setHardwareLoading(false);
      setHardwareFailed(false);
      return;
    }
    setHardwareLoading(true);
    setHardwareFailed(false);
    invokeHardwareInfo()
      .then((info) => {
        setHardware({
          ...info,
          ramGb: info.ramGb > 0 ? info.ramGb : FALLBACK_HARDWARE.ramGb,
        });
        setHardwareLoading(false);
      })
      .catch(() => {
        setHardware(FALLBACK_HARDWARE);
        setHardwareFailed(true);
        setHardwareLoading(false);
      });
  }, []);

  useEffect(() => {
    loadHardware();
  }, [loadHardware]);

  // La liste des micros et casques est relue à l'ouverture de l'étape audio.
  useEffect(() => {
    if (step === "audio") void audio.refresh();
  }, [step, audio.refresh]);

  const hw = hardware ?? FALLBACK_HARDWARE;
  const hasGpu = hw.vramGb > 0;
  const gpuAvailable = Boolean(cudaStatus?.ready) && hasGpu;
  // CUDA n'est pas encore installé mais peut l'être sur ce PC : sélectionner la
  // carte graphique propose de l'installer.
  const cudaInstallable =
    Boolean(cudaStatus?.supported) &&
    cudaStatus?.installed === false &&
    hasGpu;
  const gpuMissingDriver =
    Boolean(cudaStatus?.installed) && !cudaStatus?.driverFound && hasGpu;
  const gpuChecking =
    hardwareLoading || (isTauriRuntime() && cudaStatus === null);
  const device: ModelDevice = deviceChoice ?? (gpuAvailable ? "gpu" : "cpu");

  const cudaProgress = cudaRuntime.progress;
  const cudaOfferPercent =
    cudaProgress && cudaProgress.total !== null && cudaProgress.total > 0
      ? Math.min(
          100,
          Math.round((cudaProgress.received / cudaProgress.total) * 100)
        )
      : null;

  // Le GPU redevient indisponible (CUDA retiré ou pilote absent) : on repasse sur CPU.
  useEffect(() => {
    if (!gpuAvailable && deviceChoice === "gpu") setDeviceChoice("cpu");
  }, [gpuAvailable, deviceChoice]);

  // CUDA vient d'être installé depuis la proposition : on sélectionne la carte.
  useEffect(() => {
    if (!cudaOffer || !gpuAvailable) return;
    setCudaOffer(false);
    setDeviceChoice("gpu");
    triggerReaction({ mood: "excited", line: t("plume.vroom") }, 1500);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cudaOffer, gpuAvailable, t]);

  const recommendation = useMemo(
    () =>
      recommendModels({
        device,
        priority,
        textMode,
        sources,
        targets,
        hardware: hw,
      }),
    [device, priority, textMode, sources, targets, hw]
  );

  const selectedStt =
    recommendation.sttOptions.find((model) => model.id === sttOverrideId) ??
    recommendation.stt;
  const selectedTranslation =
    recommendation.translationOptions.find(
      (model) => model.id === translationOverrideId
    ) ?? recommendation.translation;

  const recModels = [selectedStt, selectedTranslation];
  const missingModels = recModels.filter(
    (model) => !models.installed.includes(model.id)
  );
  const missingSizeGb = missingModels.reduce(
    (sum, model) => sum + modelSizeGb(model),
    0
  );
  const allInstalled = recModels.every((model) =>
    models.installed.includes(model.id)
  );

  // Progression moyenne des deux téléchargements, pour les répliques de Plume.
  let installPercent = 0;
  for (const model of recModels) {
    if (models.installed.includes(model.id)) {
      installPercent += 100;
      continue;
    }
    const progress = models.installing[model.id];
    if (progress) installPercent += progressPercent(progress) ?? 0;
  }
  installPercent = recModels.length > 0 ? installPercent / recModels.length : 0;

  // Humeur et petite phrase de Plume selon l'étape.
  let stepMood: PlumeMood = "happy";
  let stepLine = t("plume.hi");

  switch (step) {
    case "welcome":
      stepMood = "happy";
      stepLine = t("plume.hi");
      break;
    case "audio":
      stepMood = audio.error ? "wow" : "curious";
      stepLine = audio.error ? t("plume.audioTrouble") : t("plume.pickAudio");
      break;
    case "device":
      stepMood = gpuChecking
        ? "curious"
        : gpuAvailable
          ? "excited"
          : cudaOffer
            ? cudaProgress
              ? "excited"
              : "curious"
            : "think";
      stepLine = gpuChecking
        ? t("plume.checkingPc")
        : gpuAvailable
          ? t("plume.niceGpu")
          : cudaOffer
            ? cudaProgress
              ? t("cuda.installing")
              : t("cuda.lockedHint")
            : t("plume.useCpu");
      break;
    case "priority":
      if (priority === "quality") {
        stepMood = "focused";
        stepLine = t("plume.bestQuality");
      } else if (priority === "balanced") {
        stepMood = "happy";
        stepLine = t("plume.niceBalanceMode");
      } else {
        stepMood = "excited";
        stepLine = t("plume.fastReplies");
      }
      break;
    case "languages":
      stepMood = "happy";
      stepLine = t("plume.pickOneOrMore");
      break;
    case "review":
      stepMood = "happy";
      stepLine =
        missingModels.length === 0
          ? t("plume.allInstalledReady")
          : t("plume.looksGood");
      break;
    case "installing":
      if (allInstalled) {
        stepMood = "cheer";
        stepLine = t("plume.taDa");
      } else {
        stepMood = "excited";
        stepLine =
          installPercent >= 70
            ? t("plume.almostThere")
            : installPercent >= 35
              ? t("plume.halfway")
              : t("plume.unpacking");
      }
      break;
  }

  const mood: PlumeMood = reaction?.mood ?? stepMood;
  const line = reaction?.line ?? stepLine;

  // La bouche de Plume bouge un instant quand la bulle change.
  useEffect(() => {
    setChatter(true);
    const timer = window.setTimeout(() => setChatter(false), 700);
    return () => window.clearTimeout(timer);
  }, [line]);

  function handlePoke() {
    const index = pokeCount.current;
    pokeCount.current += 1;
    triggerReaction(
      {
        mood: POKE_MOODS[index % POKE_MOODS.length],
        line: t(POKE_LINES[index % POKE_LINES.length]),
      },
      1400
    );
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    const node = mascotRef.current;
    if (!node) return;
    const rect = node.getBoundingClientRect();
    if (rect.width === 0 || rect.height === 0) return;
    const centerX = rect.left + rect.width / 2;
    const centerY = rect.top + rect.height / 2;
    const nextX = Math.max(
      -1,
      Math.min(1, (event.clientX - centerX) / (rect.width * 2.2))
    );
    const nextY = Math.max(
      -1,
      Math.min(1, (event.clientY - centerY) / (rect.height * 2.2))
    );
    const snappedX = Math.round(nextX * 5) / 5;
    const snappedY = Math.round(nextY * 5) / 5;
    if (snappedX === lookRef.current.x && snappedY === lookRef.current.y) {
      return;
    }
    const next = { x: snappedX, y: snappedY };
    lookRef.current = next;
    setLook(next);
  }

  function handlePointerLeave() {
    if (lookRef.current.x === 0 && lookRef.current.y === 0) return;
    lookRef.current = { x: 0, y: 0 };
    setLook(lookRef.current);
  }

  function toggleSource(code: string) {
    const active = sources.includes(code);
    if (active && sources.length === 1) return;
    setSources(
      active ? sources.filter((item) => item !== code) : [...sources, code]
    );
    triggerReaction(
      {
        mood: "happy",
        line: active ? t("plume.okay") : t("plume.gotIt"),
      },
      1200
    );
  }

  function toggleTarget(code: string) {
    const active = targets.includes(code);
    if (active && targets.length === 1) return;
    setTargets(
      active ? targets.filter((item) => item !== code) : [...targets, code]
    );
    triggerReaction(
      {
        mood: "love",
        line: active ? t("plume.okay") : t("plume.lovely"),
      },
      1200
    );
  }

  function completeResult(): OnboardingResult {
    const source = sources[0] ?? initialSource;
    const target =
      targets.find((code) => code !== source) ??
      targets[0] ??
      initialTarget;
    return { source, target, sources, targets };
  }

  function applySettings() {
    stt.setDevice(device);
    stt.setModel(selectedStt.id);
    translation.setDevice(device);
    translation.setModel(selectedTranslation.id);
  }

  function handleFinish() {
    applySettings();
    if (models.desktop) {
      const toInstall = recModels.filter(
        (model) =>
          !models.installed.includes(model.id) && !models.installing[model.id]
      );
      if (toInstall.length > 0) {
        for (const model of toInstall) void models.install(model.id);
        goTo("installing");
        return;
      }
    }
    onComplete(completeResult());
  }

  // Ferme l'assistant dès que les deux modèles choisis sont installés.
  useEffect(() => {
    if (step !== "installing" || !allInstalled) return;
    const timer = window.setTimeout(
      () => onComplete(completeResult()),
      1500
    );
    return () => window.clearTimeout(timer);
  }, [
    step,
    allInstalled,
    onComplete,
    sources,
    targets,
    initialSource,
    initialTarget,
  ]);

  const progressIndex =
    step === "installing" ? STEPS.length - 1 : STEPS.indexOf(step);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("onboarding.aria")}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className="animate-in fade-in-0 fixed inset-0 z-[55] flex items-center justify-center bg-black/80 p-4 backdrop-blur-md duration-300"
    >
      <div className="relative w-full max-w-[400px]">
        <div className="animate-in fade-in-0 zoom-in-95 relative flex max-h-[calc(100vh-2rem)] w-full flex-col overflow-hidden rounded-[26px] border border-white/10 bg-[#090a0c] shadow-[0_30px_120px_rgba(0,0,0,0.85)] duration-300">
          <div
            data-tauri-drag-region
            className="flex h-10 shrink-0 items-center justify-between px-3 pl-5"
          >
            <div className="pointer-events-none flex items-center gap-1.5">
              {STEPS.map((item, index) => (
                <span
                  key={item}
                  className={cn(
                    "h-1 rounded-full transition-all duration-300",
                    index === progressIndex
                      ? "w-5 bg-white"
                      : index < progressIndex
                        ? "w-1.5 bg-white/40"
                        : "w-1.5 bg-white/10"
                  )}
                />
              ))}
            </div>
            <WindowControls />
          </div>

          <div
            key={step}
            className={cn(
              "brume-scroll min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-5",
              direction === 1
                ? "animate-step-in-forward"
                : "animate-step-in-back"
            )}
          >
            {step === "welcome" ? (
              <div>
                <h1 className="text-[22px] leading-tight font-semibold tracking-tight text-white">
                  {t("onboarding.welcomeTitle")}
                </h1>
                <p className="mt-1 text-[13px] text-white/45">
                  {t("onboarding.welcomeSubtitle")}
                </p>
                <div className="mt-5 flex items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => onComplete(completeResult())}
                    className="rounded-full px-2.5 py-1.5 text-[12px] text-white/30 outline-none transition-colors hover:text-white/60 focus-visible:ring-[3px] focus-visible:ring-white/25"
                  >
                    {t("common.skip")}
                  </button>
                  <Button
                    type="button"
                    onClick={() => goTo("audio")}
                    className="h-9 gap-1 rounded-full px-4 text-[12px] font-semibold"
                  >
                    {t("onboarding.letsGo")}
                    <ArrowRight className="size-3.5" />
                  </Button>
                </div>
              </div>
            ) : null}

            {step === "audio" ? (
              <div>
                <h2 className="text-[18px] leading-tight font-semibold tracking-tight text-white">
                  {t("onboarding.audioTitle")}
                </h2>

                {!audio.supported ? (
                  <p className="mt-4 rounded-xl border border-white/[0.08] bg-white/[0.02] px-3 py-2.5 text-[12px] text-white/45">
                    {t("common.desktopOnly")}
                  </p>
                ) : (
                  <div className="mt-4 space-y-3">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="flex items-center gap-1.5 text-[12px] font-medium text-white/55">
                          <Mic className="size-3.5" />
                          {t("options.microphone")}
                        </span>
                        <button
                          type="button"
                          onClick={() => void audio.refresh()}
                          aria-label={t("options.refreshDevicesAria")}
                          title={t("onboarding.refresh")}
                          className="flex size-6 items-center justify-center rounded-full text-white/35 outline-none transition-colors hover:bg-white/[0.06] hover:text-white focus-visible:ring-[3px] focus-visible:ring-white/25"
                        >
                          <RotateCw
                            className={cn(
                              "size-3.5",
                              audio.loading && "animate-spin"
                            )}
                          />
                        </button>
                      </div>
                      <AudioDeviceSelect
                        label={t("options.microphone")}
                        value={audio.micId}
                        devices={audio.devices.inputs}
                        onChange={audio.setMicId}
                        disabled={
                          audio.loading && audio.devices.inputs.length === 0
                        }
                      />
                    </div>

                    <div className="space-y-1.5">
                      <span className="flex items-center gap-1.5 text-[12px] font-medium text-white/55">
                        <Headphones className="size-3.5" />
                        {t("options.headphones")}
                      </span>
                      <div className="flex items-center gap-2">
                        <div className="min-w-0 flex-1">
                          <AudioDeviceSelect
                            label={t("options.headphones")}
                            value={audio.outputId}
                            devices={audio.devices.outputs}
                            onChange={audio.setOutputId}
                            disabled={
                              audio.loading &&
                              audio.devices.outputs.length === 0
                            }
                          />
                        </div>
                        <Button
                          type="button"
                          variant="ghost"
                          onClick={() => {
                            void audio.testOutput();
                            triggerReaction(
                              { mood: "excited", line: t("plume.laLaLa") },
                              1500
                            );
                          }}
                          disabled={
                            audio.loading && audio.devices.outputs.length === 0
                          }
                          title={t("options.testSound")}
                          className="h-9 shrink-0 gap-1.5 rounded-lg border border-white/10 px-3 text-[12px] font-medium text-white/70 hover:bg-white/[0.06] hover:text-white"
                        >
                          <Volume2 className="size-3.5" />
                          {t("common.test")}
                        </Button>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <span className="flex items-center gap-1.5 text-[12px] font-medium text-white/55">
                        <SlidersHorizontal className="size-3.5" />
                        {t("options.noiseFilter")}
                      </span>
                      <div className="grid grid-cols-3 gap-2">
                        <ChoiceCard
                          selected={audioPrefs.noiseFilter === "sensitive"}
                          icon={<Activity className="size-4" />}
                          title={t("noise.sensitive")}
                          detail={t("noise.sensitiveDetail")}
                          onSelect={() => {
                            audioPrefs.setNoiseFilter("sensitive");
                            triggerReaction(
                              { mood: "happy", line: t("plume.quietRoom") },
                              1400
                            );
                          }}
                        />
                        <ChoiceCard
                          selected={audioPrefs.noiseFilter === "balanced"}
                          recommended
                          icon={<Sparkles className="size-4" />}
                          title={t("noise.balanced")}
                          detail={t("noise.balancedDetail")}
                          onSelect={() => {
                            audioPrefs.setNoiseFilter("balanced");
                            triggerReaction(
                              { mood: "happy", line: t("plume.niceBalance") },
                              1400
                            );
                          }}
                        />
                        <ChoiceCard
                          selected={audioPrefs.noiseFilter === "strong"}
                          icon={<Shield className="size-4" />}
                          title={t("noise.strong")}
                          detail={t("noise.strongDetail")}
                          onSelect={() => {
                            audioPrefs.setNoiseFilter("strong");
                            triggerReaction(
                              { mood: "focused", line: t("plume.noiseStaysOut") },
                              1400
                            );
                          }}
                        />
                      </div>
                      <p className="text-[11px] leading-relaxed text-white/35">
                        {t("onboarding.noiseHint")}
                      </p>
                    </div>

                    {audio.error ? (
                      <p
                        role="alert"
                        className="rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[12px] text-white/60"
                      >
                        {audio.error}
                      </p>
                    ) : null}
                  </div>
                )}

                <Nav
                  onBack={() => goTo("welcome")}
                  onNext={() => goTo("device")}
                />
              </div>
            ) : null}

            {step === "device" ? (
              <div>
                <h2 className="text-[18px] leading-tight font-semibold tracking-tight text-white">
                  {t("onboarding.deviceTitle")}
                </h2>

                <div className="mt-4 grid gap-2">
                  <OptionCard
                    selected={!cudaOffer && device === "cpu"}
                    icon={<Cpu className="size-4" />}
                    title={t("onboarding.processor")}
                    detail={
                      hardwareLoading
                        ? t("onboarding.checking")
                        : `${hw.cpuName || "CPU"} · ${hw.ramGb} GB`
                    }
                    onSelect={() => {
                      setCudaOffer(false);
                      setDeviceChoice("cpu");
                      triggerReaction(
                        { mood: "happy", line: t("plume.steady") },
                        1400
                      );
                    }}
                  />
                  <OptionCard
                    selected={device === "gpu" || cudaOffer}
                    disabled={
                      gpuChecking || !(gpuAvailable || cudaInstallable)
                    }
                    icon={<Monitor className="size-4" />}
                    title={t("onboarding.graphicsCard")}
                    detail={
                      gpuChecking
                        ? t("onboarding.checking")
                        : gpuAvailable
                          ? `${hw.gpuName ?? "NVIDIA"} · ${hw.vramGb} GB`
                          : cudaInstallable
                            ? cudaProgress
                              ? t("cuda.installing")
                              : t("cuda.lockedHint")
                            : gpuMissingDriver
                              ? t("cuda.noDriver")
                              : t("onboarding.notAvailable")
                    }
                    onSelect={() => {
                      if (gpuAvailable) {
                        setCudaOffer(false);
                        setDeviceChoice("gpu");
                        triggerReaction(
                          { mood: "excited", line: t("plume.vroom") },
                          1500
                        );
                        return;
                      }
                      if (cudaInstallable) {
                        setCudaOffer(true);
                        triggerReaction(
                          { mood: "curious", line: t("cuda.lockedHint") },
                          1500
                        );
                      }
                    }}
                  />
                </div>

                {cudaOffer && !gpuAvailable ? (
                  <div className="mt-3 rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Monitor className="size-3.5 text-white/40" />
                        <span className="text-[13px] font-medium text-white/80">
                          {t("cuda.notInstalled")}
                        </span>
                      </div>
                      <span className="text-[11px] text-white/40">
                        {cudaProgress
                          ? t("cuda.installing")
                          : cudaRuntime.removing
                            ? t("cuda.removing")
                            : ""}
                      </span>
                    </div>

                    {cudaProgress ? (
                      <div className="mt-3 space-y-1.5">
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
                          <div
                            className={cn(
                              "h-full rounded-full bg-white transition-[width] duration-300",
                              cudaProgress.phase === "extracting" &&
                                cudaOfferPercent === null &&
                                "w-full animate-pulse"
                            )}
                            style={
                              cudaOfferPercent === null &&
                              cudaProgress.phase === "downloading"
                                ? { width: "0%" }
                                : cudaOfferPercent !== null
                                  ? { width: `${cudaOfferPercent}%` }
                                  : undefined
                            }
                          />
                        </div>
                        <p className="truncate text-[11px] text-white/35">
                          {cudaProgress.phase === "extracting"
                            ? t("common.extracting")
                            : t("library.downloading")}
                          {cudaOfferPercent !== null
                            ? ` ${cudaOfferPercent}%`
                            : ""}
                          {cudaProgress.phase === "downloading" &&
                          cudaProgress.step
                            ? ` · ${cudaProgress.step}`
                            : ""}
                        </p>
                      </div>
                    ) : (
                      <>
                        <p className="mt-2.5 text-[12px] leading-relaxed text-white/45">
                          {gpuMissingDriver
                            ? t("cuda.noDriver")
                            : t("cuda.cudaHint")}
                        </p>
                        {cudaRuntime.error ? (
                          <p
                            role="alert"
                            className="mt-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[12px] leading-relaxed text-white/60"
                          >
                            {cudaRuntime.error}
                          </p>
                        ) : null}
                        <div className="mt-3 flex items-center justify-end gap-2">
                          <Button
                            type="button"
                            variant="ghost"
                            onClick={() => {
                              setCudaOffer(false);
                              cudaRuntime.clearError();
                            }}
                            className="h-8 rounded-full px-3.5 text-[12px] font-medium text-white/55 hover:bg-white/[0.06] hover:text-white"
                          >
                            {t("common.cancel")}
                          </Button>
                          {!gpuMissingDriver ? (
                            <Button
                              type="button"
                              disabled={cudaRuntime.busy}
                              onClick={() => void cudaRuntime.install()}
                              className="h-8 gap-1.5 rounded-full px-4 text-[12px] font-semibold"
                            >
                              <Download className="size-3.5" />
                              {t("common.install")}
                            </Button>
                          ) : null}
                        </div>
                      </>
                    )}
                  </div>
                ) : (
                  <CudaPackageSwitch
                    controller={cudaRuntime}
                    onRemove={() => {
                      setDeviceChoice("cpu");
                      void cudaRuntime.remove();
                    }}
                    className="mt-3"
                  />
                )}

                {hardwareFailed ? (
                  <p className="mt-2.5 flex items-center justify-between gap-2 text-[11px] text-white/35">
                    {t("onboarding.pcReadFailed")}
                    <button
                      type="button"
                      onClick={loadHardware}
                      className="font-medium text-white/60 hover:text-white"
                    >
                      {t("common.retry")}
                    </button>
                  </p>
                ) : null}

                <Nav
                  onBack={() => goTo("audio")}
                  onNext={() => goTo("priority")}
                  nextDisabled={cudaOffer && !gpuAvailable}
                />
              </div>
            ) : null}

            {step === "priority" ? (
              <div>
                <h2 className="text-[18px] leading-tight font-semibold tracking-tight text-white">
                  {t("onboarding.priorityTitle")}
                </h2>

                <div className="mt-4 grid grid-cols-3 gap-2">
                  <ChoiceCard
                    selected={priority === "speed"}
                    icon={<Zap className="size-4" />}
                    title={t("onboarding.fast")}
                    detail={t("onboarding.fastDetail")}
                    onSelect={() => {
                      setPriority("speed");
                      triggerReaction(
                        { mood: "excited", line: t("plume.zooom") },
                        1400
                      );
                    }}
                  />
                  <ChoiceCard
                    selected={priority === "balanced"}
                    recommended
                    icon={<Sparkles className="size-4" />}
                    title={t("onboarding.balanced")}
                    detail={t("onboarding.balancedDetail")}
                    onSelect={() => {
                      setPriority("balanced");
                      triggerReaction(
                        { mood: "happy", line: t("plume.niceBalance") },
                        1400
                      );
                    }}
                  />
                  <ChoiceCard
                    selected={priority === "quality"}
                    icon={<Target className="size-4" />}
                    title={t("onboarding.best")}
                    detail={t("onboarding.bestDetail")}
                    onSelect={() => {
                      setPriority("quality");
                      triggerReaction(
                        { mood: "focused", line: t("plume.topQuality") },
                        1400
                      );
                    }}
                  />
                </div>

                <p className="mt-4 text-[12px] font-medium text-white/55">
                  {t("onboarding.textTime")}
                </p>
                <div className="mt-2 grid grid-cols-2 gap-2">
                  <ChoiceCard
                    selected={textMode === "live"}
                    icon={<Activity className="size-4" />}
                    title={t("onboarding.liveWords")}
                    detail={t("onboarding.liveWordsDetail")}
                    onSelect={() => {
                      setTextMode("live");
                      triggerReaction(
                        { mood: "excited", line: t("plume.liveWords") },
                        1400
                      );
                    }}
                  />
                  <ChoiceCard
                    selected={textMode === "sentence"}
                    recommended
                    icon={<AlignLeft className="size-4" />}
                    title={t("onboarding.sentences")}
                    detail={t("onboarding.sentencesDetail")}
                    onSelect={() => {
                      setTextMode("sentence");
                      triggerReaction(
                        { mood: "happy", line: t("plume.fullSentences") },
                        1400
                      );
                    }}
                  />
                </div>

                <Nav
                  onBack={() => goTo("device")}
                  onNext={() => goTo("languages")}
                />
              </div>
            ) : null}

            {step === "languages" ? (
              <div>
                <h2 className="text-[18px] leading-tight font-semibold tracking-tight text-white">
                  {t("onboarding.languagesTitle")}
                </h2>

                <div className="mt-4 space-y-3">
                  <div className="space-y-1.5">
                    <p className="text-[10px] font-medium tracking-[0.14em] text-white/35 uppercase">
                      {t("bar.iSpeak")}
                    </p>
                    <LanguageGrid values={sources} onToggle={toggleSource} />
                  </div>
                  <div className="space-y-1.5">
                    <p className="text-[10px] font-medium tracking-[0.14em] text-white/35 uppercase">
                      {t("onboarding.translateInto")}
                    </p>
                    <LanguageGrid values={targets} onToggle={toggleTarget} />
                  </div>
                </div>

                <Nav
                  onBack={() => goTo("priority")}
                  onNext={() => goTo("review")}
                />
              </div>
            ) : null}

            {step === "review" ? (
              <div>
                <h2 className="text-[18px] leading-tight font-semibold tracking-tight text-white">
                  {t("onboarding.reviewTitle")}
                </h2>
                <p className="mt-1.5 flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[12px] text-white/45">
                  <Languages className="size-3.5 shrink-0 text-white/35" />
                  <span>
                    {sources.map(languageName).join(", ")} →{" "}
                    {targets.map(languageName).join(", ")}
                  </span>
                  <span className="text-white/15">·</span>
                  {device === "gpu" ? (
                    <Monitor className="size-3.5 shrink-0 text-white/35" />
                  ) : (
                    <Cpu className="size-3.5 shrink-0 text-white/35" />
                  )}
                  {device === "gpu" ? "GPU" : "CPU"}
                  <span className="text-white/15">·</span>
                  {priorityLabel(priority, t)}
                </p>

                <div className="mt-3 space-y-2">
                  {recModels.map((model, index) => {
                    const installed = models.installed.includes(model.id);
                    return (
                      <div
                        key={model.id}
                        className="flex items-center gap-2.5 rounded-xl border border-white/[0.08] bg-white/[0.02] px-3 py-2.5"
                      >
                        {index === 0 ? (
                          <Mic className="size-4 shrink-0 text-white/40" />
                        ) : (
                          <Languages className="size-4 shrink-0 text-white/40" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-[13px] font-medium text-white/90">
                            {model.name}
                          </p>
                          <p className="text-[11px] text-white/35">
                            {index === 0
                              ? t("options.speechToText")
                              : t("options.translation")}{" "}
                            · {model.sizeLabel}
                            {model.accuracy !== undefined
                              ? ` · ${model.accuracy.toFixed(1)}%`
                              : ""}
                          </p>
                        </div>
                        {installed ? (
                          <Check
                            className="size-4 shrink-0 text-sky-300/80"
                            strokeWidth={2.5}
                          />
                        ) : (
                          <Download className="size-3.5 shrink-0 text-white/35" />
                        )}
                      </div>
                    );
                  })}
                </div>

                {recommendation.sttOptions.length +
                  recommendation.translationOptions.length >
                2 ? (
                  <button
                    type="button"
                    onClick={() => setShowAlternatives((value) => !value)}
                    className="mt-2.5 inline-flex items-center gap-1.5 rounded-full py-1 text-[11px] font-medium text-white/45 outline-none transition-colors hover:text-white focus-visible:ring-[3px] focus-visible:ring-white/25"
                  >
                    <ChevronDown
                      className={cn(
                        "size-3.5 transition-transform duration-200",
                        showAlternatives && "rotate-180"
                      )}
                    />
                    {showAlternatives
                      ? t("onboarding.hideOtherChoices")
                      : t("onboarding.seeOtherChoices")}
                  </button>
                ) : null}

                {showAlternatives ? (
                  <div className="mt-2.5 space-y-3">
                    <AlternativeList
                      label={t("options.speechToText")}
                      options={recommendation.sttOptions}
                      selectedId={selectedStt.id}
                      recommendedId={recommendation.stt.id}
                      onPick={(id) => {
                        setSttOverrideId(id);
                        if (id) {
                          triggerReaction(
                            { mood: "happy", line: t("plume.nicePick") },
                            1300
                          );
                        }
                      }}
                    />
                    <AlternativeList
                      label={t("options.translation")}
                      options={recommendation.translationOptions}
                      selectedId={selectedTranslation.id}
                      recommendedId={recommendation.translation.id}
                      onPick={(id) => {
                        setTranslationOverrideId(id);
                        if (id) {
                          triggerReaction(
                            { mood: "happy", line: t("plume.nicePick") },
                            1300
                          );
                        }
                      }}
                    />
                  </div>
                ) : null}

                {models.desktop && missingModels.length > 0 ? (
                  <p className="mt-2.5 text-[11px] text-white/35">
                    {t("onboarding.toDownload", {
                      size: formatSizeGb(missingSizeGb),
                    })}
                  </p>
                ) : null}

                <Nav
                  onBack={() => goTo("languages")}
                  onNext={handleFinish}
                  nextLabel={
                    models.desktop && missingModels.length > 0
                      ? t("common.install")
                      : t("common.finish")
                  }
                />
              </div>
            ) : null}

            {step === "installing" ? (
              <div>
                <h2 className="text-[18px] leading-tight font-semibold tracking-tight text-white">
                  {allInstalled
                    ? t("onboarding.allSetTitle")
                    : t("onboarding.installingTitle")}
                </h2>

                <div className="mt-4 space-y-2">
                  {recModels.map((model) => {
                    const installed = models.installed.includes(model.id);
                    const progress = models.installing[model.id];
                    const error = models.errors[model.id];
                    const percent = progress ? progressPercent(progress) : null;
                    return (
                      <div
                        key={model.id}
                        className="rounded-xl border border-white/[0.08] bg-white/[0.02] px-3 py-2.5"
                      >
                        <div className="flex items-center justify-between gap-3">
                          <p className="min-w-0 flex-1 truncate text-[13px] font-medium text-white/90">
                            {model.name}
                          </p>
                          <span className="shrink-0 text-[11px] text-white/40">
                            {installed
                              ? t("common.installed")
                              : error
                                ? t("common.failed")
                                : progress
                                  ? progress.phase === "extracting"
                                    ? t("common.extracting")
                                    : percent !== null
                                      ? `${percent}%`
                                      : "…"
                                  : t("onboarding.waiting")}
                          </span>
                        </div>

                        {!installed && progress ? (
                          <div className="mt-2 h-1 w-full overflow-hidden rounded-full bg-white/10">
                            <div
                              className={cn(
                                "h-full rounded-full bg-white transition-[width] duration-300",
                                progress.phase === "extracting" &&
                                  "w-full animate-pulse"
                              )}
                              style={
                                progress.phase === "extracting"
                                  ? undefined
                                  : { width: `${percent ?? 0}%` }
                              }
                            />
                          </div>
                        ) : null}

                        {!installed && !progress && error ? (
                          <div className="mt-1.5 flex items-center justify-between gap-2">
                            <p
                              role="alert"
                              className="min-w-0 truncate text-[11px] text-white/50"
                            >
                              {error}
                            </p>
                            <button
                              type="button"
                              onClick={() => void models.install(model.id)}
                              className="shrink-0 text-[11px] font-medium text-white/65 hover:text-white"
                            >
                              {t("common.retry")}
                            </button>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                </div>

                <div className="mt-4 flex items-center justify-between gap-3">
                  <p className="text-[11px] text-white/30">
                    {t("onboarding.runsBackground")}
                  </p>
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => onComplete(completeResult())}
                    className="h-9 rounded-full border border-white/10 px-4 text-[12px] font-medium text-white/65 hover:bg-white/[0.06] hover:text-white"
                  >
                    {t("common.close")}
                  </Button>
                </div>
              </div>
            ) : null}
          </div>
        </div>

        {/* Plume marche sur le bord du haut de la fenêtre. */}
        <div className="plume-stroll pointer-events-none absolute -top-[46px] z-20 -translate-x-1/2">
          <div
            key={`line-${line}`}
            className="absolute bottom-[54px] left-1/2 -translate-x-1/2"
          >
            <span className="plume-bubble block w-max rounded-full border border-white/10 bg-[#14161a] px-3 py-1 text-[11px] font-medium whitespace-nowrap text-white/80 shadow-[0_8px_20px_rgba(0,0,0,0.45)]">
              {line}
            </span>
          </div>

          <div className="plume-walk">
            <button
              ref={mascotRef}
              type="button"
              onClick={handlePoke}
              aria-label={t("onboarding.playWithPlume")}
              title={t("onboarding.clickPlume")}
              className="pointer-events-auto block size-14 cursor-pointer rounded-full outline-none transition-transform duration-200 hover:scale-105 focus-visible:ring-[3px] focus-visible:ring-white/25 active:scale-95"
            >
              <Plume
                mood={mood}
                look={look}
                talking={chatter}
                className="size-full drop-shadow-[0_8px_14px_rgba(0,0,0,0.55)]"
              />
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
