import { useCallback, useEffect, useRef, useState } from "react";
import { listen } from "@tauri-apps/api/event";

import {
  invokeCudaStatus,
  invokeInstallCuda,
  invokeRemoveCuda,
  isTauriRuntime,
  type CudaStatus,
} from "@/lib/audio";

export type CudaInstallProgress = {
  phase: "downloading" | "extracting";
  step: string | null;
  received: number;
  total: number | null;
};

type CudaInstallEvent = {
  phase: "downloading" | "extracting" | "done" | "error";
  step?: string | null;
  received: number;
  total: number | null;
  message?: string;
};

export type CudaRuntimeController = {
  status: CudaStatus | null;
  progress: CudaInstallProgress | null;
  removing: boolean;
  error: string | null;
  busy: boolean;
  install: () => Promise<void>;
  remove: () => Promise<void>;
  refresh: () => Promise<void>;
  clearError: () => void;
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Paquet CUDA optionnel : état (installé, prêt), progression du téléchargement
 * et actions pour passer de « CPU uniquement » à « CPU + CUDA » ou inversement.
 */
export function useCudaRuntime(): CudaRuntimeController {
  const [status, setStatus] = useState<CudaStatus | null>(null);
  const [progress, setProgress] = useState<CudaInstallProgress | null>(null);
  const [removing, setRemoving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const removingRef = useRef(false);

  const refresh = useCallback(async () => {
    if (!isTauriRuntime()) return;
    try {
      const next = await invokeCudaStatus();
      setStatus(next);
    } catch {
      // Hors application de bureau : pas de statut CUDA.
    }
  }, []);

  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | undefined;

    void (async () => {
      try {
        const stop = await listen<CudaInstallEvent>("cuda-install", (event) => {
          const payload = event.payload;
          if (!payload) return;
          if (payload.phase === "downloading" || payload.phase === "extracting") {
            setError(null);
            setProgress({
              phase: payload.phase,
              step: typeof payload.step === "string" ? payload.step : null,
              received: Number(payload.received) || 0,
              total: typeof payload.total === "number" ? payload.total : null,
            });
            return;
          }
          setProgress(null);
          if (payload.phase === "done") {
            setError(null);
          } else if (payload.phase === "error") {
            setError(payload.message ?? null);
          }
          void refresh();
        });
        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;
        const next = await invokeCudaStatus();
        if (!disposed) setStatus(next);
      } catch {
        // Hors application de bureau : rien à installer.
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [refresh]);

  const install = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setError(null);
    setProgress({
      phase: "downloading",
      step: null,
      received: 0,
      total: null,
    });
    try {
      await invokeInstallCuda();
    } catch (err) {
      setProgress(null);
      setError(errorText(err));
    }
  }, []);

  const remove = useCallback(async () => {
    if (!isTauriRuntime()) return;
    setError(null);
    removingRef.current = true;
    setRemoving(true);
    try {
      await invokeRemoveCuda();
    } catch (err) {
      setError(errorText(err));
    } finally {
      removingRef.current = false;
      setRemoving(false);
      await refresh();
    }
  }, [refresh]);

  const clearError = useCallback(() => setError(null), []);

  return {
    status,
    progress,
    removing,
    error,
    busy: progress !== null || removing || removingRef.current,
    install,
    remove,
    refresh,
    clearError,
  };
}
