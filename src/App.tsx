import { useCallback, useEffect, useRef, useState } from "react";

import { ComposeBar } from "@/components/compose-bar";
import {
  ControlBar,
  type ToggleKey,
  type Toggles,
} from "@/components/control-bar";
import { Onboarding, type OnboardingResult } from "@/components/onboarding";
import { SettingsSheet } from "@/components/settings-sheet";
import { TranscriptPanel, type Message } from "@/components/transcript-panel";
import { useAudioDevices } from "@/hooks/use-audio-devices";
import { useAudioPreferences } from "@/hooks/use-audio-settings";
import { useCudaRuntime } from "@/hooks/use-cuda-runtime";
import { useHeadphonesCapture } from "@/hooks/use-headphones";
import { useMicCapture } from "@/hooks/use-mic";
import { useModelInstall } from "@/hooks/use-model-install";
import {
  selectedLoadStatus,
  useModelLoads,
  useModelPreload,
} from "@/hooks/use-model-preload";
import { useSttModel } from "@/hooks/use-stt-model";
import { useTranslationModel } from "@/hooks/use-translation-model";
import {
  useTranscription,
  type TranscriptionSource,
} from "@/hooks/use-transcription";
import {
  invokePreloadTranscription,
  invokeUnloadTranscription,
  isTauriRuntime,
} from "@/lib/audio";
import { cudaStatusMessage } from "@/lib/cuda";
import { useI18n } from "@/lib/i18n";
import { DEFAULT_SOURCE, DEFAULT_TARGET, LANGUAGES } from "@/lib/languages";
import { invokeSendOscChatbox } from "@/lib/osc";
import {
  invokePreloadTranslation,
  invokeTranslate,
  invokeUnloadTranslation,
} from "@/lib/translate";
import { cn } from "@/lib/utils";
import logoUrl from "../logo.png";

/** Clé locale : l'assistant de premier démarrage a déjà été terminé. */
const ONBOARDING_KEY = "brume.onboarding.v2.done";
/** Ancienne clé (setup sans Plume), effacée pour revoir le nouvel assistant. */
const LEGACY_ONBOARDING_KEY = "brume.onboarding.done";
const STORAGE_SOURCE = "brume.language.source";
const STORAGE_TARGET = "brume.language.target";
const STORAGE_SOURCES = "brume.language.sources";
const STORAGE_TARGETS = "brume.language.targets";

function readOnboardingDone(): boolean {
  try {
    window.localStorage.removeItem(LEGACY_ONBOARDING_KEY);
    return window.localStorage.getItem(ONBOARDING_KEY) === "1";
  } catch {
    return false;
  }
}

/** Paire de langues mémorisée, avec deux langues différentes garanties. */
function readStoredLanguages(): { source: string; target: string } {
  const isValid = (value: string | null): value is string =>
    value !== null && LANGUAGES.some((language) => language.code === value);
  try {
    const storedSource = window.localStorage.getItem(STORAGE_SOURCE);
    const storedTarget = window.localStorage.getItem(STORAGE_TARGET);
    const source = isValid(storedSource) ? storedSource : DEFAULT_SOURCE;
    let target = isValid(storedTarget) ? storedTarget : DEFAULT_TARGET;
    if (target === source) {
      target = source === DEFAULT_TARGET ? DEFAULT_SOURCE : DEFAULT_TARGET;
    }
    return { source, target };
  } catch {
    return { source: DEFAULT_SOURCE, target: DEFAULT_TARGET };
  }
}

