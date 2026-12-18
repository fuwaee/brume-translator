import { useEffect, useRef } from "react";
import { listen } from "@tauri-apps/api/event";

import { audioErrorMessage } from "@/hooks/use-audio-devices";
import {
  invokeStartHeadphones,
  invokeStopHeadphones,
  isTauriRuntime,
} from "@/lib/audio";
import type { ModelDevice } from "@/lib/model-filters";

/**
 * Écoute ce qui sort du casque choisi (application de bureau, loopback WASAPI
 * sous Windows) quand `active` est vrai, et envoie l'audio au modèle de
 * transcription. Appelle `onError` en cas d'échec.
 */
export function useHeadphonesCapture(
  active: boolean,
  deviceId: string | null,
  modelId: string | null,
  device: ModelDevice,
  language: string | null,
  onError: (message: string) => void
) {
  const onErrorRef = useRef(onError);

  useEffect(() => {
    onErrorRef.current = onError;
  }, [onError]);

  useEffect(() => {
    if (!active || !isTauriRuntime() || !modelId) return;

    let disposed = false;
    let session: number | null = null;
    let unlistenError: (() => void) | undefined;

    void (async () => {
      try {
        const stopError = await listen<string>("headphones-error", (event) => {
          onErrorRef.current(String(event.payload));
        });
        if (disposed) {
          stopError();
          return;
        }
        unlistenError = stopError;

        const token = await invokeStartHeadphones(
          deviceId,
          modelId,
          device,
          language
        );
        if (disposed) {
          void invokeStopHeadphones(token).catch(() => {});
        } else {
          session = token;
        }
      } catch (err) {
        if (!disposed) onErrorRef.current(audioErrorMessage(err));
      }
    })();

    return () => {
      disposed = true;
      unlistenError?.();
      if (session !== null) {
        const token = session;
        session = null;
        void invokeStopHeadphones(token).catch(() => {});
      }
    };
  }, [active, deviceId, modelId, device, language]);
}
