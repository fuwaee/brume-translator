import { useCallback, useEffect, useState } from "react";

import { translate } from "@/lib/i18n";
import {
  EMPTY_DEVICES,
  invokeListAudioDevices,
  invokeTestTone,
  isTauriRuntime,
  type AudioDevices,
} from "@/lib/audio";

const STORAGE_MIC = "brume.audio.microphone";
const STORAGE_OUTPUT = "brume.audio.headphones";

function readStored(key: string): string | null {
  try {
    return window.localStorage.getItem(key) || null;
  } catch {
    return null;
  }
}

function writeStored(key: string, value: string | null) {
  try {
    if (value) window.localStorage.setItem(key, value);
    else window.localStorage.removeItem(key);
  } catch {
    // Stockage indisponible : le choix reste en mémoire seulement.
  }
}

export function audioErrorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return translate("errors.unknownAudio");
}

export type AudioDeviceController = {
  /** Vrai dans l'application de bureau (les navigateurs n'ont pas les commandes audio). */
  supported: boolean;
  devices: AudioDevices;
  loading: boolean;
  error: string | null;
  micId: string | null;
  setMicId: (id: string | null) => void;
  outputId: string | null;
  setOutputId: (id: string | null) => void;
  refresh: () => Promise<void>;
  testOutput: () => Promise<void>;
  clearError: () => void;
};

/**
 * Liste des micros et casques, avec le choix mémorisé dans localStorage.
 * `null` signifie « périphérique par défaut du système ».
 */
export function useAudioDevices(): AudioDeviceController {
  const supported = isTauriRuntime();
  const [devices, setDevices] = useState<AudioDevices>(EMPTY_DEVICES);
  const [loading, setLoading] = useState(supported);
  const [error, setError] = useState<string | null>(null);
  const [micId, setMicIdState] = useState<string | null>(() =>
    readStored(STORAGE_MIC)
  );
  const [outputId, setOutputIdState] = useState<string | null>(() =>
    readStored(STORAGE_OUTPUT)
  );

  const refresh = useCallback(async () => {
    if (!supported) return;
    setLoading(true);
    try {
      const next = await invokeListAudioDevices();
      setDevices(next);
      setError(null);
      // Un périphérique mémorisé qui a disparu retombe sur le défaut système.
      setMicIdState((previous) => {
        if (previous && !next.inputs.some((device) => device.id === previous)) {
          writeStored(STORAGE_MIC, null);
          return null;
        }
        return previous;
      });
      setOutputIdState((previous) => {
        if (
          previous &&
          !next.outputs.some((device) => device.id === previous)
        ) {
          writeStored(STORAGE_OUTPUT, null);
          return null;
        }
        return previous;
      });
    } catch (err) {
      setError(audioErrorMessage(err));
    } finally {
      setLoading(false);
    }
  }, [supported]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const setMicId = useCallback((id: string | null) => {
    writeStored(STORAGE_MIC, id);
    setMicIdState(id);
    setError(null);
  }, []);

  const setOutputId = useCallback((id: string | null) => {
    writeStored(STORAGE_OUTPUT, id);
    setOutputIdState(id);
    setError(null);
  }, []);

  const testOutput = useCallback(async () => {
    if (!supported) return;
    try {
      await invokeTestTone(outputId);
      setError(null);
    } catch (err) {
      setError(audioErrorMessage(err));
    }
  }, [outputId, supported]);

  const clearError = useCallback(() => setError(null), []);

  return {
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
  };
}
