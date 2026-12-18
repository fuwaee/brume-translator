import { invoke } from "@tauri-apps/api/core";

import type { ModelDevice } from "@/lib/model-filters";

export type AudioDeviceInfo = {
  id: string;
  name: string;
  isDefault: boolean;
};

export type AudioDevices = {
  inputs: AudioDeviceInfo[];
  outputs: AudioDeviceInfo[];
};

export const EMPTY_DEVICES: AudioDevices = { inputs: [], outputs: [] };

/** État du fournisseur GPU (CUDA) renvoyé par le backend. */
export type CudaStatus = {
  supported: boolean;
  /** Paquet CUDA optionnel installé. */
  installed: boolean;
  ready: boolean;
  driverFound: boolean;
  missing: string[];
  message: string | null;
};

/** Valeur « périphérique par défaut du système » (Radix Select refuse ""). */
export const DEFAULT_DEVICE = "__default__";

export function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

export function invokeListAudioDevices(): Promise<AudioDevices> {
  return invoke<AudioDevices>("list_audio_devices");
}

export function invokeStartMic(
  deviceId: string | null,
  modelId: string,
  device: ModelDevice,
  language: string | null,
  noiseFilter: string,
  noiseThresholdDb: number
): Promise<number> {
  return invoke<number>("start_mic", {
    deviceId,
    modelId,
    device,
    language,
    noiseFilter,
    noiseThresholdDb,
  });
}

export function invokeStopMic(token: number): Promise<void> {
  return invoke("stop_mic", { token });
}

/** Charge le modèle de transcription pour le périphérique choisi, sans ouvrir l'audio. */
export function invokePreloadTranscription(
  modelId: string,
  device: ModelDevice,
  language: string | null
): Promise<void> {
  return invoke("preload_transcription", { modelId, device, language });
}

/** Décharge le modèle de transcription de la mémoire (choix « None »). */
export function invokeUnloadTranscription(): Promise<void> {
  return invoke("unload_transcription");
}

export function invokeStartHeadphones(
  deviceId: string | null,
  modelId: string,
  device: ModelDevice,
  language: string | null
): Promise<number> {
  return invoke<number>("start_headphones", {
    deviceId,
    modelId,
    device,
    language,
  });
}

export function invokeStopHeadphones(token: number): Promise<void> {
  return invoke("stop_headphones", { token });
}

export function invokeTestTone(deviceId: string | null): Promise<void> {
  return invoke("play_test_tone", { deviceId });
}

export function invokeCudaStatus(): Promise<CudaStatus> {
  return invoke<CudaStatus>("cuda_status");
}

/** Télécharge et installe le paquet CUDA optionnel (en arrière-plan). */
export function invokeInstallCuda(): Promise<void> {
  return invoke("install_cuda");
}

/** Désinstalle le paquet CUDA et revient à la version CPU seule. */
export function invokeRemoveCuda(): Promise<void> {
  return invoke("remove_cuda");
}
