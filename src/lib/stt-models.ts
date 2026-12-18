import type { ModelDevice } from "@/lib/model-filters";

/** Périphériques d'exécution proposés pour la transcription. */
export const STT_DEVICE_OPTIONS: { value: ModelDevice; label: string }[] = [
  { value: "cpu", label: "CPU" },
  { value: "gpu", label: "GPU (CUDA)" },
];

export const DEFAULT_STT_DEVICE: ModelDevice = "cpu";

export function isSttDevice(value: string | null): value is ModelDevice {
  return value === "cpu" || value === "gpu";
}