export default function App() {
  const { t } = useI18n();
  const [source, setSource] = useState(() => readStoredLanguages().source);
  const [target, setTarget] = useState(() => readStoredLanguages().target);
  const [toggles, setToggles] = useState<Toggles>({
    osc: true,
    mic: false,
    headphones: false,
    translate: true,
  });
  const [messages, setMessages] = useState<Message[]>([]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [onboardingDone, setOnboardingDone] = useState(readOnboardingDone);
  const [micError, setMicError] = useState<string | null>(null);
  const [headphonesError, setHeadphonesError] = useState<string | null>(null);
  const [translationError, setTranslationError] = useState<string | null>(null);
  // Écran de démarrage : le logo apparaît, reste un instant, puis s'efface.
  const [splash, setSplash] = useState<"in" | "out" | "done">("in");

  const audio = useAudioDevices();
  const audioPrefs = useAudioPreferences();
  const models = useModelInstall();
  const stt = useSttModel(models.installed);
  const translation = useTranslationModel(models.installed);
  const cudaRuntime = useCudaRuntime();
  const cudaStatus = cudaRuntime.status;
  const modelId = stt.model?.id ?? null;

  // État de chargement réel des deux moteurs, affiché dans Options et dans
  // la barre d'écriture.
  const loads = useModelLoads();
  const sttLoad = selectedLoadStatus(loads.stt, modelId, stt.device);
  const translationLoad = selectedLoadStatus(
    loads.translation,
    translation.model?.id ?? null,
    translation.device
  );
  // Recharge le modèle dès qu'on change de périphérique (CPU / GPU) ou de
  // modèle dans Options ; le choix « None » décharge le moteur.
  useModelPreload(
    modelId,
    stt.device,
    source.toLowerCase(),
    cudaStatus,
    invokePreloadTranscription,
    invokeUnloadTranscription
  );
  useModelPreload(
    translation.model?.id ?? null,
    translation.device,
    null,
    cudaStatus,
    invokePreloadTranslation,
    invokeUnloadTranslation
  );

  // Sans paquet CUDA prêt (non installé ou pilote absent), les moteurs
  // repassent sur le processeur au lieu de rester bloqués sur GPU.
  const setSttDevice = stt.setDevice;
  const setTranslationDevice = translation.setDevice;
  useEffect(() => {
    if (!cudaStatus || cudaStatus.ready) return;
    if (stt.device === "gpu") setSttDevice("cpu");
    if (translation.device === "gpu") setTranslationDevice("cpu");
  }, [
    cudaStatus,
    stt.device,
    setSttDevice,
    translation.device,
    setTranslationDevice,
  ]);

  // Dernier modèle de traduction choisi, relu par la file d'attente.
  const translationModelIdRef = useRef<string | null>(null);
  translationModelIdRef.current = translation.model?.id ?? null;

  // Le bouton OSC est relu au moment où la traduction arrive.
  const oscEnabledRef = useRef(toggles.osc);
  oscEnabledRef.current = toggles.osc;

  // Limites du chatbox VRChat relues au moment de l'envoi.
  const chatboxMaxCharsRef = useRef(audioPrefs.chatboxMaxChars);
  chatboxMaxCharsRef.current = audioPrefs.chatboxMaxChars;
  const chatboxDelayMsRef = useRef(audioPrefs.chatboxDelayMs);
  chatboxDelayMsRef.current = audioPrefs.chatboxDelayMs;

  // Sans modèle de transcription, le micro et le casque ne peuvent pas rester actifs.
  useEffect(() => {
    if (modelId) return;
    setToggles((previous) =>
      previous.mic || previous.headphones
        ? { ...previous, mic: false, headphones: false }
        : previous
    );
  }, [modelId]);

  const nextId = useRef(1);
  // File d'attente des traductions : les messages sont traduits dans l'ordre
  // où ils arrivent (un seul moteur llama.cpp tourne à la fois).
  const translationQueue = useRef<Promise<void>>(Promise.resolve());

  const handleMicError = useCallback((message: string) => {
    setMicError(message);
    setToggles((previous) =>
      previous.mic ? { ...previous, mic: false } : previous
    );
  }, []);

  const handleHeadphonesError = useCallback((message: string) => {
    setHeadphonesError(message);
    setToggles((previous) =>
      previous.headphones ? { ...previous, headphones: false } : previous
    );
  }, []);

  // Fin de l'assistant : applique les langues choisies et ne le remontre plus.
  const completeOnboarding = useCallback((result: OnboardingResult) => {
    setSource(result.source);
    setTarget(result.target);
    try {
      window.localStorage.setItem(ONBOARDING_KEY, "1");
      window.localStorage.setItem(
        STORAGE_SOURCES,
        JSON.stringify(result.sources)
      );
      window.localStorage.setItem(
        STORAGE_TARGETS,
        JSON.stringify(result.targets)
      );
    } catch {
      // Stockage indisponible : l'assistant reviendra au prochain lancement.
    }
    setOnboardingDone(true);
  }, []);

  // Mémorise les langues choisies (y compris celles de l'assistant).
  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_SOURCE, source);
    } catch {
      // Stockage indisponible : le choix reste en mémoire seulement.
    }
  }, [source]);

  useEffect(() => {
    try {
      window.localStorage.setItem(STORAGE_TARGET, target);
    } catch {
      // Stockage indisponible : le choix reste en mémoire seulement.
    }
  }, [target]);

  useEffect(() => {
    const outTimer = window.setTimeout(() => setSplash("out"), 1300);
    const doneTimer = window.setTimeout(() => setSplash("done"), 1850);
    return () => {
      window.clearTimeout(outTimer);
      window.clearTimeout(doneTimer);
    };
  }, []);

  // Titre de la fenêtre dans la langue de l'interface.
  useEffect(() => {
    document.title = t("app.title");
  }, [t]);

  // Écoute réelle du micro choisi quand le bouton Mic est actif.
  const micLevelRef = useMicCapture(
    toggles.mic,
    audio.micId,
    modelId,
    stt.device,
    source.toLowerCase(),
    audioPrefs.noiseFilter,
    audioPrefs.noiseThresholdDb,
    handleMicError
  );

  // Écoute de ce qui sort du casque (ce que les autres disent).
  useHeadphonesCapture(
    toggles.headphones,
    audio.outputId,
    modelId,
    stt.device,
    target.toLowerCase(),
    handleHeadphonesError
  );

  // Traduit un message en arrière-plan quand Translate est actif et qu'un
  // modèle de traduction installé est choisi. Le backend démarre llama-server
  // au changement de modèle / périphérique ou au premier message, puis le
  // garde chargé.
  const enqueueTranslation = useCallback(
    (
      id: number,
      text: string,
      fromCode: string,
      toCode: string,
      sendOsc: boolean
    ) => {
      if (!toggles.translate || fromCode === toCode) return;

      const model = translation.model;
      if (!model) {
        setTranslationError(t("app.noTranslationModel"));
        return;
      }
      if (!isTauriRuntime()) {
        setTranslationError(t("app.translationDesktop"));
        return;
      }
      if (translation.device === "gpu" && cudaStatus && !cudaStatus.ready) {
        setTranslationError(cudaStatusMessage(cudaStatus, t));
        return;
      }

      setTranslationError(null);
      setMessages((previous) =>
        previous.map((message) =>
          message.id === id
            ? {
                ...message,
                translating: true,
                translated: "",
                translationError: undefined,
              }
            : message
        )
      );

      // Le backend adapte le prompt au modèle : il lui faut les codes de langue.
      const from = fromCode.toLowerCase();
      const to = toCode.toLowerCase();
      const modelId = model.id;
      const device = translation.device;

      translationQueue.current = translationQueue.current.then(async () => {
        // Le choix « None » a été fait entre-temps : aucun modèle n'est chargé.
        if (!translationModelIdRef.current) {
          setMessages((previous) =>
            previous.map((message) =>
              message.id === id
                ? {
                    ...message,
                    translating: false,
                    translated: message.original,
                    translationError: undefined,
                  }
                : message
            )
          );
          return;
        }
        try {
          const translated = await invokeTranslate({
            modelId,
            device,
            text,
            from,
            to,
          });
          const result =
            typeof translated === "string" ? translated.trim() : "";
          if (!result) {
            throw new Error(t("app.emptyTranslation"));
          }
          setMessages((previous) =>
            previous.map((message) =>
              message.id === id
                ? {
                    ...message,
                    translating: false,
                    translated: result,
                    translationError: undefined,
                  }
                : message
            )
          );
          // VRChat reçoit uniquement la traduction, jamais le texte d'origine.
          if (sendOsc && oscEnabledRef.current && isTauriRuntime()) {
            void invokeSendOscChatbox(result, {
              maxChars: chatboxMaxCharsRef.current,
              intervalMs: chatboxDelayMsRef.current,
            }).catch((error) => {
              const detail =
                error instanceof Error ? error.message : String(error);
              setTranslationError(t("app.oscError", { detail }));
            });
          }
        } catch (error) {
          const detail =
            error instanceof Error ? error.message : String(error);
          setMessages((previous) =>
            previous.map((message) =>
              message.id === id
                ? {
                    ...message,
                    translating: false,
                    translated: message.original,
                    translationError: detail,
                  }
                : message
            )
          );
          setTranslationError(t("app.translationFailed", { detail }));
        }
      });
    },
    [toggles.translate, translation.model, translation.device, cudaStatus, t]
  );

  // Identifiant du message provisoire (partiels streaming) de chaque source.
  const partialIdsRef = useRef<Record<TranscriptionSource, number | null>>({
    mic: null,
    headphones: null,
  });

  // Phrases transcrites par le modèle : le micro remplit « Toi », le casque
  // remplit « Eux ». Les partiels streaming (isFinal faux) mettent à jour le
  // même message sur place ; la traduction ne part qu'à la phrase finale.
  const handleTranscription = useCallback(
    (from: TranscriptionSource, text: string, isFinal: boolean) => {
      const side = from === "mic" ? "me" : "them";
      const transcribed = from === "headphones";
      const partialId = partialIdsRef.current[from];

      if (!isFinal) {
        const id = partialId ?? nextId.current++;
        partialIdsRef.current[from] = id;
        setMessages((previous) =>
          partialId === null
            ? [
                ...previous,
                {
                  id,
                  side,
                  original: text,
                  translated: text,
                  transcribed,
                  partial: true,
                },
              ]
            : previous.map((message) =>
                message.id === id
                  ? { ...message, original: text, partial: true }
                  : message
              )
        );
        return;
      }

      const id = partialId ?? nextId.current++;
      partialIdsRef.current[from] = null;
      setMessages((previous) =>
        partialId === null
          ? [
              ...previous,
              {
                id,
                side,
                original: text,
                translated: text,
                transcribed,
              },
            ]
          : previous.map((message) =>
              message.id === id
                ? {
                    ...message,
                    original: text,
                    translated: text,
                    partial: false,
                  }
                : message
            )
      );
      if (from === "mic") {
        enqueueTranslation(id, text, source, target, true);
      } else {
        enqueueTranslation(id, text, target, source, false);
      }
    },
    [enqueueTranslation, source, target]
  );
  useTranscription(handleTranscription);

  // Changer de micro ou de casque efface l'erreur précédente.
  useEffect(() => {
    setMicError(null);
  }, [audio.micId]);

  useEffect(() => {
    setHeadphonesError(null);
  }, [audio.outputId]);

  // Un changement de langue, de modèle, de périphérique ou du bouton Trad
  // efface l'ancienne erreur de traduction.
  useEffect(() => {
    setTranslationError(null);
  }, [
    source,
    target,
    toggles.translate,
    translation.device,
    translation.model?.id,
  ]);

  const toggle = (key: ToggleKey) => {
    if (key === "mic") setMicError(null);
    if (key === "headphones") setHeadphonesError(null);
    if (key === "translate") {
      setTranslationError(null);
      if (!toggles.translate && !translation.model) {
        setTranslationError(t("app.noTranslationModel"));
      }
    }

    if ((key === "mic" || key === "headphones") && !toggles[key]) {
      const fail = (message: string) =>
        key === "mic" ? setMicError(message) : setHeadphonesError(message);

      if (!isTauriRuntime()) {
        fail(t("app.transcriptionDesktop"));
        return;
      }
      if (!stt.model) {
        fail(t("app.noSttModel"));
        return;
      }
      if (stt.device === "gpu" && cudaStatus && !cudaStatus.ready) {
        fail(cudaStatusMessage(cudaStatus, t));
        return;
      }
    }

    setToggles((previous) => ({ ...previous, [key]: !previous[key] }));
  };

  const swapLanguages = () => {
    setSource(target);
    setTarget(source);
  };

  // Relance l'assistant Plume sans toucher aux autres réglages.
  const restartOnboarding = useCallback(() => {
    setSettingsOpen(false);
    setToggles((previous) =>
      previous.mic || previous.headphones
        ? { ...previous, mic: false, headphones: false }
        : previous
    );
    try {
      window.localStorage.removeItem(ONBOARDING_KEY);
    } catch {
      // Stockage indisponible : l'assistant s'affiche quand même.
    }
    setOnboardingDone(false);
  }, []);

  // Efface tous les réglages Brume puis recharge l'application.
  const resetAllSettings = useCallback(() => {
    setSettingsOpen(false);
    setToggles({
      osc: true,
      mic: false,
      headphones: false,
      translate: true,
    });
    try {
      const keys: string[] = [];
      for (let index = 0; index < window.localStorage.length; index += 1) {
        const key = window.localStorage.key(index);
        if (key && key.startsWith("brume.")) keys.push(key);
      }
      for (const key of keys) window.localStorage.removeItem(key);
    } catch {
      // Stockage indisponible : rien à effacer.
    }
    // Laisse le temps aux captures audio de s'arrêter avant le rechargement.
    window.setTimeout(() => window.location.reload(), 250);
  }, []);

  // Vide le fil de messages ; les partiels en cours repartent sur un nouveau message.
  const clearMessages = () => {
    partialIdsRef.current = { mic: null, headphones: null };
    setMessages([]);
  };

  const sendMessage = (text: string) => {
    const id = nextId.current++;
    setMessages((previous) => [
      ...previous,
      {
        id,
        side: "me",
        original: text,
        translated: text,
      },
    ]);
    enqueueTranslation(id, text, source, target, true);
  };

  return (
    <div className="flex h-full flex-col">
      <ControlBar
        source={source}
        target={target}
        onSourceChange={setSource}
        onTargetChange={setTarget}
        onSwap={swapLanguages}
        toggles={toggles}
        onToggle={toggle}
        onOpenSettings={() => setSettingsOpen(true)}
      />

      <main className="flex min-h-0 flex-1 flex-col">
        <TranscriptPanel
          messages={messages}
          showTranslations={toggles.translate}
          onClear={clearMessages}
        />
        <ComposeBar
          micActive={toggles.mic}
          micLevelRef={micLevelRef}
          micError={micError ?? headphonesError}
          translationError={translationError}
          speechLoad={sttLoad}
          translationLoad={translationLoad}
          hasSpeechModel={modelId !== null}
          hasTranslationModel={translation.model !== null}
          onSend={sendMessage}
        />
      </main>

      <SettingsSheet
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        audio={audio}
        micError={micError}
        headphonesError={headphonesError}
        models={models}
        stt={stt}
        translation={translation}
        cudaRuntime={cudaRuntime}
        sttLoad={sttLoad}
        translationLoad={translationLoad}
        audioPrefs={audioPrefs}
        onRestartOnboarding={restartOnboarding}
        onResetSettings={resetAllSettings}
      />

      {splash === "done" && !onboardingDone ? (
        <Onboarding
          audio={audio}
          models={models}
          stt={stt}
          translation={translation}
          cudaRuntime={cudaRuntime}
          initialSource={source}
          initialTarget={target}
          audioPrefs={audioPrefs}
          onComplete={completeOnboarding}
        />
      ) : null}

      {splash !== "done" ? (
        <div
          aria-hidden="true"
          className={cn(
            "fixed inset-0 z-[100] flex items-center justify-center bg-background transition-opacity duration-500 ease-out",
            splash === "out"
              ? "pointer-events-none opacity-0"
              : "opacity-100"
          )}
        >
          <img
            src={logoUrl}
            alt=""
            draggable={false}
            className={cn(
              "w-40 rounded-[28px] sm:w-48",
              splash === "out"
                ? "animate-splash-logo-out"
                : "animate-splash-logo"
            )}
          />
        </div>
      ) : null}
    </div>
  );
}
