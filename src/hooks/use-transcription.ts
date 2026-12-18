import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";

import { isTauriRuntime } from "@/lib/audio";

export type TranscriptionSource = "mic" | "headphones";

type TranscriptionEvent = {
  source: TranscriptionSource;
  text: string;
  /** Faux pour un texte provisoire (streaming), vrai pour une phrase finale. */
  isFinal?: boolean;
};

/**
 * Reçoit les phrases transcrites par le backend (événement `transcription`)
 * et les transmet à `onText`. Les modèles streaming envoient aussi des
 * partiels (`isFinal` faux) avant la phrase finale. Rien n'est écouté dans le
 * navigateur seul.
 */
export function useTranscription(
  onText: (
    source: TranscriptionSource,
    text: string,
    isFinal: boolean
  ) => void
) {
  const onTextRef = useRef(onText);

  useEffect(() => {
    onTextRef.current = onText;
  }, [onText]);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let disposed = false;
    let unlisten: (() => void) | undefined;

    void (async () => {
      try {
        const stop = await listen<TranscriptionEvent>(
          "transcription",
          (event) => {
            const payload = event.payload;
            if (!payload || typeof payload.text !== "string") return;
            const text = payload.text.trim();
            if (!text) return;
            const source: TranscriptionSource =
              payload.source === "headphones" ? "headphones" : "mic";
            onTextRef.current(source, text, payload.isFinal !== false);
          }
        );
        if (disposed) {
          stop();
        } else {
          unlisten = stop;
        }
      } catch {
        // Hors application de bureau : pas de transcription.
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);
}
