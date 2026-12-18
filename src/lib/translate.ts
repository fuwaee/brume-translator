import { invoke } from "@tauri-apps/api/core";

import type { ModelDevice } from "@/lib/model-filters";

export type TranslateRequest = {
  modelId: string;
  device: ModelDevice;
  text: string;
  /** Code ISO de la langue source (« fr »). */
  from: string;
  /** Code ISO de la langue cible (« en »). */
  to: string;
};

/** Demande la traduction d'un texte au moteur llama.cpp du backend. */
export function invokeTranslate(request: TranslateRequest): Promise<string> {
  return invoke<string>("translate_text", request);
}

/** Charge le modèle de traduction et démarre le moteur sans envoyer de texte. */
export function invokePreloadTranslation(
  modelId: string,
  device: ModelDevice
): Promise<void> {
  return invoke("preload_translation", { modelId, device });
}

/** Arrête le moteur de traduction et décharge le modèle (choix « None »). */
export function invokeUnloadTranslation(): Promise<void> {
  return invoke("unload_translation");
}
