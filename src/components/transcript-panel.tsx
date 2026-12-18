import { useEffect, useRef } from "react";
import { Eraser, Headphones, MessageSquare } from "lucide-react";

import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

export type MessageSide = "them" | "me";

export type Message = {
  id: number;
  /** « them » = Eux (à gauche), « me » = Toi (à droite). */
  side: MessageSide;
  /** Texte d'origine (transcription pour Eux, texte tapé pour Toi). */
  original: string;
  /** Texte traduit. */
  translated: string;
  /** Traduction en cours. */
  translating?: boolean;
  /** Détail de l'échec de traduction (affiché au survol). */
  translationError?: string;
  /** Transcrit depuis le casque (affiche l'icône casque). */
  transcribed?: boolean;
  /** Texte provisoire d'un modèle streaming (remplacé par la phrase finale). */
  partial?: boolean;
};

type TranscriptPanelProps = {
  messages: Message[];
  showTranslations: boolean;
  onClear: () => void;
};

/** Fil chronologique : les messages des autres à gauche, les tiens à droite. */
export function TranscriptPanel({
  messages,
  showTranslations,
  onClear,
}: TranscriptPanelProps) {
  const { t } = useI18n();
  const bottomRef = useRef<HTMLDivElement>(null);
  const lastOriginal =
    messages.length > 0 ? messages[messages.length - 1].original : "";

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, lastOriginal]);

  return (
    <section className="relative flex min-h-0 flex-1 flex-col">
      {messages.length > 0 ? (
        <button
          type="button"
          onClick={onClear}
          title={t("transcript.clear")}
          aria-label={t("transcript.clear")}
          className="absolute top-3 right-4 z-10 inline-flex h-8 items-center gap-1.5 rounded-full border border-white/[0.08] bg-[#0c0c0c]/80 px-2.5 text-[12px] font-medium text-white/45 backdrop-blur outline-none transition-colors hover:bg-white/[0.08] hover:text-white focus-visible:ring-[3px] focus-visible:ring-white/25 active:scale-[0.97] sm:right-5"
        >
          <Eraser className="size-3.5" />
          <span className="max-[480px]:hidden">{t("transcript.clear")}</span>
        </button>
      ) : null}
      <div
        className="brume-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto"
        aria-live="polite"
      >
      {messages.length === 0 ? (
        <div className="flex min-h-full flex-col items-center justify-center gap-4 px-6 py-8 text-center">
          <div className="flex size-12 items-center justify-center rounded-full border border-white/10 bg-white/[0.03] text-white/40">
            <MessageSquare className="size-5" />
          </div>
          <div className="space-y-1.5">
            <p className="text-[15px] font-medium text-white/80">
              {t("transcript.emptyTitle")}
            </p>
            <p className="mx-auto max-w-[300px] text-sm leading-relaxed text-white/35">
              {t("transcript.emptyHint")}
            </p>
          </div>
        </div>
      ) : (
        <div className="mx-auto flex w-full max-w-2xl flex-col gap-2.5 px-5 py-6 sm:px-6">
          {messages.map((message) => (
            <MessageCard
              key={message.id}
              message={message}
              showTranslations={showTranslations}
            />
          ))}
          <div ref={bottomRef} />
        </div>
      )}
      </div>
    </section>
  );
}

function MessageCard({
  message,
  showTranslations,
}: {
  message: Message;
  showTranslations: boolean;
}) {
  const { t } = useI18n();
  const mine = message.side === "me";

  return (
    <div className={cn("flex w-full", mine ? "justify-end" : "justify-start")}>
      <article
        className={cn(
          "animate-exchange max-w-[82%] min-w-0 rounded-2xl px-4 py-3 break-words [overflow-wrap:anywhere] sm:max-w-[74%]",
          mine
            ? "rounded-tr-md bg-white text-black"
            : "rounded-tl-md border border-white/[0.08] bg-white/[0.035] text-white"
        )}
      >
        <div
          className={cn(
            "flex items-start gap-1.5 text-[12px] leading-snug",
            mine ? "text-black/55" : "text-white/45"
          )}
        >
          {message.transcribed ? (
            <Headphones className="mt-px size-3.5 shrink-0" aria-hidden="true" />
          ) : null}
          <p
            className={cn(
              "min-w-0 break-words [overflow-wrap:anywhere]",
              message.partial && "italic opacity-60"
            )}
          >
            {message.original}
          </p>
        </div>
        {showTranslations ? (
          message.translating ? (
            <p
              className={cn(
                "mt-1 text-sm leading-snug",
                mine ? "text-black/50" : "text-white/40"
              )}
            >
              {t("transcript.translating")}
            </p>
          ) : message.translated && message.translated !== message.original ? (
            <p
              className={cn(
                "mt-1 min-w-0 text-base leading-snug tracking-[-0.01em] break-words [overflow-wrap:anywhere]",
                mine ? "text-black" : "text-white"
              )}
            >
              {message.translated}
            </p>
          ) : message.translationError ? (
            <p
              title={message.translationError}
              className={cn(
                "mt-1 text-[12px] leading-snug",
                mine ? "text-black/50" : "text-white/40"
              )}
            >
              {t("transcript.translationFailed")}
            </p>
          ) : null
        ) : null}
      </article>
    </div>
  );
}
