import { invoke } from "@tauri-apps/api/core";

/** Classe du processeur, utilisée pour choisir la taille des modèles sur CPU. */
export type CpuTier = "low" | "medium" | "high";

/** Matériel du PC, renvoyé par la commande Tauri `hardware_info`. */
export type HardwareInfo = {
  cpuName: string;
  cpuCores: number;
  ramGb: number;
  gpuName: string | null;
  vramGb: number;
  cpuTier: CpuTier;
};

/** Valeurs de secours si la détection échoue (ou hors application de bureau). */
export const FALLBACK_HARDWARE: HardwareInfo = {
  cpuName: "",
  cpuCores: 4,
  ramGb: 8,
  gpuName: null,
  vramGb: 0,
  cpuTier: "medium",
};

export function invokeHardwareInfo(): Promise<HardwareInfo> {
  return invoke<HardwareInfo>("hardware_info");
}
