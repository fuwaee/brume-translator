import { useState, type FormEvent, type RefObject } from "react";
import { ArrowUp, Check, RotateCw, X } from "lucide-react";

import { Waveform } from "@/components/waveform";
import type { ModelLoadState } from "@/hooks/use-model-preload";
import { useI18n, type Translator } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type ComposeBarProps = {
  micActive: boolean;
  micLevelRef?: RefObject<number>;
  micError?: string | null;
  translationError?: string | null;
  speechLoad: ModelLoadState;
  translationLoad: ModelLoadState;
  hasSpeechModel: boolean;
  hasTranslationModel: boolean;
  onSend: (text: string) => void;
};

type StatusRowProps = {
  label: string;
  state: ModelLoadState;
  hasModel: boolean;
  readyLabel: string;
};

function statusLabel(
  hasModel: boolean,
  state: ModelLoadState,
  readyLabel: string,
  t: Translator
) {
  if (!hasModel) return t("compose.noModel");
  if (state.phase === "loading") return t("common.loading");
  if (state.phase === "loaded") return readyLabel;
  if (state.phase === "error") return t("common.failed");
  return t("common.notLoaded");
}

/** Une ligne d'état : modèle chargé ou non, et si on peut parler. */
function StatusRow({ label, state, hasModel, readyLabel }: StatusRowProps) {
  const { t } = useI18n();
  const phase = hasModel ? state.phase : "missing";
  const text = statusLabel(hasModel, state, readyLabel, t);
  const detail =
    phase === "error" && state.message
      ? `${label}: ${state.message}`
      : `${label}: ${text}`;

  return (
    <span
      title={detail}
      className="flex items-center gap-2 text-[11px] leading-none whitespace-nowrap"
    >
      <span className="flex size-3 shrink-0 items-center justify-center">
        {phase === "loading" ? (
          <RotateCw className="size-3 animate-spin text-white/50" />
        ) : phase === "loaded" ? (
          <Check className="size-3 text-white/80" strokeWidth={2.5} />
        ) : phase === "error" ? (
          <X className="size-3 text-white/50" />
        ) : (
          <span className="size-1.5 rounded-full bg-white/20" />
        )}
      </span>
      <span className="text-white/35">{label}</span>
      <span
        className={cn(
          "font-medium",
          phase === "loaded"
            ? "text-white/80"
            : phase === "error"
              ? "text-white/55"
              : "text-white/40"
        )}
      >
        {text}
      </span>
    </span>
  );
}

/**
 * Barre d'écriture (en bas) : vumètre micro, état des modèles (parole et
 * traduction), champ de texte, bouton envoyer.
 */
export function ComposeBar({
  micActive,
  micLevelRef,
  micError,
  translationError,
  speechLoad,
  translationLoad,
  hasSpeechModel,
  hasTranslationModel,
  onSend,
}: ComposeBarProps) {
  const { t } = useI18n();
  const [value, setValue] = useState("");
  const canSend = value.trim().length > 0;
  const error = micError ?? translationError;

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const text = value.trim();
    if (!text) return;
    onSend(text);
    setValue("");
  };

  return (
    <footer className="shrink-0 border-t border-white/[0.06] px-4 py-3 sm:px-5">
      <form
        onSubmit={submit}
        className="mx-auto flex w-full max-w-3xl items-center gap-3"
      >
        <div className="ml-1 flex shrink-0 items-center gap-3">
          <Waveform active={micActive} levelRef={micLevelRef} />
          <div className="flex flex-col gap-1" aria-live="polite">
            <StatusRow
              label={t("compose.speech")}
              state={speechLoad}
              hasModel={hasSpeechModel}
              readyLabel={t("compose.readyToTalk")}
            />
            <StatusRow
              label={t("compose.translation")}
              state={translationLoad}
              hasModel={hasTranslationModel}
              readyLabel={t("common.loaded")}
            />
          </div>
        </div>
        <input
          value={value}
          onChange={(event) => setValue(event.target.value)}
          placeholder={t("compose.placeholder")}
          aria-label={t("compose.inputAria")}
          className="h-10 min-w-0 flex-1 rounded-full border border-white/10 bg-white/[0.03] px-4 text-sm text-white outline-none transition-colors placeholder:text-white/30 hover:border-white/15 focus:border-white/25 focus:bg-white/[0.05]"
        />
        <button
          type="submit"
          disabled={!canSend}
          aria-label={t("compose.send")}
          title={t("compose.sendTitle")}
          className={cn(
            "flex size-10 shrink-0 items-center justify-center rounded-full outline-none transition-all focus-visible:ring-[3px] focus-visible:ring-white/25",
            canSend
              ? "bg-white text-black hover:bg-white/85 active:scale-95"
              : "cursor-default bg-white/[0.06] text-white/25"
          )}
        >
          <ArrowUp className="size-4" strokeWidth={2.5} />
        </button>
      </form>
      {error ? (
        <p
          role="alert"
          title={error}
          className="mx-auto mt-2 w-full max-w-3xl truncate text-[12px] text-white/45"
        >
          {error}
        </p>
      ) : null}
    </footer>
  );
}
