import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

import { isTauriRuntime, type CudaStatus } from "@/lib/audio";
import { translate } from "@/lib/i18n";
import type { ModelDevice } from "@/lib/model-filters";

export type ModelKind = "stt" | "translation";
export type ModelLoadPhase = "idle" | "loading" | "loaded" | "error";

/** État affiché d'un moteur pour le modèle et le périphérique choisis. */
export type ModelLoadState = {
  phase: ModelLoadPhase;
  /** Détail de l'échec quand `phase` vaut « error ». */
  message: string | null;
};

/** Dernier état connu du moteur (modèle et périphérique chargés). */
export type ModelLoadSnapshot = {
  phase: ModelLoadPhase;
  modelId: string | null;
  device: ModelDevice | null;
  message: string | null;
};

export type ModelLoads = Record<ModelKind, ModelLoadSnapshot>;

type ModelLoadEvent = {
  kind: ModelKind;
  phase: "loading" | "loaded" | "unloaded" | "error";
  modelId: string;
  device: ModelDevice;
  message?: string;
};

type LoadedModelInfo = {
  kind: ModelKind;
  modelId: string;
  device: ModelDevice;
};

const IDLE: ModelLoadSnapshot = {
  phase: "idle",
  modelId: null,
  device: null,
  message: null,
};

/**
 * État de chargement des moteurs (transcription et traduction), mis à jour
 * par l'événement backend `model-load` : préchargement, micro, traduction,
 * déchargement ou désinstallation. Au démarrage, rien n'est encore chargé.
 */
export function useModelLoads(): ModelLoads {
  const [loads, setLoads] = useState<ModelLoads>({
    stt: IDLE,
    translation: IDLE,
  });
  const versionRef = useRef(0);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let disposed = false;
    let unlisten: (() => void) | undefined;

    void (async () => {
      try {
        const stop = await listen<ModelLoadEvent>("model-load", (event) => {
          const payload = event.payload;
          if (!payload) return;
          const kind = payload.kind;
          if (kind !== "stt" && kind !== "translation") return;
          versionRef.current += 1;

          const phase = payload.phase;
          if (phase === "unloaded") {
            setLoads((previous) => ({ ...previous, [kind]: IDLE }));
            return;
          }
          if (phase !== "loading" && phase !== "loaded" && phase !== "error") {
            return;
          }
          const modelId =
            typeof payload.modelId === "string" ? payload.modelId : null;
          const device: ModelDevice =
            payload.device === "gpu" ? "gpu" : "cpu";
          const message =
            phase === "error"
              ? (payload.message ?? translate("errors.modelLoadFailed"))
              : null;
          setLoads((previous) => ({
            ...previous,
            [kind]: { phase, modelId, device, message },
          }));
        });
        if (disposed) {
          stop();
          return;
        }
        unlisten = stop;

        // État déjà en mémoire (par exemple après un rechargement du front).
        const version = versionRef.current;
        const current = await invoke<LoadedModelInfo[]>("model_load_status");
        if (
          disposed ||
          versionRef.current !== version ||
          !Array.isArray(current)
        ) {
          return;
        }
        setLoads((previous) => {
          const next = { ...previous };
          for (const item of current) {
            if (item.kind !== "stt" && item.kind !== "translation") continue;
            next[item.kind] = {
              phase: "loaded",
              modelId: item.modelId,
              device: item.device === "gpu" ? "gpu" : "cpu",
              message: null,
            };
          }
          return next;
        });
      } catch {
        // Hors application de bureau : rien n'est chargé.
      }
    })();

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  return loads;
}

/** État du modèle actuellement choisi dans Options. */
export function selectedLoadStatus(
  load: ModelLoadSnapshot,
  modelId: string | null,
  device: ModelDevice
): ModelLoadState {
  if (
    modelId &&
    load.modelId === modelId &&
    load.device === device &&
    load.phase !== "idle"
  ) {
    return { phase: load.phase, message: load.message };
  }
  return { phase: "idle", message: null };
}

/**
 * Charge le modèle dès que le modèle, le périphérique ou la langue choisis
 * changent (par exemple CPU → GPU (CUDA)), sans attendre le premier message ou
 * la première phrase. Quand le modèle devient « None » (`modelId` null), le
 * moteur est déchargé : aucun modèle ne reste en mémoire. Le premier rendu ne
 * change rien. L'état affiché vient de `useModelLoads`.
 */
export function useModelPreload(
  modelId: string | null,
  device: ModelDevice,
  language: string | null,
  cudaStatus: CudaStatus | null,
  preload: (
    modelId: string,
    device: ModelDevice,
    language: string | null
  ) => Promise<void>,
  unload: () => Promise<void>
): void {
  const cudaStatusRef = useRef(cudaStatus);
  cudaStatusRef.current = cudaStatus;
  const lastKeyRef = useRef(`${modelId ?? ""}|${device}|${language ?? ""}`);
  const requestRef = useRef(0);
  const queueRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    const key = `${modelId ?? ""}|${device}|${language ?? ""}`;
    if (key === lastKeyRef.current) return;
    lastKeyRef.current = key;

    const request = ++requestRef.current;
    if (!isTauriRuntime()) return;

    if (!modelId) {
      // Choix « None » : on décharge le moteur, aucun modèle ne reste chargé.
      queueRef.current = queueRef.current.then(async () => {
        if (requestRef.current !== request) return;
        try {
          await unload();
        } catch {
          // Rien à décharger : l'état du moteur reste sans modèle.
        }
      });
      return;
    }

    const cuda = cudaStatusRef.current;
    if (device === "gpu" && cuda && !cuda.ready) {
      // Le message CUDA du panneau Options explique déjà pourquoi.
      return;
    }

    // Les demandes partent dans l'ordre : le dernier choix gagne toujours.
    queueRef.current = queueRef.current.then(async () => {
      // Une sélection plus récente a pris le relais : ce chargement est inutile.
      if (requestRef.current !== request) return;
      try {
        await preload(modelId, device, language);
      } catch {
        // L'erreur arrive au front par l'événement `model-load`.
      }
    });
  }, [modelId, device, language, preload, unload]);
}
