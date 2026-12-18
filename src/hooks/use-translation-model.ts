import { useCallback, useState } from "react";

import type { ModelDevice } from "@/lib/model-filters";
import type { LibraryModel } from "@/lib/models";
import {
  DEFAULT_TRANSLATION_DEVICE,
  TRANSLATION_LIBRARY_MODELS,
  isTranslationDevice,
} from "@/lib/translation-models";

const STORAGE_TRANSLATION_MODEL = "brume.translation.model";
const STORAGE_TRANSLATION_DEVICE = "brume.translation.device";
/** Valeur mémorisée quand aucun modèle n'est choisi (« None »). */
const NO_MODEL = "none";

function readStoredModel(): string | null {
  try {
    return window.localStorage.getItem(STORAGE_TRANSLATION_MODEL);
  } catch {
    return null;
  }
}

function readStoredDevice(): string {
  try {
    return (
      window.localStorage.getItem(STORAGE_TRANSLATION_DEVICE) ??
      DEFAULT_TRANSLATION_DEVICE
    );
  } catch {
    return DEFAULT_TRANSLATION_DEVICE;
  }
}

export type TranslationSettings = {
  /** Modèle installé choisi, ou null si aucun modèle n'est choisi / installé. */
  model: LibraryModel | null;
  /** Modèles de traduction de la bibliothèque actuellement installés. */
  installedModels: LibraryModel[];
  /** Périphérique accepté par le modèle choisi. */
  device: ModelDevice;
  /** Choix d'un modèle installé, ou null pour « None » (aucun modèle). */
  setModel: (id: string | null) => void;
  setDevice: (device: ModelDevice) => void;
};

/**
 * Modèle de traduction et périphérique d'exécution (CPU / GPU CUDA) choisis
 * dans Options. Les deux choix sont mémorisés dans localStorage ; le modèle
 * doit être installé depuis la bibliothèque pour être proposé. Le choix
 * « None » est mémorisé et laisse le moteur sans modèle.
 */
export function useTranslationModel(installed: string[]): TranslationSettings {
  const [storedModelId, setStoredModelId] = useState<string | null>(
    readStoredModel
  );
  const [storedDevice, setStoredDevice] = useState<string>(readStoredDevice);

  const installedModels = TRANSLATION_LIBRARY_MODELS.filter((model) =>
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

  const wantedDevice: ModelDevice = isTranslationDevice(storedDevice)
    ? storedDevice
    : DEFAULT_TRANSLATION_DEVICE;
  // Sans modèle, le choix CPU / GPU est quand même mémorisé et affiché ;
  // avec un modèle, on se limite aux périphériques qu'il accepte.
  const device: ModelDevice = model
    ? model.devices.includes(wantedDevice)
      ? wantedDevice
      : (model.devices[0] ?? DEFAULT_TRANSLATION_DEVICE)
    : wantedDevice;

  const setModel = useCallback((id: string | null) => {
    if (id === null) {
      try {
        window.localStorage.setItem(STORAGE_TRANSLATION_MODEL, NO_MODEL);
      } catch {
        // Stockage indisponible : le choix reste en mémoire seulement.
      }
      setStoredModelId(NO_MODEL);
      return;
    }
    if (!TRANSLATION_LIBRARY_MODELS.some((item) => item.id === id)) return;
    try {
      window.localStorage.setItem(STORAGE_TRANSLATION_MODEL, id);
    } catch {
      // Stockage indisponible : le choix reste en mémoire seulement.
    }
    setStoredModelId(id);
  }, []);

  const setDevice = useCallback((next: ModelDevice) => {
    try {
      window.localStorage.setItem(STORAGE_TRANSLATION_DEVICE, next);
    } catch {
      // Stockage indisponible : le choix reste en mémoire seulement.
    }
    setStoredDevice(next);
  }, []);

  return { model, installedModels, device, setModel, setDevice };
}
