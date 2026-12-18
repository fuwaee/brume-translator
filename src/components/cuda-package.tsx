import { Monitor } from "lucide-react";

import type { CudaRuntimeController } from "@/hooks/use-cuda-runtime";
import { cudaPackageStateLabel } from "@/lib/cuda";
import { useI18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";

type CudaPackageSwitchProps = {
  controller: CudaRuntimeController;
  /** Appelé avant de désinstaller CUDA : repasse les moteurs sur CPU. */
  onRemove?: () => void;
  className?: string;
};

/**
 * Interrupteur « CPU uniquement » / « CPU + CUDA » : installer CUDA télécharge
 * le paquet NVIDIA, revenir à CPU uniquement le désinstalle.
 */
export function CudaPackageSwitch({
  controller,
  onRemove,
  className,
}: CudaPackageSwitchProps) {
  const { t } = useI18n();
  const { status, progress, removing, error, busy, install, remove } =
    controller;
  const installed = Boolean(status?.installed);
  const cuactive = installed || progress !== null;
  const supported = Boolean(status?.supported);
  const disabled = !status || !supported || busy;
  const percent =
    progress && progress.total && progress.total > 0
      ? Math.min(100, Math.round((progress.received / progress.total) * 100))
      : null;

  return (
    <div
      className={cn(
        "rounded-xl border border-white/[0.08] bg-white/[0.02] p-3.5",
        className
      )}
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Monitor className="size-3.5 text-white/40" />
          <span className="text-[13px] font-medium text-white/80">
            {t("cuda.title")}
          </span>
        </div>
        <span className="text-[11px] text-white/40">
          {progress
            ? t("cuda.installing")
            : removing
              ? t("cuda.removing")
              : status
                ? cudaPackageStateLabel(status, t)
                : ""}
        </span>
      </div>

      <div
        role="group"
        aria-label={t("cuda.title")}
        className="mt-3 grid grid-cols-2 gap-1 rounded-xl border border-white/10 bg-white/[0.03] p-1"
      >
        <button
          type="button"
          aria-pressed={!cuactive}
          disabled={disabled || (!installed && progress === null)}
          onClick={() => {
            if (progress !== null) return;
            if (installed) {
              if (onRemove) onRemove();
              else void remove();
            }
          }}
          className={cn(
            "h-8 rounded-lg text-[12px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-white/25",
            !cuactive
              ? "bg-white text-black"
              : "text-white/50 hover:text-white",
            disabled && !cuactive && "opacity-40",
            installed && !disabled && "cursor-pointer"
          )}
        >
          {t("cuda.cpuOnly")}
        </button>
        <button
          type="button"
          aria-pressed={cuactive}
          disabled={disabled || installed}
          onClick={() => {
            if (!installed && progress === null) void install();
          }}
          className={cn(
            "h-8 rounded-lg text-[12px] font-medium outline-none transition-colors focus-visible:ring-[3px] focus-visible:ring-white/25",
            cuactive
              ? "bg-white text-black"
              : "text-white/50 hover:text-white",
            disabled && !cuactive && "opacity-40"
          )}
        >
          {t("cuda.cuda")}
        </button>
      </div>

      <p className="mt-2.5 text-[12px] leading-relaxed text-white/35">
        {cuactive ? t("cuda.cudaHint") : t("cuda.cpuOnlyHint")}
      </p>

      {progress ? (
        <div className="mt-3 space-y-1.5">
          <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/[0.08]">
            <div
              className={cn(
                "h-full rounded-full bg-white transition-[width] duration-300",
                progress.phase === "extracting" &&
                  percent === null &&
                  "w-full animate-pulse"
              )}
              style={
                percent === null && progress.phase === "downloading"
                  ? { width: "0%" }
                  : percent !== null
                    ? { width: `${percent}%` }
                    : undefined
              }
            />
          </div>
          <p className="truncate text-[11px] text-white/35">
            {progress.phase === "extracting"
              ? t("common.extracting")
              : t("library.downloading")}
            {percent !== null ? ` ${percent}%` : ""}
            {progress.phase === "downloading" && progress.step
              ? ` · ${progress.step}`
              : ""}
          </p>
        </div>
      ) : null}

      {status && supported && status.installed && !status.driverFound ? (
        <p className="mt-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[12px] leading-relaxed text-white/60">
          {t("cuda.noDriver")}
        </p>
      ) : null}

      {status && !supported ? (
        <p className="mt-2.5 text-[12px] leading-relaxed text-white/35">
          {t("cuda.onlyWindows")}
        </p>
      ) : null}

      {error ? (
        <p
          role="alert"
          className="mt-2.5 rounded-xl border border-white/10 bg-white/[0.03] px-3 py-2 text-[12px] leading-relaxed text-white/60"
        >
          {error}
        </p>
      ) : null}
    </div>
  );
}
