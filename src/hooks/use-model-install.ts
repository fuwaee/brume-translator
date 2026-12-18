import { useCallback, useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { isTauriRuntime } from "@/lib/audio";
import { translate } from "@/lib/i18n";

export type ModelInstallPhase = "downloading" | "extracting";

export type ModelInstallProgress = {
  phase: ModelInstallPhase;
  received: number;
  total: number | null;
};

type ModelInstallEvent = {
  id: string;
  phase: ModelInstallPhase | "done" | "error";
  received: number;
  total: number | null;
  message?: string;
};

function without<T>(record: Record<string, T>, id: string): Record<string, T> {
  if (!(id in record)) return record;
  const next = { ...record };
  delete next[id];
  return next;
}

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Installation des modèles de la bibliothèque : identifiants installés,
 * progression en cours et erreurs. Le téléchargement et l'extraction tournent
 * côté Rust ; la progression arrive par l'événement `model-install`.
 */
export function useModelInstall() {
  const [installed, setInstalled] = useState<string[]>([]);
  const [installing, setInstalling] = useState<
    Record<string, ModelInstallProgress>
  >({});
  const [errors, setErrors] = useState<Record<string, string>>({});

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let disposed = false;
    let unlisten: (() => void) | undefined;

    void (async () => {
      try {
        const stop = await listen<ModelInstallEvent>(
          "model-install",
          (event) => {
            const { id, phase, received, total, message } = event.payload;

            if (phase === "downloading" || phase === "extracting") {
              setErrors((previous) => without(previous, id));
              setInstalling((previous) => ({
                ...previous,
                [id]: {
                  phase,
                  received,
                  total: typeof total === "number" ? total : null,
                },
              }));
              return;
            }

            setInstalling((previous) => without(previous, id));

            if (phase === "done") {
              setInstalled((previous) =>
                previous.includes(id) ? previous : [...previous, id]
              );
              return;
            }

            setErrors((previous) => ({
              ...previous,
              [id]: message ?? translate("errors.installFailed"),
            }));
          }
        );

        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;

        const ids = await invoke<string[]>("list_installed_models");
        if (!disposed) setInstalled(Array.isArray(ids) ? ids : []);
      } catch {
        // Hors application de bureau : la liste des modèles installés reste vide.
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  const install = useCallback(async (id: string) => {
    if (!isTauriRuntime()) return;
    setErrors((previous) => without(previous, id));
    setInstalling((previous) => ({
      ...previous,
      [id]: { phase: "downloading", received: 0, total: null },
    }));
    try {
      await invoke("install_model", { id });
    } catch (err) {
      setInstalling((previous) => without(previous, id));
      setErrors((previous) => ({ ...previous, [id]: errorText(err) }));
    }
  }, []);

  const uninstall = useCallback(async (id: string) => {
    if (!isTauriRuntime()) return;
    setErrors((previous) => without(previous, id));
    try {
      await invoke("uninstall_model", { id });
      setInstalled((previous) => previous.filter((item) => item !== id));
    } catch (err) {
      setErrors((previous) => ({ ...previous, [id]: errorText(err) }));
    }
  }, []);

  return {
    installed,
    installing,
    errors,
    install,
    uninstall,
    desktop: isTauriRuntime(),
  };
}

export type ModelInstallController = ReturnType<typeof useModelInstall>;
