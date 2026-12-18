import type { CudaStatus } from "@/lib/audio";
import type { Translator } from "@/lib/i18n";

/** Message localisé expliquant pourquoi le GPU (CUDA) n'est pas disponible. */
export function cudaStatusMessage(
  status: CudaStatus | null,
  t: Translator
): string {
  if (!status) return t("cuda.lockedHint");
  if (!status.supported) return t("cuda.onlyWindows");
  if (!status.installed) return t("cuda.lockedHint");
  if (!status.driverFound) return t("cuda.noDriver");
  return t("cuda.gpuUnavailable");
}

/** Courte ligne d'état du paquet CUDA, affichée près de l'interrupteur. */
export function cudaPackageStateLabel(
  status: CudaStatus | null,
  t: Translator
): string {
  if (!status) return "";
  if (!status.supported) return t("cuda.onlyWindows");
  if (status.installed && !status.driverFound) return t("cuda.noDriver");
  return status.installed ? t("cuda.installed") : t("cuda.notInstalled");
}
