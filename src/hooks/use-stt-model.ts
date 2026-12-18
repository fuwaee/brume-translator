import { useCallback, useState } from "react";

import type { ModelDevice } from "@/lib/model-filters";
import { LIBRARY_MODELS, type LibraryModel } from "@/lib/models";
import { DEFAULT_STT_DEVICE, isSttDevice } from "@/lib/stt-models";

const STORAGE_STT_MODEL = "brume.stt.model";
const STORAGE_STT_DEVICE = "brume.stt.device";
/** Valeur mémorisée quand aucun modèle n'est choisi (« None »). */
const NO_MODEL = "none";

function readStoredModel(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_STT_MODEL);
  } catch {
    return null;
  }
}

function readStoredDevice(): string {
  try {
    return window.localStorage.getItem(STORAGE_STT_DEVICE) ?? DEFAULT_STT_DEVICE;
  } catch {
    return DEFAULT_STT_DEVICE;
  }
}

export type SttSettings = {
  /** Modèle installé choisi, ou null si aucun modèle n'est choisi / installé. */
  model: LibraryModel | null;
  /** Modèles de la bibliothèque actuellement installés. */
  installedModels: LibraryModel[];
  /** Périphérique accepté par le modèle choisi. */
  device: ModelDevice;
  /** Choix d'un modèle installé, ou null pour « None » (aucun modèle). */
  setModel: (id: string | null) => void;
  setDevice: (device: ModelDevice) => void;
};

/**
 * Modèle de transcription et périphérique d'exécution (CPU / GPU CUDA)
 * choisis dans Options. Les deux choix sont mémorisés dans localStorage ; le
 * modèle doit être installé depuis la bibliothèque pour être proposé. Le choix
 * « None » est mémorisé et laisse le moteur sans modèle.
 */
export function useSttModel(installed: string[]): SttSettings {
  const [storedModelId, setStoredModelId] = useState<string | null>(
    readStoredModel
  );
  const [storedDevice, setStoredDevice] = useState<string>(readStoredDevice);

  const installedModels = LIBRARY_MODELS.filter((model) =>
    installed.includes(model.id)
  );
  // « none » dans le stockage signifie qu'aucun modèle n'est choisi ; sans
  // choix mémorisé, le premier modèle installé est utilisé.
  const model =
    storedModelId === NO_MODEL
      ? null
      : (installedModels.find((item) => item.id === storedModelId) ??
        installedModels[0] ??
        null);

  const wantedDevice: ModelDevice = isSttDevice(storedDevice)
    ? storedDevice
    : DEFAULT_STT_DEVICE;
  const device: ModelDevice =
    model && model.devices.includes(wantedDevice)
      ? wantedDevice
      : (model?.devices[0] ?? DEFAULT_STT_DEVICE);

  const setModel = useCallback((id: string | null) => {
    if (id === null) {
      try {
        window.localStorage.setItem(STORAGE_STT_MODEL, NO_MODEL);
      } catch {
        // Stockage indisponible : le choix reste en mémoire seulement.
      }
      setStoredModelId(NO_MODEL);
      return;
    }
    if (!LIBRARY_MODELS.some((item) => item.id === id)) return;
    try {
      window.localStorage.setItem(STORAGE_STT_MODEL, id);
    } catch {
      // Stockage indisponible : le choix reste en mémoire seulement.
    }
    setStoredModelId(id);
  }, []);

  const setDevice = useCallback((next: ModelDevice) => {
    try {
      window.localStorage.setItem(STORAGE_STT_DEVICE, next);
    } catch {
      // Stockage indisponible : le choix reste en mémoire seulement.
    }
    setStoredDevice(next);
  }, []);

  return { model, installedModels, device, setModel, setDevice };
}
