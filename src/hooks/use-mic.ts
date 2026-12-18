import { useEffect, useRef, type RefObject } from "react";
import { listen } from "@tauri-apps/api/event";

import { audioErrorMessage } from "@/hooks/use-audio-devices";
import { invokeStartMic, invokeStopMic, isTauriRuntime } from "@/lib/audio";
import type { ModelDevice } from "@/lib/model-filters";

/**
 * Écoute le micro sélectionné quand `active` est vrai (application de bureau).
 * Remplit `level` (0 à 1) sans re-render React, envoie l'audio au modèle de
 * transcription et appelle `onError` en cas d'échec.
 */
export function useMicCapture(
  active: boolean,
  deviceId: string | null,
  modelId: string | null,
  device: ModelDevice,
  language: string | null,
  noiseFilter: string,
  noiseThresholdDb: number,
  onError: (message: string) => void
): RefObject<number> {
  const level = useRef<number>(0);
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    level.current = 0;
    if (!active || !isTauriRuntime() || !modelId) return;

    let disposed = false;
    let session: number | null = null;
    let unlistenLevel: (() => void) | undefined;
    let unlistenError: (() => void) | undefined;

    void (async () => {
      try {
        const stopLevel = await listen<number>("mic-level", (event) => {
          level.current = typeof event.payload === "number" ? event.payload : 0;
        });
        if (disposed) {
          stopLevel();
          return;
        }
        unlistenLevel = stopLevel;

        const stopError = await listen<string>("mic-error", (event) => {
          onErrorRef.current(String(event.payload));
        });
        if (disposed) {
          stopError();
          return;
        }
        unlistenError = stopError;

        const token = await invokeStartMic(
          deviceId,
          modelId,
          device,
          language,
          noiseFilter,
          noiseThresholdDb
        );
        if (disposed) {
          void invokeStopMic(token).catch(() => {});
        } else {
          session = token;
        }
      } catch (err) {
        if (!disposed) onErrorRef.current(audioErrorMessage(err));
      }
    })();

    return () => {
      disposed = true;
      unlistenLevel?.();
      unlistenError?.();
      level.current = 0;
      if (session !== null) {
        const token = session;
        session = null;
        void invokeStopMic(token).catch(() => {});
      }
    };
  }, [
    active,
    deviceId,
    modelId,
    device,
    language,
    noiseFilter,
    noiseThresholdDb,
  ]);

  return level;
}
